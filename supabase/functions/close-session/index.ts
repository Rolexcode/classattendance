import {
  handleOptions,
  isUuid,
  jsonResponse,
  requireApprovedLecturer,
} from "../_shared/http.ts";

Deno.serve(async (request) => {
  const preflight = handleOptions(request);
  if (preflight) return preflight;

  try {
    const auth = await requireApprovedLecturer(request);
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

    const { data: course, error: courseError } = await auth.lecturer
      .from("courses")
      .select("lecturer_id")
      .eq("id", session.course_id)
      .maybeSingle();

    if (courseError) return jsonResponse({ error: "We couldn't verify session ownership." }, 500);
    if (!course || course.lecturer_id !== auth.user.id) {
      return jsonResponse({ error: "You cannot close another lecturer's session." }, 403);
    }
    if (session.status === "closed" || session.status === "expired") {
      return jsonResponse({ session });
    }

    const { data: updated, error: updateError } = await auth.admin
      .from("attendance_sessions")
      .update({ status: "closed", closed_at: new Date().toISOString() })
      .eq("id", session.id)
      .in("status", ["scheduled", "active"])
      .select("id, status, closed_at")
      .maybeSingle();

    if (updateError) return jsonResponse({ error: "The session could not be closed." }, 500);
    if (!updated) return jsonResponse({ error: "The session has already changed. Refresh and try again." }, 409);

    return jsonResponse({ session: updated });
  } catch (error) {
    console.error("close-session failed", error);
    return jsonResponse({ error: "An unexpected server error occurred." }, 500);
  }
});
