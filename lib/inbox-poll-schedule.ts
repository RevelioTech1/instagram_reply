/** Default: pull new comments every 7 minutes. */
export const DEFAULT_INBOX_POLL_INTERVAL_MS = 7 * 60 * 1000;
/**
 * Reconcile open drafts via GET /{comment-id}/replies less often than ingest —
 * those calls are the bulk of Graph read traffic.
 */
export const DEFAULT_INBOX_RECONCILE_INTERVAL_MS = 30 * 60 * 1000;
/** Wait this long after a delivery failure before checking Instagram for a hand reply. */
export const DEFAULT_FAILED_RECONCILE_AGE_MS = 2 * 60 * 60 * 1000;
/** How often the in-process timer wakes up to check staleness. */
export const DEFAULT_INBOX_POLL_TICK_MS = 60 * 1000;
/** After a failed poll, wait before retrying so we do not hammer Graph. */
export const DEFAULT_INBOX_POLL_RETRY_MS = 5 * 60 * 1000;
/** Let the process become healthy before the first scheduled attempt. */
export const DEFAULT_INBOX_POLL_STARTUP_DELAY_MS = 60 * 1000;

const MIN_POLL_INTERVAL_MS = 5 * 60 * 1000;
const MIN_TICK_MS = 30 * 1000;

export function readInboxPollIntervalMs(raw: string | undefined, fallback: number): number {
  if (!raw?.trim()) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < MIN_POLL_INTERVAL_MS) return fallback;
  return Math.floor(value);
}

export function readInboxTickMs(raw: string | undefined, fallback: number): number {
  if (!raw?.trim()) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < MIN_TICK_MS) return fallback;
  return Math.floor(value);
}

const MIN_FAILED_AGE_MS = 30 * 60 * 1000;

/** How old a failed delivery must be before we re-check Instagram for a hand reply. */
export function readFailedReconcileAgeMs(
  raw: string | undefined,
  fallback = DEFAULT_FAILED_RECONCILE_AGE_MS,
): number {
  if (!raw?.trim()) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < MIN_FAILED_AGE_MS) return fallback;
  return Math.floor(value);
}

export function inboxPollEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const flag = env.INBOX_POLL_ENABLED?.trim().toLowerCase();
  if (flag === "0" || flag === "false" || flag === "off") return false;
  if (env.NEXT_PHASE === "phase-production-build") return false;
  return true;
}

export function shouldRunScheduledInboxPoll(input: {
  now: number;
  intervalMs: number;
  retryAfterFailureMs: number;
  running: boolean;
  lastSuccessAtMs: number | null;
  lastAttemptAtMs: number | null;
  lastAttemptFailed: boolean;
}): boolean {
  if (input.running) return false;
  if (input.lastAttemptFailed && input.lastAttemptAtMs !== null) {
    if (input.now - input.lastAttemptAtMs < input.retryAfterFailureMs) return false;
  }
  if (input.lastSuccessAtMs === null) return true;
  return input.now - input.lastSuccessAtMs >= input.intervalMs;
}

/** Whether this poll pass should also hit GET /{comment-id}/replies for open drafts. */
export function shouldReconcileOpenReplies(input: {
  now: number;
  reconcileIntervalMs: number;
  lastReconcileAtMs: number | null;
  force: boolean;
}): boolean {
  if (input.force) return true;
  if (input.lastReconcileAtMs === null) return true;
  return input.now - input.lastReconcileAtMs >= input.reconcileIntervalMs;
}
