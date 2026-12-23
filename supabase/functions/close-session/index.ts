import {
  courseManagerError,
  handleOptions,
  isUuid,
  jsonResponse,
  requireCourseManager,
} from "../_shared/http.ts";

Deno.serve(async (request) => {
  const preflight = handleOptions(request);
  if (preflight) return preflight;

  try {
    const auth = await requireCourseManager(request);
    if (auth instanceof Response) return auth;

    const body = await request.json().catch(() => null);
    if (!body || !isUuid(body.sessionId)) {
      return jsonResponse({ error: "A valid attendance session is required." }, 400);
    }

    const { data: session, error: sessionError } = await auth.admin
      .from("attendance_sessions")
      .select("id, course_id, status")
      .eq("id", body.sessionId)
      .maybeSingle();

    if (sessionError) return jsonResponse({ error: "We couldn't load this session." }, 500);
    if (!session) return jsonResponse({ error: "Attendance session not found." }, 404);

    // Approved owner or active delegate for this session's course.
    const accessError = await courseManagerError(auth.admin, session.course_id, auth.user.id);
    if (accessError) return accessError;

    if (session.status === "closed" || session.status === "expired") {
      return jsonResponse({ session });
    }

    const { data: updated, error: updateError } = await auth.admin
      .from("attendance_sessions")
      .update({ status: "closed", closed_at: new Date().toISOString(), closed_by: auth.user.id })
      .eq("id", session.id)
      .in("status", ["scheduled", "active"])
      .select("id, status, closed_at, closed_by")
      .maybeSingle();

    if (updateError) return jsonResponse({ error: "The session could not be closed." }, 500);
    if (!updated) return jsonResponse({ error: "The session has already changed. Refresh and try again." }, 409);

    return jsonResponse({ session: updated });
  } catch (error) {
    console.error("close-session failed", error);
    return jsonResponse({ error: "An unexpected server error occurred." }, 500);
  }
});
