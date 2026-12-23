import {
  handleOptions,
  isUuid,
  jsonResponse,
  requireApprovedLecturer,
  type AuthContext,
} from "../_shared/http.ts";

/**
 * Optional class roster management. Browsers never write course_rosters /
 * roster_students directly; every change goes through here with the
 * service role.
 *
 * Actions (all approved-lecturer + course-owner only — a delegate/HOC can
 * read the roster through RLS but can never call this successfully):
 *   replace - the uploaded list becomes the class list.
 *   merge   - uploaded students are added/updated; nobody is removed.
 *   delete  - the class list is removed; attendance records are untouched.
 *
 * Everything is re-validated server-side: the browser's CSV preview is a
 * convenience, not a trust boundary. Matric normalization mirrors the
 * check-in SQL (migration 0011) exactly:
 *   upper(regexp_replace(trim(matric), '\s+', '', 'g'))
 *
 * Write order is chosen so a failure mid-write can never leave an empty
 * or half-deleted roster, and retrying the same request always converges:
 *   replace: upsert roster meta, upsert the new students in batches, then
 *            delete only the stale students the upload no longer lists.
 *            A failure leaves a superset of the new list, never a subset.
 *   merge:   upsert meta, upsert students. Idempotent.
 *   delete:  delete students, then the meta row. A failure leaves the
 *            meta row behind; deleting again finishes the job.
 * The stored student_count is recounted from the table after every write.
 */

const MAX_ROSTER_STUDENTS = 2000;
const BATCH_SIZE = 500;
const PAGE_SIZE = 1000;

const ROSTER_COLUMNS =
  "id, course_id, source_filename, uploaded_by, uploaded_at, " +
  "student_count, created_at, updated_at";

type RosterStudentRow = {
  course_id: string;
  matric_number: string;
  normalized_matric_number: string;
  full_name: string;
};

function normalizeMatric(value: string): string {
  return value.trim().replace(/\s+/g, "").toUpperCase();
}

async function isCourseOwner(
  auth: AuthContext,
  courseId: string,
): Promise<boolean | Response> {
  const { data, error } = await auth.admin.rpc("is_course_owner", {
    p_course_id: courseId,
    p_user_id: auth.user.id,
  });
  if (error) {
    console.error("is_course_owner check failed", {
      code: error.code,
      message: error.message,
      courseId,
      userId: auth.user.id,
    });
    return jsonResponse({ error: "We couldn't verify that course." }, 500);
  }
  return data === true;
}

function serverError(action: string, error: { code?: string; message?: string }) {
  console.error(`manage-roster ${action} failed`, {
    code: error.code,
    message: error.message,
  });
  return jsonResponse(
    {
      error:
        "The class list could not be saved completely. " +
        "Uploading the same file again is safe and will finish the job.",
    },
    500,
  );
}

/**
 * Validates the uploaded students and de-duplicates by normalized matric
 * (first occurrence wins, matching the browser preview). Returns an error
 * Response for anything the lecturer must fix in their file.
 */
function validateStudents(
  courseId: string,
  value: unknown,
): { students: RosterStudentRow[]; duplicatesRemoved: number } | Response {
  if (!Array.isArray(value) || value.length === 0) {
    return jsonResponse(
      { error: "The class list is empty. Upload a CSV with at least one student." },
      400,
    );
  }
  if (value.length > MAX_ROSTER_STUDENTS) {
    return jsonResponse(
      {
        error:
          `A class list can hold at most ${MAX_ROSTER_STUDENTS.toLocaleString()} ` +
          "students. Split the class or remove extra rows, then try again.",
      },
      400,
    );
  }

  const students: RosterStudentRow[] = [];
  const seen = new Set<string>();
  let duplicatesRemoved = 0;

  for (const entry of value) {
    const row = (entry ?? {}) as Record<string, unknown>;
    const matricNumber =
      typeof row.matricNumber === "string" ? row.matricNumber.trim() : "";
    const fullName =
      typeof row.fullName === "string"
        ? row.fullName.trim().replace(/\s+/g, " ")
        : "";
    if (matricNumber.length < 3 || matricNumber.length > 40) {
      return jsonResponse(
        {
          error:
            `Matric number "${matricNumber || "(blank)"}" is not between 3 and ` +
            "40 characters. Fix the file and upload it again.",
        },
        400,
      );
    }
    if (fullName.length < 2 || fullName.length > 120) {
      return jsonResponse(
        {
          error:
            `The student name for matric ${matricNumber} is not between 2 and ` +
            "120 characters. Fix the file and upload it again.",
        },
        400,
      );
    }
    const normalized = normalizeMatric(matricNumber);
    if (seen.has(normalized)) {
      duplicatesRemoved += 1;
      continue;
    }
    seen.add(normalized);
    students.push({
      course_id: courseId,
      matric_number: matricNumber,
      normalized_matric_number: normalized,
      full_name: fullName,
    });
  }

  return { students, duplicatesRemoved };
}

function validateSourceFilename(value: unknown): string | null | Response {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || value.trim().length > 255) {
    return jsonResponse({ error: "That file name is too long." }, 400);
  }
  return value.trim();
}

/** Every roster student id + normalized matric for a course, paginated. */
async function listExistingStudents(
  auth: AuthContext,
  courseId: string,
): Promise<{ id: string; normalized_matric_number: string }[] | Response> {
  const all: { id: string; normalized_matric_number: string }[] = [];
  for (let page = 0; page < 20; page += 1) {
    const { data, error } = await auth.admin
      .from("roster_students")
      .select("id, normalized_matric_number")
      .eq("course_id", courseId)
      .order("id", { ascending: true })
      .range(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE - 1);
    if (error) return serverError("list", error);
    const rows = (data ?? []) as { id: string; normalized_matric_number: string }[];
    all.push(...rows);
    if (rows.length < PAGE_SIZE) break;
  }
  return all;
}

