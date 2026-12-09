import { supabase } from "./supabase";

export type AttendanceSessionRow = {
  id: string;
  course_id: string;
  status: "scheduled" | "active" | "closed" | "expired";
  scheduled_start: string;
  scheduled_end: string;
  allowed_radius_m: number;
  activated_at: string | null;
  created_at: string;
};

export type AttendanceSessionInput = {
  courseId: string;
  scheduledStart: string;
  durationMinutes?: number;
  allowedRadiusM?: number;
};

async function invoke<T>(functionName: string, body: Record<string, unknown>): Promise<T> {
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

export async function listLecturerSessions(): Promise<AttendanceSessionRow[]> {
  const { data, error } = await supabase
    .from("attendance_sessions")
    .select("id, course_id, status, scheduled_start, scheduled_end, allowed_radius_m, activated_at, created_at")
    .order("created_at", { ascending: false });

  if (error) throw error;
  return (data ?? []) as unknown as AttendanceSessionRow[];
}

export async function createAttendanceSession(
  input: AttendanceSessionInput,
): Promise<{ session: AttendanceSessionRow; token: string }> {
  return invoke("create-session", input as unknown as Record<string, unknown>);
}

export async function activateAttendanceSession(
  sessionId: string,
  location: { latitude: number; longitude: number; accuracyM: number },
): Promise<{ session: Partial<AttendanceSessionRow> & { id: string; status: "active" } }> {
  return invoke("activate-session", { sessionId, ...location });
}

export async function closeAttendanceSession(
  sessionId: string,
): Promise<{ session: { id: string; status: "closed" } }> {
  return invoke("close-session", { sessionId });
}

export async function rotateAttendanceQr(
  sessionId: string,
): Promise<{ token: string; previousQrInvalidated: boolean }> {
  return invoke("rotate-session-qr", { sessionId });
}

export type StudentCheckInInput = {
  token: string;
  name: string;
  matric: string;
  latitude: number;
  longitude: number;
  accuracyM: number;
  deviceKey: string;
};

export async function submitStudentCheckIn(
  input: StudentCheckInInput,
): Promise<{
  success: true;
  alreadyCheckedIn?: boolean;
  attendance: {
    id: string;
    submittedAt: string;
    verificationStatus: "accepted" | "flagged";
    distanceMetres: number;
  };
}> {
  return invoke("student-check-in", input as unknown as Record<string, unknown>);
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
  submitted_at: string;
  verification_status: "accepted" | "flagged";
};

const LIST_COLUMNS = "id, student_name, matric_number, submitted_at, verification_status";

// Check-ins for one session, one page at a time. Row Level Security limits this
// to the signed-in lecturer's own sessions.
export async function listSessionAttendance(
  sessionId: string,
  options: { page: number; pageSize: number; search: string },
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

// Number of check-ins per session, counted by the database.
export async function getAttendanceCounts(): Promise<Map<string, number>> {
  const { data, error } = await supabase.rpc("lecturer_attendance_counts");
  if (error) throw error;
  const counts = new Map<string, number>();
  for (const row of (data ?? []) as { session_id: string; present_count: number | string }[]) {
    counts.set(row.session_id, Number(row.present_count));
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

export type ProximityResult = {
  state: "measured" | "weak_gps" | "waiting" | "ended" | "invalid";
  bars: number;
  canSubmit: boolean;
  label: string;
  message: string;
  accuracyM?: number;
  maxAccuracyM?: number;
};

// Asks the server how close this reading is to the lecturer. The answer is a
// signal level only; the exact distance and the lecturer's position stay private.
export async function checkProximity(input: {
  token: string;
  latitude: number;
  longitude: number;
  accuracyM: number;
  deviceKey: string;
}): Promise<ProximityResult> {
  return invoke("proximity-check", input as unknown as Record<string, unknown>);
}
