// Student-facing API. It calls the two public Edge Functions with plain fetch so
// the check-in page never downloads the Supabase client library.

const baseUrl = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const publishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined;

export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

export class NetworkError extends Error {
  constructor(message = "Connection problem. Check your internet and try again.") {
    super(message);
    this.name = "NetworkError";
  }
}

async function callPublicFunction<T>(name: string, body: unknown, timeoutMs = 20_000): Promise<T> {
  if (!baseUrl || !publishableKey) {
    throw new ApiError("This check-in page is not configured correctly. Tell your lecturer.", 0);
  }
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetch(`${baseUrl}/functions/v1/${name}`, {
      method: "POST",
      headers: { apikey: publishableKey, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch {
    throw new NetworkError(controller.signal.aborted
      ? "The server took too long to answer. Check your internet and try again."
      : undefined);
  } finally {
    window.clearTimeout(timer);
  }

  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (response.ok && (payload === null || typeof payload !== "object")) {
    throw new NetworkError("The network sent back something unexpected. Trying again may help.");
  }
  if (!response.ok) {
    const details = (payload ?? {}) as { error?: unknown; code?: unknown };
    throw new ApiError(
      typeof details.error === "string" ? details.error : "Check-in could not be completed. Please try again.",
      response.status,
      typeof details.code === "string" ? details.code : undefined,
    );
  }
  return payload as T;
}

export type SessionCourse = { code: string; title: string } | null;

export type ProximityResult = {
  state: "measured" | "weak_gps" | "waiting" | "ended" | "invalid";
  bars: number;
  canSubmit: boolean;
  label: string;
  message: string;
  accuracyM?: number;
  maxAccuracyM?: number;
  distanceM?: number;
  radiusM?: number;
  moveCloserM?: number;
  course?: SessionCourse;
  scheduledStart?: string;
  scheduledEnd?: string;
};

export type LocationInput = {
  token: string;
  latitude: number;
  longitude: number;
  accuracyM: number;
  deviceKey: string;
};

export function checkProximity(input: LocationInput): Promise<ProximityResult> {
  return callPublicFunction("proximity-check", input, 12_000);
}

export type CheckInResult = {
  success: true;
  alreadyCheckedIn?: boolean;
  course?: SessionCourse;
  attendance: {
    id: string;
    submittedAt: string;
    distanceMetres: number | null;
  };
};

export function submitStudentCheckIn(input: LocationInput & { name: string; matric: string }): Promise<CheckInResult> {
  return callPublicFunction("student-check-in", input, 25_000);
}
