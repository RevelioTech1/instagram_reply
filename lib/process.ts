import crypto from "node:crypto";
import {
  ensurePost,
  getCatalogIndex,
  getComment,
  getPolicy,
  getSecrets,
  insertPlanned,
  isOwnAccount,
  listOpenComments,
  listStaleFailedComments,
  markDelivery,
  type StoredPlan,
} from "./db.ts";
import { fetchMedia, fetchShopReplyForComment, publishPrivateReply, publishThreadComment } from "./instagram.ts";
import { planComment } from "./plan.ts";
import { buildDmClosedReply } from "./reply.ts";
import { waitForSendSlot } from "./send-throttle.ts";
import {
  choosePublicReply,
  DIRECT_ALREADY_SENT_MARK,
  directAlreadyDelivered,
  isDmUnavailableError,
} from "./templates.ts";
import type { CommentDTO } from "./dto.ts";

export type IncomingComment = {
  id: string;
  mediaId: string;
  username: string;
  userId?: string | null;
  text: string;
  createdAt?: string;
  source: "webhook" | "poll" | "simulator" | "demo";
  caption?: string;
  permalink?: string | null;
  mediaUrl?: string | null;
};

export async function ingestComment(
  input: IncomingComment,
  options: { autoDeliver?: boolean } = {},
): Promise<CommentDTO | null> {
  const autoDeliver = options.autoDeliver !== false;
  const username = input.username.replace(/^@/, "") || "instagram";
  if (isOwnAccount(username, input.userId)) return null;
  const existing = getComment(input.id);
  if (existing) return existing;

  let caption = input.caption ?? "";
  let permalink = input.permalink ?? null;
  let mediaUrl = input.mediaUrl ?? null;
  if (!caption && input.source !== "simulator" && input.source !== "demo") {
    const media = await fetchMedia(input.mediaId).catch(() => null);
    if (media) {
      caption = media.caption;
      permalink = media.permalink;
      mediaUrl = media.mediaUrl;
    }
  }
  const post = ensurePost({
    mediaId: input.mediaId,
    caption,
    permalink,
    mediaUrl,
    source: input.source,
  });
  const plan = planComment({
    comment: input.text,
    caption: post.caption,
    manualCode: post.manualCode,
    catalog: getCatalogIndex(),
    policy: getPolicy(),
  });
  const stored: StoredPlan = {
    id: input.id,
    mediaId: input.mediaId,
    username,
    text: input.text.trim(),
    createdAt: input.createdAt ?? new Date().toISOString(),
    source: input.source,
  };
  try {
    insertPlanned({ ...stored, ...plan });
  } catch {
    return getComment(input.id);
  }
  // Real Instagram replies drip through the auto-send queue (hours-scale spacing).
  // Simulator/demo still mark locally right away — they never hit Graph.
  if (autoDeliver && plan.status === "send") {
    const localOnly =
      input.source === "demo" || input.source === "simulator" || !/^\d+$/.test(input.id);
    if (localOnly) return deliverComment(input.id);
  }
  return getComment(input.id);
}

/**
 * Keep comments already answered by the shop in Instagram: ingest if missing,
 * then mark status «Ответили» instead of deleting them from the inbox.
 */
export async function syncShopAnsweredComment(input: IncomingComment & {
  shopReplyText?: string | null;
  shopReplyId?: string | null;
}): Promise<{ comment: CommentDTO | null; changed: boolean }> {
  const before = getComment(input.id);
  if (before?.status === "replied" && (before.delivery === "instagram" || before.delivery === "local")) {
    return { comment: before, changed: false };
  }

  let comment = before;
  if (!comment) {
    comment = await ingestComment(input, { autoDeliver: false });
  }
  if (!comment) return { comment: null, changed: false };

  const replyPublic = (input.shopReplyText ?? "").trim() || comment.replyPublic;
  return {
    comment: markDelivery(comment.id, {
      status: "replied",
      delivery: "instagram",
      replyError: null,
      igReplyId: input.shopReplyId ?? comment.igReplyId,
      replyPublic: replyPublic || undefined,
      reason: "В Instagram уже есть публичный ответ от магазина.",
    }),
    changed: true,
  };
}

async function markOpenIfShopReplied(
  local: CommentDTO,
): Promise<"marked" | "unchanged" | "error"> {
  try {
    const shop = await fetchShopReplyForComment(local.id);
    if (!shop) return "unchanged";
    const result = await syncShopAnsweredComment({
      id: local.id,
      mediaId: local.mediaId,
      username: local.username,
      text: local.text,
      createdAt: local.createdAt,
      source: "poll",
      caption: local.post.caption,
      permalink: local.post.permalink,
      mediaUrl: local.post.mediaUrl,
      shopReplyText: shop.text,
      shopReplyId: shop.id,
    });
    return result.changed ? "marked" : "unchanged";
  } catch {
    return "error";
  }
}

/**
 * For open inbox drafts, hit GET /{comment-id}/replies and mark «Ответили»
 * when the shop already replied from the Instagram app/UI.
 * Walks oldest drafts first (limit covers the whole waiting inbox, not just newest 150).
 */
export async function reconcileOpenShopReplies(options: {
  limit?: number;
  skipIds?: ReadonlySet<string>;
  concurrency?: number;
} = {}): Promise<{ checked: number; marked: number; errors: number }> {
  const open = listOpenComments(options.limit ?? 2000).filter((local) => {
    if (options.skipIds?.has(local.id)) return false;
    // Demo / simulator rows are not real Graph comment ids.
    return /^\d+$/.test(local.id);
  });
  return reconcileCommentList(open, options.concurrency ?? 6);
}

/**
 * Clear «Ошибки» that were answered by hand in Instagram after the failure aged
 * a couple of hours (avoids re-checking rate-limit failures immediately).
 */
