import {
  createAdminClient,
  handleOptions,
  isFiniteNumber,
  jsonResponse,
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

function distanceInMetres(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const earthRadius = 6_371_000;
  const toRadians = (degrees: number) => degrees * Math.PI / 180;
  const dLat = toRadians(lat2 - lat1);
  const dLon = toRadians(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) *
    Math.sin(dLon / 2) ** 2;
  return 2 * earthRadius * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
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
      return respond({ error: "Enter your full name (2–120 characters)." }, 400);
    }
    if (matricNumber.length < 3 || matricNumber.length > 40) {
      return respond({ error: "Enter a valid matric number." }, 400);
    }
    if (deviceKey.length < 16 || deviceKey.length > 128) {
      return respond({ error: "This browser could not establish a check-in identifier. Refresh and try again." }, 400);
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
      .select("id, status, scheduled_start, scheduled_end, lecturer_latitude, lecturer_longitude, lecturer_accuracy_m, allowed_radius_m")
      .eq("qr_token_hash", tokenHash)
      .maybeSingle();

    if (sessionError) return respond({ error: "We couldn't verify this attendance session." }, 500);
    if (!session) return respond({ error: "This QR code is invalid or has been replaced.", code: "INVALID_QR" }, 404);
    if (session.status !== "active") {
      return respond({ error: "This attendance session is not active yet or has already closed.", code: "SESSION_NOT_ACTIVE" }, 409);
    }

    const now = Date.now();
    const startsAt = new Date(session.scheduled_start).getTime();
    const endsAt = new Date(session.scheduled_end).getTime();

    if (now < startsAt - 10 * 60_000) {
      return respond({ error: "Check-in is not open yet. Please wait for the scheduled lecture time.", code: "SESSION_NOT_OPEN" }, 409);
    }
    if (now > endsAt) {
      await admin.from("attendance_sessions")
        .update({ status: "expired", closed_at: new Date().toISOString() })
        .eq("id", session.id)
        .eq("status", "active");
      return respond({ error: "The attendance window has ended.", code: "SESSION_EXPIRED" }, 409);
    }
    if (session.lecturer_latitude === null || session.lecturer_longitude === null) {
      return respond({ error: "The lecturer's activation location is missing. Contact your lecturer.", code: "SESSION_LOCATION_MISSING" }, 409);
    }

    // Rate limit first, so repeated location guesses are counted and cannot be
    // used to work out where the lecturer is.
    const forwardedFor = request.headers.get("x-forwarded-for") ?? "";
    const ip = forwardedFor.split(",")[0].trim() ||
      request.headers.get("cf-connecting-ip") ||
      request.headers.get("x-real-ip") ||
      "unknown";
    const ipHash = await sha256(`${session.id}:ip:${ip}`);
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
      const status = result.code === "SESSION_NOT_ACTIVE" ||
        result.code === "SESSION_NOT_OPEN" ||
        result.code === "SESSION_EXPIRED" ||
        result.code === "MATRIC_ALREADY_CHECKED_IN" ||
        result.code === "DEVICE_ALREADY_CHECKED_IN" ||
        result.code === "DUPLICATE_CHECK_IN" ? 409 : 500;
      return respond({ error: result.error, code: result.code }, status);
    }

    const record = result.attendance;
    // The same browser re-sending the same matric number is not a new check-in.
    // Report the original one so the student sees "already checked in" instead
    // of a fresh success message.
    const alreadyCheckedIn = result.duplicate === true;

    return respond({
      success: true,
      alreadyCheckedIn,
      attendance: {
        id: record.id,
        submittedAt: record.submitted_at,
        verificationStatus: record.verification_status,
        distanceMetres: record.distance_from_lecturer_m,
      },
    }, alreadyCheckedIn ? 200 : 201);
  } catch (error) {
    console.error("student-check-in failed", error);
    return respond({ error: "An unexpected server error occurred." }, 500);
  }
});
