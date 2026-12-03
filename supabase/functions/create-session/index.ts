import {
  createQrToken,
  handleOptions,
  isFiniteNumber,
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
    if (!body || !isUuid(body.courseId)) {
      return jsonResponse({ error: "Choose a valid course." }, 400);
    }

    const start = new Date(body.scheduledStart);
    const durationMinutes = body.durationMinutes ?? 120;
    const radius = body.allowedRadiusM ?? 50;

    if (!Number.isFinite(start.getTime())) {
      return jsonResponse({ error: "Choose a valid session date and time." }, 400);
    }
    if (!isFiniteNumber(durationMinutes) || !Number.isInteger(durationMinutes) ||
        durationMinutes < 15 || durationMinutes > 360) {
      return jsonResponse({ error: "Session duration must be between 15 minutes and 6 hours." }, 400);
    }
    if (!isFiniteNumber(radius) || !Number.isInteger(radius) || radius < 10 || radius > 500) {
      return jsonResponse({ error: "The permitted radius must be between 10 and 500 metres." }, 400);
    }

    const now = Date.now();
    if (start.getTime() < now - 15 * 60_000 || start.getTime() > now + 365 * 24 * 60 * 60_000) {
      return jsonResponse({ error: "The session start must be within the next year and not more than 15 minutes in the past." }, 400);
    }

    // Course ownership is checked with the lecturer's JWT. This uses the same
    // RLS policy as the dashboard's course query and avoids coupling this read
    // to service-role table grants.
    const { data: course, error: courseError } = await auth.lecturer
      .from("courses")
      .select("id, lecturer_id")
      .eq("id", body.courseId)
      .maybeSingle();

    if (courseError) {
      // Keep the client response safe, but write the database diagnostic to the
      // function logs. This is the only reliable way to distinguish a stale
      // deployed schema from a missing Edge Function permission/configuration.
      console.error("create-session course lookup failed", {
        code: courseError.code,
        message: courseError.message,
        hint: courseError.hint,
        details: courseError.details,
        courseId: body.courseId,
        lecturerId: auth.user.id,
      });
      return jsonResponse({ error: "We couldn't verify that course.", code: courseError.code, details: courseError.details, hint: courseError.hint }, 500);
    }
    if (!course || course.lecturer_id !== auth.user.id) {
      return jsonResponse({ error: "That course does not belong to your lecturer account." }, 403);
    }

    const token = createQrToken();
    const tokenHash = await sha256(token);
    const scheduledEnd = new Date(start.getTime() + durationMinutes * 60_000);

    const { data: session, error: insertError } = await auth.admin
      .from("attendance_sessions")
      .insert({
        course_id: course.id,
        created_by: auth.user.id,
        status: "scheduled",
        qr_token_hash: tokenHash,
        scheduled_start: start.toISOString(),
        scheduled_end: scheduledEnd.toISOString(),
        allowed_radius_m: radius,
      })
      .select("id, course_id, status, scheduled_start, scheduled_end, allowed_radius_m, created_at")
      .single();

    if (insertError || !session) {
      console.error("create-session insert failed", insertError);
      return jsonResponse({ error: "The attendance session could not be created.", code: insertError?.code, details: insertError?.details, hint: insertError?.hint }, 500);
    }

    // The raw token is returned once. Only its SHA-256 hash is stored in Postgres.
    return jsonResponse({ session, token }, 201);
  } catch (error) {
    console.error("create-session failed", error);
    return jsonResponse({ error: "An unexpected server error occurred." }, 500);
  }
});
