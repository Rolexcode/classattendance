import {
  clientIp,
  createAdminClient,
  distanceInMetres,
  handleOptions,
  isFiniteNumber,
  jsonResponse,
  lookupCourse,
  roundToFive,
  sha256,
} from "../_shared/http.ts";

// Records why a check-in was turned away (status and reason code only, no
// personal data) so problems students hit can be diagnosed from the logs.
function respond(body: unknown, status = 200): Response {
  if (status >= 400) {
    console.warn("check-in rejected", { status, code: (body as { code?: unknown } | null)?.code ?? null });
  }
  return jsonResponse(body, status);
}

Deno.serve(async (request) => {
  const preflight = handleOptions(request);
  if (preflight) return preflight;

  try {
    const body = await request.json().catch(() => null);
    if (!body || typeof body.token !== "string" || !/^[a-f0-9]{64}$/i.test(body.token)) {
      return respond({ error: "This QR code is invalid. Scan the current session QR code again.", code: "INVALID_QR" }, 400);
    }

    const studentName = typeof body.name === "string" ? body.name.trim().replace(/\s+/g, " ") : "";
    const matricNumber = typeof body.matric === "string" ? body.matric.trim().toUpperCase().replace(/\s+/g, "") : "";
    const deviceKey = typeof body.deviceKey === "string" ? body.deviceKey : "";

    if (studentName.length < 2 || studentName.length > 120) {
      return respond({ error: "Enter your full name (2–120 characters).", code: "INVALID_NAME" }, 400);
    }
    if (matricNumber.length < 3 || matricNumber.length > 40) {
      return respond({ error: "Enter a valid matric number.", code: "INVALID_MATRIC" }, 400);
    }
    if (deviceKey.length < 16 || deviceKey.length > 128) {
      return respond({ error: "This browser could not establish a check-in identifier. Refresh and try again.", code: "INVALID_DEVICE" }, 400);
    }

    const { latitude, longitude, accuracyM } = body;
    if (!isFiniteNumber(latitude) || latitude < -90 || latitude > 90 ||
        !isFiniteNumber(longitude) || longitude < -180 || longitude > 180 ||
        !isFiniteNumber(accuracyM) || accuracyM <= 0 || accuracyM > 100) {
      return respond({
        error: "Your location accuracy is too low. Turn on precise location and try again.",
        code: "LOCATION_ACCURACY_TOO_LOW",
      }, 400);
    }

    const admin = createAdminClient();
    const tokenHash = await sha256(body.token);
    const { data: session, error: sessionError } = await admin
      .from("attendance_sessions")
      .select("id, status, scheduled_start, scheduled_end, lecturer_latitude, lecturer_longitude, allowed_radius_m, course_id")
      .eq("qr_token_hash", tokenHash)
      .maybeSingle();

    if (sessionError) {
      console.error("student-check-in session lookup failed", { code: sessionError.code, message: sessionError.message });
      return respond({ error: "We couldn't verify this attendance session. Please try again." }, 500);
    }
    if (!session) return respond({ error: "This QR code is invalid or has been replaced.", code: "INVALID_QR" }, 404);
    if (session.status !== "active") {
      return session.status === "scheduled"
        ? respond({ error: "Attendance has not started yet. Your lecturer needs to activate it at the venue.", code: "SESSION_NOT_ACTIVE" }, 409)
        : respond({ error: "This attendance session has ended.", code: "SESSION_EXPIRED" }, 409);
    }

    const now = Date.now();
    const startsAt = new Date(session.scheduled_start).getTime();
    const endsAt = new Date(session.scheduled_end).getTime();

    if (now < startsAt - 10 * 60_000) {
      return respond({ error: "Check-in is not open yet. Please wait for the scheduled lecture time.", code: "SESSION_NOT_OPEN" }, 409);
    }
    if (now > endsAt) {
      await admin.from("attendance_sessions")
        .update({ status: "closed", closed_at: session.scheduled_end })
        .eq("id", session.id)
        .eq("status", "active");
      return respond({ error: "The attendance window has ended.", code: "SESSION_EXPIRED" }, 409);
    }
    if (session.lecturer_latitude === null || session.lecturer_longitude === null) {
      return respond({ error: "The lecturer's activation location is missing. Contact your lecturer.", code: "SESSION_LOCATION_MISSING" }, 409);
    }

    // Rate limit first, so repeated location guesses are counted and cannot be
    // used to work out where the lecturer is.
    const ipHash = await sha256(`${session.id}:ip:${clientIp(request)}`);
    const deviceHash = await sha256(`${session.id}:device:${deviceKey}`);

    const { data: withinLimit, error: limitError } = await admin.rpc("consume_checkin_attempt", {
      p_session_id: session.id,
      p_ip_hash: ipHash,
      p_device_hash: deviceHash,
    });

    if (limitError) {
      console.error("check-in rate limiter failed", limitError);
      return respond({ error: "Check-in is temporarily unavailable. Please retry shortly." }, 503);
    }
    if (withinLimit !== true) {
      return respond({ error: "Too many check-in attempts from this device or network. Wait a few minutes and try again.", code: "RATE_LIMITED" }, 429);
    }

    const maxAccuracy = Math.min(100, Math.max(30, session.allowed_radius_m));
    if (accuracyM > maxAccuracy) {
      return respond({
        error: `Your location accuracy (±${Math.round(accuracyM)}m) is not precise enough for this ${session.allowed_radius_m}m attendance area. Keep location enabled and retry. Indoor GPS may take longer to settle.`,
        code: "LOCATION_ACCURACY_TOO_LOW",
      }, 400);
    }

    const distanceM = distanceInMetres(
      session.lecturer_latitude,
      session.lecturer_longitude,
      latitude,
      longitude,
    );

    if (distanceM > session.allowed_radius_m) {
      return respond({
        error: "You appear to be outside the attendance area for this session. Move closer to the lecture venue and try again.",
        code: "OUTSIDE_ATTENDANCE_RADIUS",
      }, 403);
    }

    const { data: result, error: insertError } = await admin.rpc("record_student_check_in", {
      p_session_id: session.id,
      p_student_name: studentName,
      p_matric_number: matricNumber,
      p_device_hash: deviceHash,
      p_latitude: latitude,
      p_longitude: longitude,
      p_accuracy_m: accuracyM,
      p_distance_m: Math.round(distanceM * 10) / 10,
    });

    if (insertError || !result || typeof result !== "object") {
      console.error("atomic attendance insert failed", insertError);
      return respond({ error: "Your attendance could not be saved. Please try again." }, 500);
    }

    if (result.ok !== true) {
      const conflict = ["SESSION_NOT_ACTIVE", "SESSION_NOT_OPEN", "SESSION_EXPIRED", "MATRIC_ALREADY_CHECKED_IN",
        "DEVICE_ALREADY_CHECKED_IN", "DUPLICATE_CHECK_IN"].includes(result.code);
      return respond({ error: result.error, code: result.code }, conflict ? 409 : 500);
    }

    const record = result.attendance;
    const alreadyCheckedIn = result.duplicate === true;

    // The verification outcome is deliberately not returned: telling a student
    // their check-in was flagged would only help someone tune a fake location.
    return respond({
      success: true,
      alreadyCheckedIn,
      course: await lookupCourse(admin, session.course_id),
      attendance: {
        id: record.id,
        submittedAt: record.submitted_at,
        distanceMetres: typeof record.distance_from_lecturer_m === "number"
          ? roundToFive(record.distance_from_lecturer_m)
          : null,
      },
    }, alreadyCheckedIn ? 200 : 201);
  } catch (error) {
    console.error("student-check-in failed", error);
    return respond({ error: "An unexpected server error occurred." }, 500);
  }
});
