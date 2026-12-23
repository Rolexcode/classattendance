import { supabase } from "./supabase";
import { invokeEdgeFunction } from "./attendance";
import type { RosterStudentInput } from "./rosterCsv";
import {
  courseAttendanceStats,
  type RosterRecordLike,
  type RosterSessionLike,
  type StudentAttendanceStat,
} from "./rosterMatch";

/**
 * Class roster data access. Reads go straight to Supabase under Row Level
 * Security (course owner or active delegate); writes go through the
 * manage-roster Edge Function, which only the approved course owner can
 * use. Students never see the roster.
 */

export type CourseRosterRow = {
  id: string;
  course_id: string;
  source_filename: string | null;
  uploaded_by: string | null;
  uploaded_at: string;
  student_count: number;
  created_at: string;
  updated_at: string;
};

export type RosterStudentRow = {
  id: string;
  course_id: string;
  matric_number: string;
  normalized_matric_number: string;
  full_name: string;
  created_at: string;
};

export type CourseRoster = {
  /** Upload provenance; null when no roster has been uploaded (or a
   *  delete was interrupted after the students were removed). */
  roster: CourseRosterRow | null;
  students: RosterStudentInput[];
};

const ROSTER_COLUMNS =
  "id, course_id, source_filename, uploaded_by, uploaded_at, " +
  "student_count, created_at, updated_at";
const STUDENT_COLUMNS =
  "id, course_id, matric_number, normalized_matric_number, full_name, created_at";

const PAGE_SIZE = 1000;

function isMissingTable(code: string | undefined): boolean {
  return code === "42P01" || code === "PGRST205" || code === "PGRST204";
}

/**
 * The class list for one course, or an empty roster when none was
 * uploaded. Deploy-order safety: if this frontend ships before migration
 * 0015, the tables do not exist and that reads as "no class list" instead
 * of breaking the course view.
 */
export async function fetchCourseRoster(courseId: string): Promise<CourseRoster> {
  const { data: roster, error: rosterError } = await supabase
    .from("course_rosters")
    .select(ROSTER_COLUMNS)
    .eq("course_id", courseId)
    .maybeSingle();
  if (rosterError) {
    if (isMissingTable(rosterError.code)) return { roster: null, students: [] };
    throw rosterError;
  }

  const students: RosterStudentInput[] = [];
  for (let page = 0; page < 20; page += 1) {
    const { data, error } = await supabase
      .from("roster_students")
      .select(STUDENT_COLUMNS)
      .eq("course_id", courseId)
      .order("full_name", { ascending: true })
      .order("normalized_matric_number", { ascending: true })
      .range(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE - 1);
    if (error) {
      if (isMissingTable(error.code)) return { roster: null, students: [] };
      throw error;
    }
    const rows = (data ?? []) as unknown as RosterStudentRow[];
    students.push(
      ...rows.map((row) => ({
        matricNumber: row.matric_number,
        normalizedMatricNumber: row.normalized_matric_number,
        fullName: row.full_name,
      })),
    );
    if (rows.length < PAGE_SIZE) break;
  }

  return {
    roster: (roster as unknown as CourseRosterRow | null) ?? null,
    students,
  };
}

export type SaveRosterResult = {
  roster: CourseRosterRow;
  saved: number;
  duplicatesRemoved: number;
  removed: number;
};

export async function replaceCourseRoster(input: {
  courseId: string;
  students: RosterStudentInput[];
  sourceFilename: string | null;
}): Promise<SaveRosterResult> {
  return invokeEdgeFunction<SaveRosterResult>("manage-roster", {
    action: "replace",
    courseId: input.courseId,
    sourceFilename: input.sourceFilename,
    students: input.students.map((student) => ({
      matricNumber: student.matricNumber,
      fullName: student.fullName,
    })),
  });
}

export async function mergeCourseRoster(input: {
  courseId: string;
  students: RosterStudentInput[];
  sourceFilename: string | null;
}): Promise<SaveRosterResult> {
  return invokeEdgeFunction<SaveRosterResult>("manage-roster", {
    action: "merge",
    courseId: input.courseId,
    sourceFilename: input.sourceFilename,
    students: input.students.map((student) => ({
      matricNumber: student.matricNumber,
      fullName: student.fullName,
    })),
  });
}

export async function deleteCourseRoster(
  courseId: string,
): Promise<{ deleted: boolean; removedStudents: number }> {
  return invokeEdgeFunction("manage-roster", {
    action: "delete",
    courseId,
  });
}

/**
 * Per-student attendance percentages for a course: its sessions plus the
 * check-in records for held sessions, fetched in pages/chunks so API row
 * limits and URL length can never silently cut a large class short.
 * Row Level Security scopes both queries to courses the caller manages.
 */
export async function fetchCourseAttendanceStats(
  courseId: string,
  students: RosterStudentInput[],
): Promise<StudentAttendanceStat[]> {
  const { data: sessionData, error: sessionError } = await supabase
    .from("attendance_sessions")
    .select("id, status")
    .eq("course_id", courseId)
    .order("created_at", { ascending: true });
  if (sessionError) throw sessionError;
  const sessions = (sessionData ?? []) as RosterSessionLike[];

  const heldSessionIds = sessions
    .filter((session) => session.status === "active" || session.status === "closed")
    .map((session) => session.id);

  const records: RosterRecordLike[] = [];
  // Chunk the session-id list so the request URL stays a sane length even
  // for a course with hundreds of sessions.
  const SESSION_CHUNK = 50;
  for (let start = 0; start < heldSessionIds.length; start += SESSION_CHUNK) {
    const chunk = heldSessionIds.slice(start, start + SESSION_CHUNK);
    for (let page = 0; page < 100; page += 1) {
      const { data, error } = await supabase
        .from("attendance_records")
        .select("session_id, normalized_matric_number")
        .in("session_id", chunk)
        .order("id", { ascending: true })
        .range(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE - 1);
      if (error) throw error;
      const rows = (data ?? []) as RosterRecordLike[];
      records.push(...rows);
      if (rows.length < PAGE_SIZE) break;
    }
  }

  return courseAttendanceStats(students, sessions, records);
}
