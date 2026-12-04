import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_SEND_GAP_MS,
  readSendGapMs,
  resetSendThrottleForTests,
  waitForSendSlot,
} from "./send-throttle.ts";

test("readSendGapMs enforces a 1 second floor", () => {
  assert.equal(readSendGapMs(undefined), DEFAULT_SEND_GAP_MS);
  assert.equal(readSendGapMs("500"), DEFAULT_SEND_GAP_MS);
  assert.equal(readSendGapMs("3000"), 3000);
  assert.equal(readSendGapMs("5000"), 5000);
});

test("waitForSendSlot spaces consecutive calls by the gap", async () => {
  resetSendThrottleForTests();
  const started = Date.now();
  await waitForSendSlot(50);
  await waitForSendSlot(50);
  const elapsed = Date.now() - started;
  assert.ok(elapsed >= 45, `expected ~50ms gap, got ${elapsed}ms`);
});
