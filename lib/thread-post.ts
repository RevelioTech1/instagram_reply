import type { AuthMode } from "./types.ts";

export type ThreadPostPlan = {
  /** Nested reply under the person's comment, or a comment on our own post. */
  via: "comment-reply" | "media-comment";
  targetId: string;
  message: string;
};

/**
 * Instagram Login rejects POST /{comment-id}/replies on a customer comment
 * (Graph 100/33, "object does not exist") while Direct to that same comment
 * still succeeds. A comment on our own media is accepted and shows up in the
 * thread under the post.
 */
export function planThreadPost(options: {
  authMode: AuthMode | string;
  commentId: string;
  mediaId: string;
  username: string;
  message: string;
  /** Nested reply was just rejected; use the media comment instead. */
  nestedBlocked?: boolean;
}): ThreadPostPlan {
  const mediaId = options.mediaId.trim();
  const useMedia = (options.authMode !== "facebook" || options.nestedBlocked) && Boolean(mediaId);
  if (useMedia) {
    return {
      via: "media-comment",
      targetId: mediaId,
      message: threadMention(options.username, options.message),
    };
  }
  return {
    via: "comment-reply",
    targetId: options.commentId,
    message: options.message.trim(),
  };
}

/** Prefix @login so a top-level post comment is addressed to the person we wrote in Direct. */
export function threadMention(username: string, message: string): string {
  const text = message.trim();
  const login = username.trim().replace(/^@+/, "");
  if (!text) return "";
  if (!/^[A-Za-z0-9._]{1,30}$/.test(login)) return text;
  if (login.toLowerCase() === "instagram") return text;
  if (text.toLowerCase().startsWith(`@${login.toLowerCase()}`)) return text;
  return `@${login} ${text}`;
}

/** Graph refused to load the customer comment for a nested reply. */
export function isUnreadableCommentError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  if (/\[100\/33\]/.test(message)) return true;
  return /does not exist|cannot be loaded due to missing permissions|does not support this operation/i.test(
    message,
  );
}