export async function reconcileStaleFailedReplies(options: {
  minAgeMs?: number;
  limit?: number;
  concurrency?: number;
} = {}): Promise<{ checked: number; marked: number; errors: number }> {
  const minAgeMs = options.minAgeMs ?? 2 * 60 * 60 * 1000;
  const failed = listStaleFailedComments(minAgeMs, options.limit ?? 500).filter((local) =>
    /^\d+$/.test(local.id),
  );
  return reconcileCommentList(failed, options.concurrency ?? 4);
}

async function reconcileCommentList(
  rows: CommentDTO[],
  concurrencyRaw: number,
): Promise<{ checked: number; marked: number; errors: number }> {
  const concurrency = Math.max(1, Math.min(concurrencyRaw, 12));
  let checked = 0;
  let marked = 0;
  let errors = 0;
  let cursor = 0;

  async function worker(): Promise<void> {
    while (cursor < rows.length) {
      const index = cursor;
      cursor += 1;
      const local = rows[index];
      checked += 1;
      const outcome = await markOpenIfShopReplied(local);
      if (outcome === "marked") marked += 1;
      if (outcome === "error") errors += 1;
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return { checked, marked, errors };
}

/**
 * Send Direct first (full answer with price + clickable link). When it lands
 * and public replies are on, also reply under the comment so the thread shows
 * the question was handled. If Direct is closed, post the fallback template
 * instead of that note. A later retry does not send Direct again when it
 * already succeeded and only the public reply failed.
 */
export async function deliverComment(id: string): Promise<CommentDTO | null> {
  const comment = getComment(id);
  if (!comment) return null;
  if (!comment.replyPublic && !comment.replyPrivate) {
    return markDelivery(id, {
      status: "failed",
      delivery: "none",
      replyError: "Нет текста ответа.",
    });
  }
  if (comment.source === "demo" || comment.source === "simulator" || !/^\d+$/.test(comment.id)) {
    return markDelivery(id, {
      status: "replied",
      delivery: "local",
      replyError: null,
      igReplyId: "local",
    });
  }
  const secrets = getSecrets();
  const policy = getPolicy();
  if (!secrets.accessToken) {
    return markDelivery(id, {
      status: "draft",
      delivery: "none",
      replyError: "Ответ готов. Добавьте токен Instagram в настройках, чтобы отправить его.",
    });
  }

  const errors: string[] = [];
  let publicId: string | null = null;
  let sent = false;
  const directAlreadySent = directAlreadyDelivered(comment);
  let directSent = directAlreadySent;
  let directClosed = false;

  if (directAlreadySent) {
    sent = true;
  } else if (policy.privateReply && comment.replyPrivate.trim()) {
    await waitForSendSlot();
    try {
      await publishPrivateReply(comment.id, comment.replyPrivate);
      sent = true;
      directSent = true;
    } catch (error) {
      if (isDmUnavailableError(error)) {
        directClosed = true;
      } else {
        errors.push(`директ: ${readable(error)}`);
      }
    }
  }

  const closedDirectPublic = directClosed
    ? buildDmClosedReply({ products: comment.products, policy })
    : "";
  const publicText = choosePublicReply({
    publicEnabled: policy.publicReply,
    directSent,
    directClosed,
    draftedPublic: comment.replyPublic,
    closedDirectPublic,
  });

  let publicPosted = false;
  let publicPostedText = "";
  if (publicText) {
    await waitForSendSlot();
    try {
      const posted = await publishThreadComment({
        commentId: comment.id,
        mediaId: comment.mediaId,
        username: comment.username,
        message: publicText,
      });
      publicId = posted.id;
      publicPostedText = posted.text;
      sent = true;
      publicPosted = true;
    } catch (error) {
      errors.push(`комментарий: ${readable(error)}`);
    }
  }

  if (!policy.publicReply && !policy.privateReply) {
    errors.push("в настройках выключены и комментарий, и директ");
  }

  // Any Graph delivery failure must land in «Ошибка», even if another channel
  // (e.g. Direct) already went through — otherwise the inbox shows «Ответили».
  const ok = sent && errors.length === 0;
  const publicFailedAfterDirect = directSent && !publicPosted && errors.some((item) => item.startsWith("комментарий"));
  return markDelivery(id, {
    status: ok ? "replied" : "failed",
    delivery: ok ? "instagram" : "none",
    replyError: errors.length
      ? errors.join("; ")
      : directClosed
        ? "Директ недоступен — в комментарий ушёл текст про закрытый директ."
        : null,
    igReplyId: publicId,
    replyPublic: publicPosted ? publicPostedText : undefined,
    reason: publicFailedAfterDirect
      ? `${DIRECT_ALREADY_SENT_MARK}. Не удалось опубликовать комментарий.`
      : directClosed && ok
        ? "Директ закрыт: опубликовали запасной комментарий без цены."
        : directSent && ok && publicPosted
          ? `Директ доставлен. Под постом написали: «${publicPostedText}».`
          : directSent && ok && !policy.publicReply
            ? "Директ доставлен. Публичный комментарий выключен в настройках."
            : undefined,
  });
}

export function simulatorId(): string {
  return `sim-${crypto.randomUUID()}`;
}

function readable(error: unknown): string {
  const message = error instanceof Error ? error.message : "неизвестная ошибка";
  if (/access token|OAuth/i.test(message)) return "токен отклонён";
  if (/permission/i.test(message)) return "у токена нет права отвечать на комментарии";
  if (/request limit reached|rate limit|#4\b/i.test(message)) {
    return "лимит запросов Instagram — повторите позже";
  }
  if (isDmUnavailableError(error)) return "директ закрыт или человек не принимает сообщения";
  return message;
}
