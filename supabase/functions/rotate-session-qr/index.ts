import {
  createQrToken,
  handleOptions,
  isUuid,
  jsonResponse,
  requireApprovedLecturer,
  sha256,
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
      .select("id, course_id, status, scheduled_end, qr_token_hash")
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
      return jsonResponse({ error: "You cannot regenerate another lecturer's QR code." }, 403);
    }
    if (!["scheduled", "active"].includes(session.status) ||
        new Date(session.scheduled_end).getTime() <= Date.now()) {
      return jsonResponse({ error: "This session is no longer accepting QR code changes." }, 409);
    }

    const token = createQrToken();
    const tokenHash = await sha256(token);
    const { data, error: updateError } = await auth.admin
      .from("attendance_sessions")
      .update({ qr_token_hash: tokenHash })
      .eq("id", session.id)
      .eq("status", session.status)
      .eq("qr_token_hash", session.qr_token_hash)
      .select("id")
      .maybeSingle();

    if (updateError) return jsonResponse({ error: "The QR code could not be regenerated." }, 500);
    if (!data) return jsonResponse({ error: "The QR code changed in another request. Reopen the session and try again." }, 409);

    // Regeneration invalidates every previously printed/shared QR for this session.
    return jsonResponse({ token, previousQrInvalidated: true });
  } catch (error) {
    console.error("rotate-session-qr failed", error);
    return jsonResponse({ error: "An unexpected server error occurred." }, 500);
  }
});
