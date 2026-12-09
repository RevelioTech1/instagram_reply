import assert from "node:assert/strict";
import test from "node:test";
import { DM_SENT_PUBLIC_NOTE } from "./templates.ts";
import { isUnreadableCommentError, planThreadPost, threadMention } from "./thread-post.ts";

test("Instagram Login comments on our post and mentions the person", () => {
  const plan = planThreadPost({
    authMode: "instagram",
    commentId: "1789001",
    mediaId: "1800002",
    username: "maria_k",
    message: DM_SENT_PUBLIC_NOTE,
  });
  assert.equal(plan.via, "media-comment");
  assert.equal(plan.targetId, "1800002");
  assert.equal(plan.message, `@maria_k ${DM_SENT_PUBLIC_NOTE}`);
});

test("empty auth mode uses the media comment, not a nested reply", () => {
  const plan = planThreadPost({
    authMode: "",
    commentId: "1789001",
    mediaId: "1800002",
    username: "@maria_k",
    message: `  ${DM_SENT_PUBLIC_NOTE}  `,
  });
  assert.equal(plan.via, "media-comment");
  assert.equal(plan.message, `@maria_k ${DM_SENT_PUBLIC_NOTE}`);
});

test("Facebook Login still replies under the comment until that call is rejected", () => {
  const nested = planThreadPost({
    authMode: "facebook",
    commentId: "1789001",
    mediaId: "1800002",
    username: "maria_k",
    message: DM_SENT_PUBLIC_NOTE,
  });
  assert.deepEqual(nested, {
    via: "comment-reply",
    targetId: "1789001",
    message: DM_SENT_PUBLIC_NOTE,
  });

  const fallback = planThreadPost({
    authMode: "facebook",
    commentId: "1789001",
    mediaId: "1800002",
    username: "maria_k",
    message: DM_SENT_PUBLIC_NOTE,
    nestedBlocked: true,
  });
  assert.equal(fallback.via, "media-comment");
  assert.equal(fallback.message, `@maria_k ${DM_SENT_PUBLIC_NOTE}`);
});

test("threadMention skips a placeholder or an invalid login", () => {
  assert.equal(threadMention("instagram", DM_SENT_PUBLIC_NOTE), DM_SENT_PUBLIC_NOTE);
  assert.equal(threadMention("", DM_SENT_PUBLIC_NOTE), DM_SENT_PUBLIC_NOTE);
  assert.equal(threadMention("не логин", DM_SENT_PUBLIC_NOTE), DM_SENT_PUBLIC_NOTE);
  assert.equal(threadMention("maria_k", `@maria_k ${DM_SENT_PUBLIC_NOTE}`), `@maria_k ${DM_SENT_PUBLIC_NOTE}`);
});

test("isUnreadableCommentError matches the Instagram Login reply rejection", () => {
  const rejected = new Error(
    "[100/33] Unsupported post request. Object with ID '' does not exist, cannot be loaded due to missing permissions, or does not support this operation",
  );
  assert.equal(isUnreadableCommentError(rejected), true);
  assert.equal(isUnreadableCommentError(new Error("[4] request limit reached")), false);
  assert.equal(isUnreadableCommentError(new Error("директ закрыт")), false);
});
