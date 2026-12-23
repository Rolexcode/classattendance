import { normalizeMatric } from "./matric";
import type { RosterStudentInput } from "./rosterCsv";

/**
 * Pure read-time matching between the optional class roster and attendance
 * records.
 *
 * The check-in path is untouched by the roster: students check in exactly
 * as before, and matching happens afterwards, when the lecturer or HOC
 * views a session. A check-in whose matric is not on the class list is
 * flagged "Not on class list" — never blocked — and a roster student with
 * no check-in is simply absent for that session.
 */

export type RosterCheckIn = {
  student_name: string;
  matric_number: string;
  normalized_matric_number?: string | null;
};

export type PresentStudent<T extends RosterCheckIn> = {
  student: RosterStudentInput;
  checkIn: T;
  /** True when the name typed at check-in does not plausibly match the roster name. */
  nameMismatch: boolean;
};

export type SessionRosterMatch<T extends RosterCheckIn> = {
  present: PresentStudent<T>[];
  absent: RosterStudentInput[];
  /** Check-ins whose matric number is not on the class list. */
  unknown: T[];
};

function checkInNormalized(checkIn: RosterCheckIn): string {
  return checkIn.normalized_matric_number
    ? checkIn.normalized_matric_number
    : normalizeMatric(checkIn.matric_number);
}

/**
 * Splits one session's check-ins against the class list.
 *
 * Present/absent follow roster order; unknown follows check-in order.
 * The database already guarantees one check-in per normalized matric per
 * session, so a repeated matric here keeps the first check-in and ignores
 * the rest rather than double-counting.
 */
export function matchSessionAttendance<T extends RosterCheckIn>(
  roster: RosterStudentInput[],
  checkIns: T[],
): SessionRosterMatch<T> {
  const rosterByNormalized = new Map(
    roster.map((student) => [student.normalizedMatricNumber, student]),
  );
  const presentByNormalized = new Map<string, PresentStudent<T>>();
  const unknown: T[] = [];
  const seenUnknown = new Set<string>();

  for (const checkIn of checkIns) {
    const normalized = checkInNormalized(checkIn);
    const student = rosterByNormalized.get(normalized);
    if (!student) {
      if (!seenUnknown.has(normalized)) {
        seenUnknown.add(normalized);
        unknown.push(checkIn);
      }
      continue;
    }
    if (!presentByNormalized.has(normalized)) {
      presentByNormalized.set(normalized, {
        student,
        checkIn,
        nameMismatch: !namesPlausiblyMatch(student.fullName, checkIn.student_name),
      });
    }
  }

  const present: PresentStudent<T>[] = [];
  const absent: RosterStudentInput[] = [];
  for (const student of roster) {
    const match = presentByNormalized.get(student.normalizedMatricNumber);
    if (match) present.push(match);
    else absent.push(student);
  }

  return { present, absent, unknown };
}

/**
 * Name tokens for comparison: lowercased, accents stripped, punctuation
 * (including hyphens and the dot in "A.") treated as separators.
 */
function nameTokens(name: string): string[] {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token !== "");
}

function tokensCompatible(a: string, b: string): boolean {
  if (a === b) return true;
  // An initial matches the name it stands for: "A" ~ "Adaeze".
  if (a.length === 1 && b.startsWith(a)) return true;
  if (b.length === 1 && a.startsWith(b)) return true;
  return false;
}

/**
 * Tolerant name comparison for the mismatch warning. Students type their
 * name at check-in, so the roster spelling and the typed spelling differ
 * in harmless ways all the time:
 *
 *   "Okafor Adaeze"        vs roster "Adaeze Okafor"          (order)
 *   "Adaeze Okafor"        vs roster "Adaeze Chiamaka Okafor" (middle name dropped)
 *   "A. Okafor"            vs roster "Adaeze Okafor"          (initial)
 *   "Mary-Jane Watson"     vs roster "Mary Jane Watson"       (hyphen)
 *
 * The rule: every token of the shorter name must match a distinct token
 * of the longer name (exactly, or as an initial). Sharing only a first
 * name ("Adaeze Bello" checking in as roster "Adaeze Okafor") does not
 * match, and neither does a lone initial. This only drives a warning
 * badge; it never blocks or changes a check-in.
 */
