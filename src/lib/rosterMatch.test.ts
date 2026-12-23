import { describe, expect, it } from "vitest";
import {
  courseAttendanceStats,
  matchSessionAttendance,
  namesPlausiblyMatch,
  rosterExportRows,
  type RosterCheckIn,
} from "./rosterMatch";
import type { RosterStudentInput } from "./rosterCsv";

function student(matricNumber: string, fullName: string): RosterStudentInput {
  return {
    matricNumber,
    normalizedMatricNumber: matricNumber.replace(/\s+/g, "").toUpperCase(),
    fullName,
  };
}

function checkIn(
  student_name: string,
  matric_number: string,
  normalized_matric_number?: string,
): RosterCheckIn & { id: string } {
  return {
    id: `${matric_number}-${student_name}`,
    student_name,
    matric_number,
    normalized_matric_number:
      normalized_matric_number ??
      matric_number.replace(/\s+/g, "").toUpperCase(),
  };
}

const ROSTER = [
  student("CSC2021001", "Adaeze Okafor"),
  student("CSC2021002", "Bello Musa"),
  student("CSC2021003", "Chidi Eze"),
];

describe("matchSessionAttendance", () => {
  it("splits present, absent and unknown", () => {
    const match = matchSessionAttendance(ROSTER, [
      checkIn("Adaeze Okafor", "CSC2021001"),
      checkIn("Stranger Danger", "CSC2021999"),
    ]);
    expect(match.present.map((entry) => entry.student.fullName)).toEqual([
      "Adaeze Okafor",
    ]);
    expect(match.absent.map((entry) => entry.fullName)).toEqual([
      "Bello Musa",
      "Chidi Eze",
    ]);
    expect(match.unknown.map((entry) => entry.matric_number)).toEqual([
      "CSC2021999",
    ]);
  });

  it("matches a check-in typed with spaces and lower case", () => {
    const match = matchSessionAttendance(ROSTER, [
      checkIn("Bello Musa", "csc 2021 002"),
    ]);
    expect(match.present).toHaveLength(1);
    expect(match.present[0].student.fullName).toBe("Bello Musa");
    expect(match.unknown).toEqual([]);
  });

  it("falls back to normalizing when the record has no normalized column", () => {
    const match = matchSessionAttendance(ROSTER, [
      { student_name: "Chidi Eze", matric_number: " csc2021003 " },
    ]);
    expect(match.present).toHaveLength(1);
  });

  it("flags a name mismatch on a present student", () => {
    const match = matchSessionAttendance(ROSTER, [
      checkIn("Someone Else", "CSC2021001"),
    ]);
    expect(match.present[0].nameMismatch).toBe(true);
  });

  it("does not flag harmless name variations", () => {
    const match = matchSessionAttendance(ROSTER, [
      checkIn("Okafor Adaeze", "CSC2021001"),
    ]);
    expect(match.present[0].nameMismatch).toBe(false);
  });

  it("handles an empty roster and no check-ins", () => {
    expect(matchSessionAttendance([], [])).toEqual({
      present: [],
      absent: [],
      unknown: [],
    });
    const match = matchSessionAttendance(ROSTER, []);
    expect(match.absent).toHaveLength(3);
  });
});

