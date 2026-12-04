import assert from "node:assert/strict";
import test from "node:test";
import {
  choosePublicReply,
  DIRECT_ALREADY_SENT_MARK,
  directAlreadyDelivered,
  DM_SENT_PUBLIC_NOTE,
} from "./templates.ts";

const drafted = "Здравствуйте! Артикул изделия Б-КО-338. Подробности на сайте.";
const closed = "К сожалению, у вас закрыт директ. Артикул изделия Б-КО-338.";

test("Direct delivery posts the thread note, not the drafted public reply", () => {
  assert.equal(
    choosePublicReply({
      publicEnabled: true,
      directSent: true,
      directClosed: false,
      draftedPublic: drafted,
      closedDirectPublic: closed,
    }),
    DM_SENT_PUBLIC_NOTE,
  );
  assert.equal(DM_SENT_PUBLIC_NOTE, "Добрый день. Ответили в директ");
});

test("closed Direct uses the fallback template, not the answered-in-direct note", () => {
  assert.equal(
    choosePublicReply({
      publicEnabled: true,
      directSent: false,
      directClosed: true,
      draftedPublic: drafted,
      closedDirectPublic: `  ${closed}  `,
    }),
    closed,
  );
});

test("public replies stay off even after Direct lands", () => {
  assert.equal(
    choosePublicReply({
      publicEnabled: false,
      directSent: true,
      directClosed: false,
      draftedPublic: drafted,
      closedDirectPublic: closed,
    }),
    "",
  );
});

test("without Direct, the drafted public reply is what gets posted", () => {
  assert.equal(
    choosePublicReply({
      publicEnabled: true,
      directSent: false,
      directClosed: false,
      draftedPublic: `  ${drafted}  `,
      closedDirectPublic: closed,
    }),
    drafted,
  );
});

test("a failed send that already delivered Direct is not sent again", () => {
  const reason = `${DIRECT_ALREADY_SENT_MARK}. Не удалось опубликовать комментарий.`;
  assert.equal(directAlreadyDelivered({ status: "failed", reason }), true);
  assert.equal(directAlreadyDelivered({ status: "replied", reason }), false);
  assert.equal(directAlreadyDelivered({ status: "failed", reason: "Нашли артикул." }), false);
  assert.equal(directAlreadyDelivered({ status: "draft", reason: null }), false);
});
