import { countAutoSendQueue, getPolicy, getSecrets, listAutoSendQueue } from "./db.ts";
import {
  DEFAULT_AUTO_SEND_MAX_GAP_MS,
  DEFAULT_AUTO_SEND_MIN_GAP_MS,
  DEFAULT_AUTO_SEND_STARTUP_DELAY_MS,
  DEFAULT_AUTO_SEND_TARGET_MS,
  DEFAULT_AUTO_SEND_TICK_MS,
  autoSendEnabled,
  autoSendGapMs,
  readAutoSendGapBoundMs,
  readAutoSendTargetMs,
  readAutoSendTickMs,
  shouldRunAutoSend,
} from "./auto-send-schedule.ts";
import { deliverComment } from "./process.ts";

export type AutoSendState = {
  running: boolean;
  error: string | null;
  lastResult: string | null;
  lastSuccessAt: string | null;
  queueSize: number;
  gapMs: number;
  autoEnabled: boolean;
};

const state: AutoSendState = {
  running: false,
  error: null,
  lastResult: null,
  lastSuccessAt: null,
  queueSize: 0,
  gapMs: DEFAULT_AUTO_SEND_MIN_GAP_MS,
  autoEnabled: true,
};

let lastAutoSendAtMs: number | null = null;
let schedulerStarted = false;
let tickTimer: ReturnType<typeof setInterval> | null = null;
let startupTimer: ReturnType<typeof setTimeout> | null = null;
let activeRun: Promise<void> | null = null;

export function getAutoSendState(): AutoSendState {
  const queueSize = getPolicy().autoReply ? countAutoSendQueue() : 0;
  const gapMs = currentGapMs(queueSize);
  return {
    ...state,
    queueSize,
    gapMs,
    autoEnabled: autoSendEnabled() && getPolicy().autoReply,
  };
}

function currentGapMs(queueSize: number): number {
  return autoSendGapMs({
    queueSize,
    targetMs: readAutoSendTargetMs(process.env.AUTO_SEND_TARGET_MS, DEFAULT_AUTO_SEND_TARGET_MS),
    minGapMs: readAutoSendGapBoundMs(
      process.env.AUTO_SEND_MIN_GAP_MS,
      DEFAULT_AUTO_SEND_MIN_GAP_MS,
      60_000,
    ),
    maxGapMs: readAutoSendGapBoundMs(
      process.env.AUTO_SEND_MAX_GAP_MS,
      DEFAULT_AUTO_SEND_MAX_GAP_MS,
      60_000,
    ),
  });
}

export function startAutoSendScheduler(): void {
  if (schedulerStarted || !autoSendEnabled()) return;
  schedulerStarted = true;
  const tickMs = readAutoSendTickMs(process.env.AUTO_SEND_TICK_MS, DEFAULT_AUTO_SEND_TICK_MS);
  const startupDelayMs = readAutoSendTickMs(
    process.env.AUTO_SEND_STARTUP_DELAY_MS,
    DEFAULT_AUTO_SEND_STARTUP_DELAY_MS,
  );
  const tick = () => {
    try {
      maybeStartAutoSend();
    } catch {
      // Keep the timer alive even if a single check throws.
    }
  };
  startupTimer = setTimeout(() => {
    tick();
    tickTimer = setInterval(tick, tickMs);
    tickTimer.unref?.();
  }, startupDelayMs);
  startupTimer.unref?.();
}

export function maybeStartAutoSend(now = Date.now()): AutoSendState {
  if (!autoSendEnabled()) return getAutoSendState();
  const policy = getPolicy();
  if (!policy.autoReply) return getAutoSendState();
  const secrets = getSecrets();
  if (!secrets.accessToken || !secrets.igUserId) return getAutoSendState();

  const queueSize = countAutoSendQueue();
  const gapMs = currentGapMs(queueSize);
  state.queueSize = queueSize;
  state.gapMs = gapMs;

  if (
    !shouldRunAutoSend({
      now,
      running: state.running || Boolean(activeRun),
      autoReplyEnabled: true,
      lastAutoSendAtMs,
      gapMs,
      queueSize,
    })
  ) {
    return getAutoSendState();
  }

  state.running = true;
  state.error = null;
  activeRun = runNextAutoSend()
    .catch((error: unknown) => {
      state.error = error instanceof Error ? error.message : "Не удалось отправить автоответ.";
    })
    .finally(() => {
      state.running = false;
      activeRun = null;
    });
  return getAutoSendState();
}

async function runNextAutoSend(): Promise<void> {
  const next = listAutoSendQueue(1)[0];
  if (!next) {
    state.lastResult = "Очередь автоответов пуста.";
    return;
  }
  const comment = await deliverComment(next.id);
  lastAutoSendAtMs = Date.now();
  state.lastSuccessAt = new Date(lastAutoSendAtMs).toISOString();
  state.queueSize = countAutoSendQueue();
  state.gapMs = currentGapMs(state.queueSize);
  if (!comment) {
    state.lastResult = `Черновик ${next.id} исчез до отправки.`;
    return;
  }
  if (comment.status === "replied") {
    state.lastResult = `Автоответ ушёл (@${comment.username}). В очереди ещё ${state.queueSize}.`;
    return;
  }
  state.lastResult =
    comment.replyError?.trim() ||
    `Автоответ для @${comment.username} не ушёл (статус: ${comment.status}).`;
}
