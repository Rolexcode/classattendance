import {
  createAdminClient,
  handleOptions,
  isFiniteNumber,
  jsonResponse,
  sha256,
} from "../_shared/http.ts";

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
      return jsonResponse({ error: "This QR code is invalid. Scan the current session QR code again.", code: "INVALID_QR" }, 400);
    }

    const studentName = typeof body.name === "string" ? body.name.trim().replace(/\s+/g, " ") : "";
    const matricNumber = typeof body.matric === "string" ? body.matric.trim().toUpperCase().replace(/\s+/g, "") : "";
    const deviceKey = typeof body.deviceKey === "string" ? body.deviceKey : "";

    if (studentName.length < 2 || studentName.length > 120) {
      return jsonResponse({ error: "Enter your full name (2–120 characters)." }, 400);
    }
    if (matricNumber.length < 3 || matricNumber.length > 40) {
      return jsonResponse({ error: "Enter a valid matric number." }, 400);
    }
    if (deviceKey.length < 16 || deviceKey.length > 128) {
      return jsonResponse({ error: "This browser could not establish a check-in identifier. Refresh and try again." }, 400);
    }

    const { latitude, longitude, accuracyM } = body;
    if (!isFiniteNumber(latitude) || latitude < -90 || latitude > 90 ||
        !isFiniteNumber(longitude) || longitude < -180 || longitude > 180 ||
        !isFiniteNumber(accuracyM) || accuracyM <= 0 || accuracyM > 100) {
      return jsonResponse({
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

    if (sessionError) return jsonResponse({ error: "We couldn't verify this attendance session." }, 500);
    if (!session) return jsonResponse({ error: "This QR code is invalid or has been replaced.", code: "INVALID_QR" }, 404);
    if (session.status !== "active") {
      return jsonResponse({ error: "This attendance session is not active yet or has already closed.", code: "SESSION_NOT_ACTIVE" }, 409);
    }

    const now = Date.now();
    const startsAt = new Date(session.scheduled_start).getTime();
    const endsAt = new Date(session.scheduled_end).getTime();

    if (now < startsAt - 10 * 60_000) {
      return jsonResponse({ error: "Check-in is not open yet. Please wait for the scheduled lecture time.", code: "SESSION_NOT_OPEN" }, 409);
    }
    if (now > endsAt) {
      await admin.from("attendance_sessions")
        .update({ status: "expired", closed_at: new Date().toISOString() })
        .eq("id", session.id)
        .eq("status", "active");
      return jsonResponse({ error: "The attendance window has ended.", code: "SESSION_EXPIRED" }, 409);
    }
    if (session.lecturer_latitude === null || session.lecturer_longitude === null) {
      return jsonResponse({ error: "The lecturer's activation location is missing. Contact your lecturer.", code: "SESSION_LOCATION_MISSING" }, 409);
    }

    const maxAccuracy = Math.min(100, Math.max(30, session.allowed_radius_m));
    if (accuracyM > maxAccuracy) {
      return jsonResponse({
        error: `Your location accuracy (±${Math.round(accuracyM)}m) is not precise enough for this ${session.allowed_radius_m}m attendance area. Move to an open area and retry.`,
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
      return jsonResponse({
        error: `You're approximately ${Math.round(distanceM)}m from the lecturer's activation point. The permitted distance is ${session.allowed_radius_m}m.`,
        code: "OUTSIDE_ATTENDANCE_RADIUS",
      }, 403);
    }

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
      return jsonResponse({ error: "Check-in is temporarily unavailable. Please retry shortly." }, 503);
    }
    if (withinLimit !== true) {
      return jsonResponse({ error: "Too many check-in attempts from this device or network. Wait a few minutes and try again.", code: "RATE_LIMITED" }, 429);
    }

    const { data: record, error: insertError } = await admin
      .from("attendance_records")
      .insert({
        session_id: session.id,
        student_name: studentName,
        matric_number: matricNumber,
        normalized_matric_number: matricNumber,
        device_key_hash: deviceHash,
        student_latitude: latitude,
        student_longitude: longitude,
        student_accuracy_m: accuracyM,
        distance_from_lecturer_m: Math.round(distanceM * 10) / 10,
        verification_status: "accepted",
      })
      .select("id, submitted_at, verification_status, distance_from_lecturer_m")
      .single();

    if (insertError) {
      if (insertError.code === "23505") {
        const constraint = typeof insertError.message === "string" ? insertError.message : "";
        if (constraint.includes("attendance_one_matric_per_session")) {
          return jsonResponse({
            error: "This matric number has already been used to check in for this session.",
            code: "MATRIC_ALREADY_CHECKED_IN",
          }, 409);
        }
        if (constraint.includes("attendance_one_device_per_session")) {
          return jsonResponse({
            error: "This browser has already been used to check in for this session. Each student must use their own device and browser.",
            code: "DEVICE_ALREADY_CHECKED_IN",
          }, 409);
        }
        return jsonResponse({
          error: "A duplicate attendance entry was detected for this session.",
          code: "DUPLICATE_CHECK_IN",
        }, 409);
      }
      console.error("attendance insert failed", insertError);
      return jsonResponse({ error: "Your attendance could not be saved. Please try again." }, 500);
    }

    return jsonResponse({
      success: true,
      attendance: {
        id: record.id,
        submittedAt: record.submitted_at,
        verificationStatus: record.verification_status,
        distanceMetres: record.distance_from_lecturer_m,
      },
    }, 201);
  } catch (error) {
    console.error("student-check-in failed", error);
    return jsonResponse({ error: "An unexpected server error occurred." }, 500);
  }
});