describe("namesPlausiblyMatch", () => {
  it("matches identical and reordered names", () => {
    expect(namesPlausiblyMatch("Adaeze Okafor", "Adaeze Okafor")).toBe(true);
    expect(namesPlausiblyMatch("Adaeze Okafor", "Okafor Adaeze")).toBe(true);
    expect(namesPlausiblyMatch("Adaeze Okafor", "ADAEZE OKAFOR")).toBe(true);
  });

  it("tolerates dropped middle names either way round", () => {
    expect(
      namesPlausiblyMatch("Adaeze Chiamaka Okafor", "Adaeze Okafor"),
    ).toBe(true);
    expect(
      namesPlausiblyMatch("Adaeze Okafor", "Adaeze Chiamaka Okafor"),
    ).toBe(true);
  });

  it("tolerates initials", () => {
    expect(namesPlausiblyMatch("Adaeze Okafor", "A. Okafor")).toBe(true);
    expect(namesPlausiblyMatch("Adaeze Chiamaka Okafor", "A C Okafor")).toBe(true);
  });

  it("tolerates hyphens and accents", () => {
    expect(namesPlausiblyMatch("Mary Jane Watson", "Mary-Jane Watson")).toBe(true);
    expect(namesPlausiblyMatch("Adébáyọ̀ Smith", "Adebayo Smith")).toBe(true);
  });

  it("rejects sharing only a first name", () => {
    expect(namesPlausiblyMatch("Adaeze Okafor", "Adaeze Bello")).toBe(false);
  });

  it("rejects a completely different name", () => {
    expect(namesPlausiblyMatch("Adaeze Okafor", "Bello Musa")).toBe(false);
  });

  it("rejects a lone initial and empty names", () => {
    expect(namesPlausiblyMatch("Adaeze Okafor", "A")).toBe(false);
    expect(namesPlausiblyMatch("Adaeze Okafor", "")).toBe(false);
  });

  it("does not let an initial steal an exactly-matched token", () => {
    expect(namesPlausiblyMatch("Adaeze Okafor", "A Adaeze")).toBe(false);
  });
});

describe("courseAttendanceStats", () => {
  const sessions = [
    { id: "s1", status: "closed" as const },
    { id: "s2", status: "closed" as const },
    { id: "s3", status: "active" as const },
    { id: "s4", status: "scheduled" as const },
    { id: "s5", status: "expired" as const },
  ];

  it("counts only held (active/closed) sessions", () => {
    const stats = courseAttendanceStats(ROSTER, sessions, [
      { session_id: "s1", normalized_matric_number: "CSC2021001" },
      { session_id: "s2", normalized_matric_number: "CSC2021001" },
      { session_id: "s4", normalized_matric_number: "CSC2021001" },
      { session_id: "s5", normalized_matric_number: "CSC2021002" },
    ]);
    expect(stats[0].heldSessions).toBe(3);
    expect(stats[0].presentSessions).toBe(2);
    expect(stats[0].percent).toBeCloseTo(66.666, 2);
    expect(stats[1].presentSessions).toBe(0);
    expect(stats[1].percent).toBe(0);
  });

  it("counts a student once per session even with duplicate records", () => {
    const stats = courseAttendanceStats(ROSTER, sessions, [
      { session_id: "s1", normalized_matric_number: "CSC2021001" },
      { session_id: "s1", normalized_matric_number: "CSC2021001" },
    ]);
    expect(stats[0].presentSessions).toBe(1);
  });

  it("returns null percent when no session has been held", () => {
    const stats = courseAttendanceStats(
      ROSTER,
      [{ id: "s4", status: "scheduled" }],
      [],
    );
    expect(stats[0].heldSessions).toBe(0);
    expect(stats[0].percent).toBeNull();
  });
});

describe("rosterExportRows", () => {
  it("builds header + rows with a rounded percentage", () => {
    const stats = courseAttendanceStats(
      ROSTER,
      [
        { id: "s1", status: "closed" },
        { id: "s2", status: "closed" },
        { id: "s3", status: "closed" },
      ],
      [{ session_id: "s1", normalized_matric_number: "CSC2021001" }],
    );
    const rows = rosterExportRows(stats, "CSC 301");
    expect(rows[0]).toEqual([
      "Course",
      "Matric number",
      "Student name",
      "Sessions present",
      "Sessions held",
      "Attendance %",
    ]);
    expect(rows[1]).toEqual(["CSC 301", "CSC2021001", "Adaeze Okafor", 1, 3, 33.3]);
    expect(rows[2]).toEqual(["CSC 301", "CSC2021002", "Bello Musa", 0, 3, 0]);
  });
});
