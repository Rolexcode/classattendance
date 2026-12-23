import {
  courseManagerError,
  handleOptions,
  isFiniteNumber,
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

    // Approved owner or active delegate for this session's course.
    const accessError = await courseManagerError(auth.admin, session.course_id, auth.user.id);
    if (accessError) return accessError;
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
    // activated_by records who anchored the session location. A recapture
    // overwrites it: it is the person whose position students are measured
    // from, which is what the lecturer needs to audit.
    const { data: updated, error: updateError } = await auth.admin
      .from("attendance_sessions")
      .update(recapture
        ? { ...location, activated_by: auth.user.id }
        : { ...location, status: "active", activated_at: capturedAt, activated_by: auth.user.id })
      .eq("id", session.id)
      .eq("status", recapture ? "active" : "scheduled")
      .select("id, status, activated_at, activated_by, lecturer_accuracy_m, allowed_radius_m, scheduled_start, scheduled_end")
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
