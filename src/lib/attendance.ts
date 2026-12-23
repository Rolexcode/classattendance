import { supabase } from "./supabase";

export type AttendanceSessionRow = {
  id: string;
  course_id: string;
  status: "scheduled" | "active" | "closed" | "expired";
  scheduled_start: string;
  scheduled_end: string;
  allowed_radius_m: number;
  activated_at: string | null;
  closed_at?: string | null;
  created_at: string;
  lecturer_accuracy_m?: number | null;
  // Audit: who created / activated (last anchored) / closed the session.
  // closed_by is null when the session was auto-closed by expiry.
  created_by?: string | null;
  activated_by?: string | null;
  closed_by?: string | null;
};

export type AttendanceSessionInput = {
  courseId: string;
  scheduledStart: string;
  durationMinutes?: number;
  allowedRadiusM?: number;
};

/** Calls an Edge Function and surfaces its JSON error message, if any. */
export async function invokeEdgeFunction<T>(
  functionName: string,
  body: Record<string, unknown>,
): Promise<T> {
  const { data, error } = await supabase.functions.invoke<T>(functionName, { body });

  if (error) {
    let payload: Record<string, unknown> = {};
    const context = (error as { context?: unknown }).context;
    if (context instanceof Response) {
      try {
        payload = await context.clone().json() as Record<string, unknown>;
      } catch {
        // Keep the SDK message if the response is not JSON.
      }
      const enriched = new Error(
        typeof payload.error === "string" ? payload.error : error.message || "The request could not be completed.",
      ) as Error & Record<string, unknown>;
      enriched.status = context.status;
      for (const key of ["code", "details", "hint"] as const) {
        if (typeof payload[key] === "string") enriched[key] = payload[key];
      }
      throw enriched;
    }
    throw error;
  }

  if (!data) throw new Error("The server returned an empty response.");
  return data;
}

const SESSION_COLUMNS =
  "id, course_id, status, scheduled_start, scheduled_end, allowed_radius_m, " +
  "activated_at, closed_at, created_at, lecturer_accuracy_m, " +
  "created_by, activated_by, closed_by";
const SESSION_COLUMNS_LEGACY =
  "id, course_id, status, scheduled_start, scheduled_end, allowed_radius_m, " +
  "activated_at, created_at, lecturer_accuracy_m, created_by";

/**
 * Sessions for every course the signed-in user manages: their own courses
 * plus any course delegated to them. Row Level Security is the scope; there
 * is deliberately no lecturer filter here.
 */
export async function listLecturerSessions(): Promise<AttendanceSessionRow[]> {
  const query = (columns: string) =>
    supabase
      .from("attendance_sessions")
      .select(columns)
      .order("created_at", { ascending: false });

  let { data, error } = await query(SESSION_COLUMNS);
  // Deploy-order safety: if the frontend ships before migration 0014, the
  // audit columns do not exist yet. Retry without them instead of breaking
  // the whole dashboard.
  if (error && (error.code === "42703" || error.code === "PGRST204")) {
    ({ data, error } = await query(SESSION_COLUMNS_LEGACY));
  }

  if (error) throw error;
  return (data ?? []) as unknown as AttendanceSessionRow[];
}

export async function createAttendanceSession(
  input: AttendanceSessionInput,
): Promise<{ session: AttendanceSessionRow; token: string }> {
  return invokeEdgeFunction("create-session", input as unknown as Record<string, unknown>);
}

export async function activateAttendanceSession(
  sessionId: string,
  location: { latitude: number; longitude: number; accuracyM: number },
  options: { recapture?: boolean } = {},
): Promise<{ session: Partial<AttendanceSessionRow> & { id: string; status: "active" } }> {
  return invokeEdgeFunction("activate-session", { sessionId, ...location, recapture: options.recapture === true });
}

export async function closeAttendanceSession(
  sessionId: string,
): Promise<{ session: { id: string; status: "closed" } }> {
  return invokeEdgeFunction("close-session", { sessionId });
}

export async function rotateAttendanceQr(
  sessionId: string,
): Promise<{ token: string; previousQrInvalidated: boolean }> {
  return invokeEdgeFunction("rotate-session-qr", { sessionId });
}

export type AttendanceRecordRow = {
  id: string;
  session_id: string;
  student_name: string;
  matric_number: string;
  submitted_at: string;
  verification_status: "accepted" | "flagged";
  distance_from_lecturer_m: number;
};

