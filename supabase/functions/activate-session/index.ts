import {
  handleOptions,
  isFiniteNumber,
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

    const { latitude, longitude, accuracyM } = body;
    if (!isFiniteNumber(latitude) || latitude < -90 || latitude > 90 ||
        !isFiniteNumber(longitude) || longitude < -180 || longitude > 180 ||
        !isFiniteNumber(accuracyM) || accuracyM <= 0 || accuracyM > 100) {
      return jsonResponse({
        error: "We need a more accurate location to activate this session. Enable precise location and try again.",
        code: "LECTURER_LOCATION_INACCURATE",
      }, 400);
    }

    const { data: session, error: sessionError } = await auth.admin
      .from("attendance_sessions")
      .select("id, course_id, status, scheduled_end, allowed_radius_m")
      .eq("id", body.sessionId)
      .maybeSingle();

    if (sessionError) return jsonResponse({ error: "We couldn't load this session." }, 500);
    if (!session) return jsonResponse({ error: "Attendance session not found." }, 404);

    // Read course ownership with the lecturer JWT so the existing courses RLS
    // policy applies. The service-role client is reserved for session updates.
    const { data: course, error: courseError } = await auth.lecturer
      .from("courses")
      .select("lecturer_id")
      .eq("id", session.course_id)
      .maybeSingle();

    if (courseError) {
      console.error("activate-session course lookup failed", {
        code: courseError.code,
        message: courseError.message,
        details: courseError.details,
        hint: courseError.hint,
        courseId: session.course_id,
        lecturerId: auth.user.id,
      });
      return jsonResponse({ error: "We couldn't verify session ownership.", code: courseError.code }, 500);
    }
    if (!course || course.lecturer_id !== auth.user.id) {
      return jsonResponse({ error: "You cannot activate another lecturer's session." }, 403);
    }
    // A live session can have its centre point captured again, for example when
    // the first reading was rough. Everything else about the session stays.
    const recapture = body.recapture === true;
    if (recapture ? session.status !== "active" : session.status !== "scheduled") {
      return jsonResponse({
        error: recapture
          ? "Only a live session can have its location captured again."
          : "Only a scheduled session can be activated.",
      }, 409);
    }
    const maxAccuracy = Math.min(100, Math.max(30, session.allowed_radius_m));
    if (accuracyM > maxAccuracy) {
      return jsonResponse({
        error: `Your location accuracy (±${Math.round(accuracyM)}m) is not precise enough for this ${session.allowed_radius_m}m attendance area. Keep location enabled and retry. Indoor GPS may take longer to settle.`,
        code: "LECTURER_LOCATION_INACCURATE",
      }, 400);
    }
    if (new Date(session.scheduled_end).getTime() <= Date.now()) {
      return jsonResponse({ error: "This session's scheduled time has passed. Create a new session." }, 409);
    }

    const capturedAt = new Date().toISOString();
    const location = {
      lecturer_latitude: latitude,
      lecturer_longitude: longitude,
      lecturer_accuracy_m: accuracyM,
      location_captured_at: capturedAt,
    };
    const { data: updated, error: updateError } = await auth.admin
      .from("attendance_sessions")
      .update(recapture ? location : { ...location, status: "active", activated_at: capturedAt })
      .eq("id", session.id)
      .eq("status", recapture ? "active" : "scheduled")
      .select("id, status, activated_at, lecturer_accuracy_m, allowed_radius_m, scheduled_start, scheduled_end")
      .maybeSingle();

    if (updateError) {
      console.error("activate-session update failed", updateError);
      return jsonResponse({ error: "The session could not be activated." }, 500);
    }
    if (!updated) return jsonResponse({ error: "This session has already changed. Refresh and try again." }, 409);

    return jsonResponse({ session: updated });
  } catch (error) {
    console.error("activate-session failed", error);
    return jsonResponse({ error: "An unexpected server error occurred." }, 500);
  }
});
