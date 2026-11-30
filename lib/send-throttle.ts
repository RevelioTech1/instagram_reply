/** Minimum gap between outbound Instagram replies (Direct / public comment). */
export const DEFAULT_SEND_GAP_MS = 3_000;
const MIN_SEND_GAP_MS = 1_000;

let lastSendAtMs = 0;
let queue: Promise<void> = Promise.resolve();

export function readSendGapMs(raw: string | undefined, fallback = DEFAULT_SEND_GAP_MS): number {
  if (!raw?.trim()) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < MIN_SEND_GAP_MS) return fallback;
  return Math.floor(value);
}

/** Serialize sends and space them so we do not burst Graph write calls. */
export async function waitForSendSlot(
  gapMs = readSendGapMs(process.env.SEND_GAP_MS, DEFAULT_SEND_GAP_MS),
): Promise<void> {
  const gap = Math.max(MIN_SEND_GAP_MS, gapMs);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const previous = queue;
  queue = previous.then(() => gate);
  await previous;
  try {
    const wait = Math.max(0, gap - (Date.now() - lastSendAtMs));
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    lastSendAtMs = Date.now();
  } finally {
    release();
  }
}

/** Test helper — do not use in production paths. */
export function resetSendThrottleForTests(): void {
  lastSendAtMs = 0;
  queue = Promise.resolve();
}