async function upsertRosterMeta(
  auth: AuthContext,
  courseId: string,
  sourceFilename: string | null,
  studentCount: number,
): Promise<Record<string, unknown> | Response> {
  const { data, error } = await auth.admin
    .from("course_rosters")
    .upsert(
      {
        course_id: courseId,
        source_filename: sourceFilename,
        uploaded_by: auth.user.id,
        uploaded_at: new Date().toISOString(),
        student_count: studentCount,
      },
      { onConflict: "course_id" },
    )
    .select(ROSTER_COLUMNS)
    .single();
  if (error) return serverError("meta", error);
  return data as unknown as Record<string, unknown>;
}

/** Recounts students and stores the true count on the roster meta row. */
async function recountRoster(
  auth: AuthContext,
  courseId: string,
): Promise<Record<string, unknown> | Response> {
  const { count, error } = await auth.admin
    .from("roster_students")
    .select("id", { count: "exact", head: true })
    .eq("course_id", courseId);
  if (error) return serverError("recount", error);

  const { data, error: updateError } = await auth.admin
    .from("course_rosters")
    .update({ student_count: count ?? 0 })
    .eq("course_id", courseId)
    .select(ROSTER_COLUMNS)
    .single();
  if (updateError) return serverError("recount", updateError);
  return data as unknown as Record<string, unknown>;
}

async function saveRoster(
  auth: AuthContext,
  courseId: string,
  mode: "replace" | "merge",
  body: Record<string, unknown>,
) {
  const validated = validateStudents(courseId, body.students);
  if (validated instanceof Response) return validated;
  const { students, duplicatesRemoved } = validated;

  const sourceFilename = validateSourceFilename(body.sourceFilename);
  if (sourceFilename instanceof Response) return sourceFilename;

  const existing = await listExistingStudents(auth, courseId);
  if (existing instanceof Response) return existing;

  if (mode === "merge") {
    const union = new Set(existing.map((row) => row.normalized_matric_number));
    for (const student of students) union.add(student.normalized_matric_number);
    if (union.size > MAX_ROSTER_STUDENTS) {
      return jsonResponse(
        {
          error:
            `Merging would take this class list to ${union.size.toLocaleString()} ` +
            `students, over the ${MAX_ROSTER_STUDENTS.toLocaleString()} limit. ` +
            "Replace the list instead, or remove students first.",
        },
        400,
      );
    }
  }

  const meta = await upsertRosterMeta(auth, courseId, sourceFilename, students.length);
  if (meta instanceof Response) return meta;

  for (let start = 0; start < students.length; start += BATCH_SIZE) {
    const { error } = await auth.admin
      .from("roster_students")
      .upsert(students.slice(start, start + BATCH_SIZE), {
        onConflict: "course_id,normalized_matric_number",
      });
    if (error) return serverError(mode, error);
  }

  let removed = 0;
  if (mode === "replace") {
    const incoming = new Set(students.map((student) => student.normalized_matric_number));
    const staleIds = existing
      .filter((row) => !incoming.has(row.normalized_matric_number))
      .map((row) => row.id);
    for (let start = 0; start < staleIds.length; start += BATCH_SIZE) {
      const batch = staleIds.slice(start, start + BATCH_SIZE);
      const { error } = await auth.admin
        .from("roster_students")
        .delete()
        .in("id", batch);
      if (error) return serverError(mode, error);
      removed += batch.length;
    }
  }

  const roster = await recountRoster(auth, courseId);
  if (roster instanceof Response) return roster;

  return jsonResponse({
    roster,
    saved: students.length,
    duplicatesRemoved,
    removed,
  });
}

async function deleteRoster(auth: AuthContext, courseId: string) {
  const { error: studentsError, count } = await auth.admin
    .from("roster_students")
    .delete({ count: "exact" })
    .eq("course_id", courseId);
  if (studentsError) return serverError("delete", studentsError);

  const { error: rosterError } = await auth.admin
    .from("course_rosters")
    .delete()
    .eq("course_id", courseId);
  if (rosterError) return serverError("delete", rosterError);

  return jsonResponse({ deleted: true, removedStudents: count ?? 0 });
}

Deno.serve(async (request: Request) => {
  const options = handleOptions(request);
  if (options) return options;

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: "Send a JSON request body." }, 400);
  }

  // Approved lecturers only. A delegate-only (HOC) account has no approved
  // lecturer profile and is rejected here; a lecturer who is a delegate on
  // someone else's course is rejected by the ownership check below.
  const auth = await requireApprovedLecturer(request);
  if (auth instanceof Response) return auth;

  if (!isUuid(body.courseId)) {
    return jsonResponse({ error: "Choose a valid course." }, 400);
  }
  const courseId = body.courseId;

  const owner = await isCourseOwner(auth, courseId);
  if (owner instanceof Response) return owner;
  if (!owner) {
    return jsonResponse(
      { error: "Only the lecturer who owns a course can manage its class list." },
      403,
    );
  }

  switch (body.action) {
    case "replace":
      return saveRoster(auth, courseId, "replace", body);
    case "merge":
      return saveRoster(auth, courseId, "merge", body);
    case "delete":
      return deleteRoster(auth, courseId);
    default:
      return jsonResponse({ error: "Unknown class list action." }, 400);
  }
});
