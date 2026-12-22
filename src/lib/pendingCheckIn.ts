import { ApiError, NetworkError, submitStudentCheckIn, type CheckInResult } from "./studentApi";
import { getDeviceKey } from "./deviceKey";

export type PendingCheckIn = {
  name: string;
  matric: string;
  latitude: number;
  longitude: number;
  accuracyM: number;
  capturedAt: number;
  sends: number;
  everSent: boolean;
};

export class OfflineError extends Error {
  constructor() {
    super("You're offline. Your attendance is saved on this phone and will be sent when you're back online.");
    this.name = "OfflineError";
  }
}

export class RetryLimitError extends Error {
  constructor() {
    super("We couldn't get through yet. Move to where your network is stronger, then tap Send now.");
    this.name = "RetryLimitError";
  }
}

const pendingKey = (token: string) => `classattendance:pending:${token.slice(0, 32)}`;
const MAX_PENDING_MS = 10 * 60_000;

// The server accepts 10 attempts per phone in 10 minutes, so automatic sending stops at 8.
export const MAX_AUTOMATIC_SENDS = 8;
const RETRY_DELAYS_MS = [0, 2_000, 5_000, 10_000, 20_000];

export function readPending(token: string): PendingCheckIn | null {
  try {
    const raw = localStorage.getItem(pendingKey(token));
    if (!raw) return null;
    const value = JSON.parse(raw) as PendingCheckIn;
    if (typeof value.capturedAt !== "number" || Date.now() - value.capturedAt > MAX_PENDING_MS) {
      localStorage.removeItem(pendingKey(token));
      return null;
    }
    return value;
  } catch {
    return null;
  }
}

export function savePending(token: string, value: PendingCheckIn) {
  try {
    localStorage.setItem(pendingKey(token), JSON.stringify(value));
  } catch {
    return;
  }
}

export function clearPending(token: string) {
  try {
    localStorage.removeItem(pendingKey(token));
  } catch {
    return;
  }
}

export function isRetryable(error: unknown): boolean {
  if (error instanceof NetworkError) return true;
  if (error instanceof ApiError) return error.status === 408 || error.status >= 500;
  return false;
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (ms <= 0 || signal.aborted) return resolve();
    const done = () => {
      window.clearTimeout(timer);
      window.removeEventListener("online", done);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = window.setTimeout(done, ms);
    window.addEventListener("online", done);
    signal.addEventListener("abort", done);
  });
}

export type SendOutcome = { result: CheckInResult; earlierSendMayHaveLanded: boolean };

export async function sendPending(
  token: string,
  pending: PendingCheckIn,
  options: { signal: AbortSignal; onAttempt?: (attempt: number, of: number) => void },
): Promise<SendOutcome> {
  const sentBefore = pending.everSent;
  let lastError: unknown = null;
  const attempts = Math.min(RETRY_DELAYS_MS.length, Math.max(0, MAX_AUTOMATIC_SENDS - pending.sends));
  if (attempts === 0) throw new RetryLimitError();

  for (let index = 0; index < attempts; index += 1) {
    await wait(RETRY_DELAYS_MS[index], options.signal);
    if (options.signal.aborted) break;
    if (!navigator.onLine) throw new OfflineError();
    pending.sends += 1;
    pending.everSent = true;
    savePending(token, pending);
    options.onAttempt?.(index + 1, attempts);
    try {
      const result = await submitStudentCheckIn({
        token,
        name: pending.name,
        matric: pending.matric,
        latitude: pending.latitude,
        longitude: pending.longitude,
        accuracyM: pending.accuracyM,
        deviceKey: getDeviceKey(),
      });
      return { result, earlierSendMayHaveLanded: sentBefore || index > 0 };
    } catch (error) {
      if (!isRetryable(error)) throw error;
      lastError = error;
    }
  }
  throw lastError ?? new NetworkError();
}
