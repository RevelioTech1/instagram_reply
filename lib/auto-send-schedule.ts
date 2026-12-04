/** Spread a backlog of auto-replies across roughly this window. */
export const DEFAULT_AUTO_SEND_TARGET_MS = 3 * 60 * 60 * 1000;
/** Fastest drip when the queue is long (~30 replies/hour). */
export const DEFAULT_AUTO_SEND_MIN_GAP_MS = 2 * 60 * 1000;
/** Slowest drip when the queue is short. */
export const DEFAULT_AUTO_SEND_MAX_GAP_MS = 12 * 60 * 1000;
/** How often the timer wakes to see if the next auto-reply is due. */
export const DEFAULT_AUTO_SEND_TICK_MS = 30 * 1000;
export const DEFAULT_AUTO_SEND_STARTUP_DELAY_MS = 45 * 1000;

const MIN_TARGET_MS = 30 * 60 * 1000;
const MIN_GAP_MS = 60 * 1000;
const MIN_TICK_MS = 15 * 1000;

export function readAutoSendTargetMs(raw: string | undefined, fallback = DEFAULT_AUTO_SEND_TARGET_MS): number {
  if (!raw?.trim()) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < MIN_TARGET_MS) return fallback;
  return Math.floor(value);
}

export function readAutoSendGapBoundMs(
  raw: string | undefined,
  fallback: number,
  minimum: number,
): number {
  if (!raw?.trim()) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < minimum) return fallback;
  return Math.floor(value);
}

export function readAutoSendTickMs(raw: string | undefined, fallback = DEFAULT_AUTO_SEND_TICK_MS): number {
  if (!raw?.trim()) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < MIN_TICK_MS) return fallback;
  return Math.floor(value);
}

/**
 * Space auto-replies so a backlog of `queueSize` drains in about `targetMs`,
 * clamped between min/max gaps (protects Instagram quotas without stalling a
 * single waiting draft for the whole window).
 */
export function autoSendGapMs(input: {
  queueSize: number;
  targetMs?: number;
  minGapMs?: number;
  maxGapMs?: number;
}): number {
  const targetMs = input.targetMs ?? DEFAULT_AUTO_SEND_TARGET_MS;
  const minGapMs = input.minGapMs ?? DEFAULT_AUTO_SEND_MIN_GAP_MS;
  const maxGapMs = Math.max(minGapMs, input.maxGapMs ?? DEFAULT_AUTO_SEND_MAX_GAP_MS);
  const size = Math.max(1, Math.floor(input.queueSize));
  const ideal = targetMs / size;
  return Math.max(minGapMs, Math.min(maxGapMs, Math.floor(ideal)));
}

export function shouldRunAutoSend(input: {
  now: number;
  running: boolean;
  autoReplyEnabled: boolean;
  lastAutoSendAtMs: number | null;
  gapMs: number;
  queueSize: number;
}): boolean {
  if (input.running) return false;
  if (!input.autoReplyEnabled) return false;
  if (input.queueSize < 1) return false;
  if (input.lastAutoSendAtMs === null) return true;
  return input.now - input.lastAutoSendAtMs >= input.gapMs;
}

export function autoSendEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const flag = env.AUTO_SEND_ENABLED?.trim().toLowerCase();
  if (flag === "0" || flag === "false" || flag === "off") return false;
  if (env.NEXT_PHASE === "phase-production-build") return false;
  return true;
}
