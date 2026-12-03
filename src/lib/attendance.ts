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

export async function listLecturerAttendanceRecords(): Promise<AttendanceRecordRow[]> {
  const { data: sessions, error: sessionsError } = await supabase
    .from("attendance_sessions")
    .select("id");

  if (sessionsError) throw sessionsError;
  const sessionIds = (sessions ?? []).map((session) => session.id as string);
  if (sessionIds.length === 0) return [];

  const { data, error } = await supabase
    .from("attendance_records")
    .select("id, session_id, student_name, matric_number, submitted_at, verification_status, distance_from_lecturer_m")
    .in("session_id", sessionIds)
    .order("submitted_at", { ascending: false });

  if (error) throw error;
  return (data ?? []) as AttendanceRecordRow[];
}
