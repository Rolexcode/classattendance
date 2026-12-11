// What a student's own phone remembers: their details for the next lecture, and
// the check-ins already made on this phone so reopening a QR shows the result
// instead of asking again.

import type { SessionCourse } from "./studentApi";

export type RememberedCheckIn = {
  name: string;
  matric: string;
  submittedAt: string;
  distanceM: number | null;
  accuracyM: number | null;
  course: SessionCourse;
};

const DETAILS_KEY = "classattendance:student";
const checkInKey = (token: string) => `classattendance:checked-in:${token.slice(0, 32)}`;
const MAX_REMEMBERED_MS = 7 * 24 * 60 * 60_000;

function read<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) as T : null;
  } catch {
    return null;
  }
}

function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage can be full or blocked; the page still works without it.
  }
}

export function readStudentDetails(): { name: string; matric: string } {
  const saved = read<{ name?: unknown; matric?: unknown }>(DETAILS_KEY);
  return {
    name: typeof saved?.name === "string" ? saved.name : "",
    matric: typeof saved?.matric === "string" ? saved.matric : "",
  };
}

export function saveStudentDetails(name: string, matric: string) {
  write(DETAILS_KEY, { name, matric });
}

export function readCheckIn(token: string): RememberedCheckIn | null {
  const saved = read<RememberedCheckIn>(checkInKey(token));
  if (!saved || typeof saved.submittedAt !== "string" || typeof saved.name !== "string") return null;
  if (Date.now() - new Date(saved.submittedAt).getTime() > MAX_REMEMBERED_MS) return null;
  return saved;
}

export function saveCheckIn(token: string, value: RememberedCheckIn) {
  write(checkInKey(token), value);
  try {
    // Drop records older than a week so storage does not grow forever.
    for (let index = localStorage.length - 1; index >= 0; index -= 1) {
      const key = localStorage.key(index);
      if (!key?.startsWith("classattendance:checked-in:")) continue;
      const entry = read<RememberedCheckIn>(key);
      if (!entry || Date.now() - new Date(entry.submittedAt).getTime() > MAX_REMEMBERED_MS) localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage errors.
  }
}
