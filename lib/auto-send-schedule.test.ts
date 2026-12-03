import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_AUTO_SEND_MAX_GAP_MS,
  DEFAULT_AUTO_SEND_MIN_GAP_MS,
  DEFAULT_AUTO_SEND_TARGET_MS,
  autoSendEnabled,
  autoSendGapMs,
  shouldRunAutoSend,
} from "./auto-send-schedule.ts";

test("autoSendGapMs spreads a medium backlog across the target window", () => {
  const gap = autoSendGapMs({ queueSize: 36, targetMs: DEFAULT_AUTO_SEND_TARGET_MS });
  assert.ok(gap >= DEFAULT_AUTO_SEND_MIN_GAP_MS);
  assert.ok(gap <= DEFAULT_AUTO_SEND_MAX_GAP_MS);
  // 36 * ~5 min ≈ 3 hours
  assert.ok(gap >= 4 * 60 * 1000 && gap <= 6 * 60 * 1000, `unexpected gap ${gap}`);
});

test("autoSendGapMs caps a short queue at the maximum gap", () => {
  const gap = autoSendGapMs({ queueSize: 1, targetMs: DEFAULT_AUTO_SEND_TARGET_MS });
  assert.equal(gap, DEFAULT_AUTO_SEND_MAX_GAP_MS);
});

test("autoSendGapMs clamps a huge backlog to the minimum gap", () => {
  const gap = autoSendGapMs({ queueSize: 500, targetMs: DEFAULT_AUTO_SEND_TARGET_MS });
  assert.equal(gap, DEFAULT_AUTO_SEND_MIN_GAP_MS);
});

test("shouldRunAutoSend respects enablement, queue and gap", () => {
  const base = {
    now: 1_000_000,
    running: false,
    autoReplyEnabled: true,
    lastAutoSendAtMs: null as number | null,
    gapMs: 120_000,
    queueSize: 3,
  };
  assert.equal(shouldRunAutoSend(base), true);
  assert.equal(shouldRunAutoSend({ ...base, queueSize: 0 }), false);
  assert.equal(shouldRunAutoSend({ ...base, autoReplyEnabled: false }), false);
  assert.equal(shouldRunAutoSend({ ...base, running: true }), false);
  assert.equal(shouldRunAutoSend({ ...base, lastAutoSendAtMs: 1_000_000 - 60_000 }), false);
  assert.equal(shouldRunAutoSend({ ...base, lastAutoSendAtMs: 1_000_000 - 120_000 }), true);
});

test("autoSendEnabled defaults on", () => {
  assert.equal(autoSendEnabled({}), true);
  assert.equal(autoSendEnabled({ AUTO_SEND_ENABLED: "0" }), false);
  assert.equal(autoSendEnabled({ NEXT_PHASE: "phase-production-build" }), false);
});
