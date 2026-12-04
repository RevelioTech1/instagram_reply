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
import { fetchMedia, fetchShopReplyForComment, publishPrivateReply, publishPublicReply } from "./instagram.ts";
import { planComment } from "./plan.ts";
import { buildDmClosedReply } from "./reply.ts";
import { waitForSendSlot } from "./send-throttle.ts";
import { isDmUnavailableError } from "./templates.ts";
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
 * Send Direct first (full answer with price + clickable link). If Direct lands,
 * skip the public comment to save Graph quota. Only post under the comment when
 * Direct is closed/unreachable (dm-closed template) or Direct is disabled.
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

  await waitForSendSlot();

  const errors: string[] = [];
  let publicId: string | null = null;
  let sent = false;
  let dmSent = false;
  let publicText = comment.replyPublic;
  let dmClosed = false;

  if (policy.privateReply && comment.replyPrivate.trim()) {
    try {
      await publishPrivateReply(comment.id, comment.replyPrivate);
      sent = true;
      dmSent = true;
    } catch (error) {
      if (isDmUnavailableError(error)) {
        dmClosed = true;
        publicText = buildDmClosedReply({ products: comment.products, policy });
      } else {
        errors.push(`директ: ${readable(error)}`);
      }
    }
  }

  // One Graph write is enough when Direct already reached the person.
  const needPublic = policy.publicReply && !dmSent;
  if (needPublic) {
    const text = (dmClosed ? publicText : comment.replyPublic).trim();
    if (text) {
      try {
        publicId = await publishPublicReply(comment.id, text);
        sent = true;
      } catch (error) {
        errors.push(`комментарий: ${readable(error)}`);
      }
    }
  }

  if (!policy.publicReply && !policy.privateReply) {
    errors.push("в настройках выключены и комментарий, и директ");
  }

  // Any Graph delivery failure must land in «Ошибка», even if another channel
  // (e.g. Direct) already went through — otherwise the inbox shows «Ответили».
  const ok = sent && errors.length === 0;
  return markDelivery(id, {
    status: ok ? "replied" : "failed",
    delivery: ok ? "instagram" : "none",
    replyError: errors.length
      ? errors.join("; ")
      : dmClosed
        ? "Директ недоступен — в комментарий ушёл текст про закрытый директ."
        : null,
    igReplyId: publicId,
    replyPublic: dmClosed ? publicText : undefined,
    reason: dmClosed && ok
      ? "Директ закрыт: опубликовали запасной комментарий без цены."
      : dmSent && ok && policy.publicReply
        ? "Директ доставлен — публичный комментарий не отправляли, чтобы не жечь лимит."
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
