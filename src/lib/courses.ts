import { supabase } from "./supabase";

export type CourseRow = {
  id: string;
  lecturer_id: string;
  title: string;
  course_code: string;
  level: string | null;
  institution_label: string | null;
  expected_students: number | null;
  created_at: string;
  updated_at: string;
};

export type CourseInput = {
  title: string;
  course_code: string;
  level?: string | null;
  institution_label?: string | null;
  expected_students?: number | null;
};

const COURSE_COLUMNS =
  "id, lecturer_id, title, course_code, level, institution_label, expected_students, created_at, updated_at";

async function requireLecturerId(): Promise<string> {
  const { data, error } = await supabase.auth.getUser();

  if (error) throw error;
  if (!data.user) {
    throw new Error("You must be signed in to manage courses.");
  }

  return data.user.id;
}

function normalizeCourseInput(input: CourseInput) {
  const title = input.title.trim();
  const course_code = input.course_code.trim().toUpperCase();
  const expected_students = input.expected_students ?? null;

  if (title.length < 2 || title.length > 120) {
    throw new Error("Course title must be between 2 and 120 characters.");
  }

  if (course_code.length < 2 || course_code.length > 32) {
    throw new Error("Course code must be between 2 and 32 characters.");
  }

  if (
    expected_students !== null &&
    (!Number.isInteger(expected_students) || expected_students < 1)
  ) {
    throw new Error("Expected student count must be a positive whole number.");
  }

  return {
    title,
    course_code,
    level: input.level?.trim() || null,
    institution_label: input.institution_label?.trim() || null,
    expected_students,
  };
}

/**
 * Lists courses belonging to the currently authenticated lecturer.
 * Row-level security remains the authority for data access.
 */
export async function listLecturerCourses(): Promise<CourseRow[]> {
  const lecturerId = await requireLecturerId();

  const { data, error } = await supabase
    .from("courses")
    .select(COURSE_COLUMNS)
    .eq("lecturer_id", lecturerId)
    .order("created_at", { ascending: false });

  if (error) throw error;
  return (data ?? []) as CourseRow[];
}

/**
 * Lists every course the signed-in user can manage: courses they own plus
 * courses delegated to them as head of class. Row-level security is the
 * scope (can_manage_course), so there is no lecturer filter here. A row is
 * delegated when lecturer_id is not the signed-in user.
 */
export async function listAccessibleCourses(): Promise<CourseRow[]> {
  await requireLecturerId();

  const { data, error } = await supabase
    .from("courses")
    .select(COURSE_COLUMNS)
    .order("created_at", { ascending: false });

  if (error) throw error;
  return (data ?? []) as CourseRow[];
}

/**
 * Creates a course for the signed-in lecturer.
 * The database approval policy rejects pending or suspended lecturers.
 */
export async function createLecturerCourse(
  input: CourseInput,
): Promise<CourseRow> {
  const lecturerId = await requireLecturerId();
  const course = normalizeCourseInput(input);

  const { data, error } = await supabase
    .from("courses")
    .insert({
      lecturer_id: lecturerId,
      ...course,
    })
    .select(COURSE_COLUMNS)
    .single();

  if (error) throw error;
  return data as CourseRow;
}

/**
 * Updates a course owned by the signed-in lecturer.
 * Database row-level security enforces ownership and approval.
 */
export async function updateLecturerCourse(
  courseId: string,
  input: CourseInput,
): Promise<CourseRow> {
  const lecturerId = await requireLecturerId();
  const course = normalizeCourseInput(input);

  const { data, error } = await supabase
    .from("courses")
    .update(course)
    .eq("id", courseId)
    .eq("lecturer_id", lecturerId)
    .select(COURSE_COLUMNS)
    .single();

  if (error) throw error;
  return data as CourseRow;
}

/**
 * Deletes a course owned by the signed-in lecturer.
 * Related sessions and attendance rows follow the database cascade rules.
 */
export async function deleteLecturerCourse(courseId: string): Promise<void> {
  const lecturerId = await requireLecturerId();

  const { error } = await supabase
    .from("courses")
    .delete()
    .eq("id", courseId)
    .eq("lecturer_id", lecturerId);

  if (error) throw error;
}
