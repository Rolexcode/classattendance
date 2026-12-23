/**
 * Matric number normalization, shared by the class roster and attendance
 * matching.
 *
 * This mirrors the check-in SQL exactly (migrations 0009/0010/0011):
 *
 *   v_matric := upper(regexp_replace(trim(p_matric_number), '\s+', '', 'g'));
 *
 * Trim, remove ALL whitespace anywhere in the value, then uppercase.
 * Attendance records store the result in normalized_matric_number, so a
 * roster matric normalized the same way matches a check-in even when the
 * student typed it with spaces or in lower case ("csc 2021 / 001" typed at
 * check-in and "CSC2021/001" on the roster are the same student).
 *
 * Slashes, hyphens and other punctuation are kept: they are part of how
 * Nigerian matric numbers are written and the SQL keeps them too.
 */
export function normalizeMatric(value: string): string {
  return value.trim().replace(/\s+/g, "").toUpperCase();
}

/**
 * Length limits mirrored from the check-in path: the SQL rejects a matric
 * whose trimmed length is outside 3-40 and a name outside 2-120
 * (migration 0011, and the attendance_records checks in migration 0001).
 * Roster rows use the same limits so every roster student could, in
 * principle, check in with the matric on the list.
 */
export const MATRIC_MIN_LENGTH = 3;
export const MATRIC_MAX_LENGTH = 40;
export const STUDENT_NAME_MIN_LENGTH = 2;
export const STUDENT_NAME_MAX_LENGTH = 120;

export function isValidMatric(value: string): boolean {
  const trimmed = value.trim();
  return (
    trimmed.length >= MATRIC_MIN_LENGTH &&
    trimmed.length <= MATRIC_MAX_LENGTH &&
    normalizeMatric(trimmed).length > 0
  );
}

export function isValidStudentName(value: string): boolean {
  const trimmed = value.trim();
  return (
    trimmed.length >= STUDENT_NAME_MIN_LENGTH &&
    trimmed.length <= STUDENT_NAME_MAX_LENGTH
  );
}