export type AttendanceListRow = {
  id: string;
  student_name: string;
  matric_number: string;
  /** Matching key for the optional class roster (see lib/matric.ts). */
  normalized_matric_number: string;
  submitted_at: string;
  verification_status: "accepted" | "flagged";
  distance_from_lecturer_m: number | null;
  student_accuracy_m: number | null;
  flag_reasons: string[] | null;
};

const LIST_COLUMNS =
  "id, student_name, matric_number, normalized_matric_number, submitted_at, verification_status, distance_from_lecturer_m, student_accuracy_m, flag_reasons";

const FLAG_LABELS: Record<string, string> = {
  identical_location: "Same exact location as another check-in",
  typed_location: "Location looks typed in, not from a phone's GPS",
  matric_contested: "Someone on another phone also tried this matric number",
};

export function describeFlags(reasons: string[] | null | undefined): string {
  return (reasons ?? []).map((reason) => FLAG_LABELS[reason] ?? reason).join("; ");
}

// Check-ins for one session, one page at a time. Row Level Security limits this
// to the signed-in lecturer's own sessions.
export async function listSessionAttendance(
  sessionId: string,
  options: { page: number; pageSize: number; search: string; flaggedOnly?: boolean },
): Promise<{ rows: AttendanceListRow[]; total: number }> {
  const from = options.page * options.pageSize;
  let query = supabase
    .from("attendance_records")
    .select(LIST_COLUMNS, { count: "exact" })
    .eq("session_id", sessionId)
    .order("submitted_at", { ascending: true })
    .order("id", { ascending: true })
    .range(from, from + options.pageSize - 1);

  // Characters that have a meaning inside a PostgREST filter are removed.
  const term = options.search.replace(/[,()%*\\]/g, " ").trim();
  if (term) query = query.or(`student_name.ilike.%${term}%,matric_number.ilike.%${term}%`);
  if (options.flaggedOnly) query = query.eq("verification_status", "flagged");

  const { data, error, count } = await query;
  if (error) throw error;
  return { rows: (data ?? []) as AttendanceListRow[], total: count ?? 0 };
}

// Every check-in for one session, fetched in pages so the 1,000-row API limit
// can never silently cut a large class short.
export async function fetchAllSessionAttendance(sessionId: string): Promise<AttendanceListRow[]> {
  const pageSize = 1000;
  const all: AttendanceListRow[] = [];
  for (let page = 0; page < 100; page += 1) {
    const { data, error } = await supabase
      .from("attendance_records")
      .select(LIST_COLUMNS)
      .eq("session_id", sessionId)
      .order("submitted_at", { ascending: true })
      .order("id", { ascending: true })
      .range(page * pageSize, page * pageSize + pageSize - 1);
    if (error) throw error;
    const rows = (data ?? []) as AttendanceListRow[];
    all.push(...rows);
    if (rows.length < pageSize) break;
  }
  return all;
}

export type SessionCounts = { present: number; flagged: number };

// Check-ins and flagged check-ins per session, counted by the database.
export async function getAttendanceCounts(): Promise<Map<string, SessionCounts>> {
  const { data, error } = await supabase.rpc("lecturer_attendance_counts");
  if (error) throw error;
  const counts = new Map<string, SessionCounts>();
  for (const row of (data ?? []) as { session_id: string; present_count: number | string; flagged_count?: number | string | null }[]) {
    counts.set(row.session_id, { present: Number(row.present_count), flagged: Number(row.flagged_count ?? 0) });
  }
  return counts;
}

export async function listRecentAttendance(limit: number): Promise<AttendanceRecordRow[]> {
  const { data, error } = await supabase
    .from("attendance_records")
    .select("id, session_id, student_name, matric_number, submitted_at, verification_status, distance_from_lecturer_m")
    .order("submitted_at", { ascending: false })
    .limit(limit);

  if (error) throw error;
  return (data ?? []) as AttendanceRecordRow[];
}

// Closes this lecturer's sessions whose time has run out. An active session
// whose time is up becomes closed; one that was never activated becomes expired.
// A failure here must never stop the dashboard from loading.
export async function expireStaleSessions(): Promise<void> {
  const { error } = await supabase.rpc("expire_stale_sessions");
  if (error) console.warn("Could not close timed-out sessions:", error.message);
}