export function namesPlausiblyMatch(rosterName: string, checkInName: string): boolean {
  const rosterTokens = nameTokens(rosterName);
  const checkInTokens = nameTokens(checkInName);
  if (rosterTokens.length === 0 || checkInTokens.length === 0) return false;

  const [shorter, longer] =
    rosterTokens.length <= checkInTokens.length
      ? [rosterTokens, checkInTokens]
      : [checkInTokens, rosterTokens];

  // A single initial proves nothing on its own.
  if (shorter.length === 1 && shorter[0].length === 1) return false;

  const used = new Array<boolean>(longer.length).fill(false);
  // Exact matches first, so an initial cannot steal a token another
  // token needs exactly ("A Adaeze" vs "Adaeze Okafor" should fail:
  // the initial has nothing left to stand for).
  const unmatched: string[] = [];
  for (const token of shorter) {
    const index = longer.findIndex((other, i) => !used[i] && other === token);
    if (index >= 0) used[index] = true;
    else unmatched.push(token);
  }
  for (const token of unmatched) {
    const index = longer.findIndex(
      (other, i) => !used[i] && tokensCompatible(token, other),
    );
    if (index < 0) return false;
    used[index] = true;
  }
  return true;
}

export type RosterSessionLike = {
  id: string;
  status: "scheduled" | "active" | "closed" | "expired";
};

export type RosterRecordLike = {
  session_id: string;
  normalized_matric_number: string;
};

export type StudentAttendanceStat = {
  student: RosterStudentInput;
  /** Held sessions this student checked in to. */
  presentSessions: number;
  /** Sessions held for the course (active or closed). */
  heldSessions: number;
  /** presentSessions / heldSessions as a percentage, or null if none held yet. */
  percent: number | null;
};

/**
 * Per-student attendance percentage for a course.
 *
 * "Held" means the session actually ran: status active (running now) or
 * closed. Scheduled sessions that have not happened and expired sessions
 * that were never activated do not count against anyone. A student who
 * joined the roster mid-semester is measured against all held sessions —
 * the roster has no join date, and the export shows the raw counts so the
 * lecturer can judge.
 */
export function courseAttendanceStats(
  roster: RosterStudentInput[],
  sessions: RosterSessionLike[],
  records: RosterRecordLike[],
): StudentAttendanceStat[] {
  const heldSessionIds = new Set(
    sessions
      .filter((session) => session.status === "active" || session.status === "closed")
      .map((session) => session.id),
  );
  const heldSessions = heldSessionIds.size;

  const presentByNormalized = new Map<string, Set<string>>();
  for (const record of records) {
    if (!heldSessionIds.has(record.session_id)) continue;
    let sessionIds = presentByNormalized.get(record.normalized_matric_number);
    if (!sessionIds) {
      sessionIds = new Set();
      presentByNormalized.set(record.normalized_matric_number, sessionIds);
    }
    sessionIds.add(record.session_id);
  }

  return roster.map((student) => {
    const presentSessions =
      presentByNormalized.get(student.normalizedMatricNumber)?.size ?? 0;
    return {
      student,
      presentSessions,
      heldSessions,
      percent: heldSessions === 0 ? null : (presentSessions / heldSessions) * 100,
    };
  });
}

/** CSV rows (header first) for the owner's class-list attendance export. */
export function rosterExportRows(
  stats: StudentAttendanceStat[],
  courseCode: string,
): unknown[][] {
  return [
    [
      "Course",
      "Matric number",
      "Student name",
      "Sessions present",
      "Sessions held",
      "Attendance %",
    ],
    ...stats.map((stat) => [
      courseCode,
      stat.student.matricNumber,
      stat.student.fullName,
      stat.presentSessions,
      stat.heldSessions,
      stat.percent === null ? "" : Math.round(stat.percent * 10) / 10,
    ]),
  ];
}
