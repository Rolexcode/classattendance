import {
  clientIp,
  createAdminClient,
  distanceInMetres,
  handleOptions,
  isFiniteNumber,
  jsonResponse,
  lookupCourse,
  type PublicCourse,
  roundToFive,
  sha256,
} from "../_shared/http.ts";

// Live "how close am I?" signal for the student check-in screen. It never saves
// anything. It answers with a signal level and the distance rounded to the
// nearest 5 metres, never the lecturer's coordinates.

// Best-effort limiter kept in memory. It slows down repeated probing from one
// device or network; it is not a hard guarantee because several copies of this
// function can run at once.
const recentHits = new Map<string, { times: number[]; windowMs: number }>();
function withinLimit(key: string, limit: number, windowMs: number): boolean {
  const now = Date.now();
  const hits = (recentHits.get(key)?.times ?? []).filter((time) => now - time < windowMs);
  if (hits.length >= limit) {
    recentHits.set(key, { times: hits, windowMs });
    return false;
  }
  hits.push(now);
  recentHits.set(key, { times: hits, windowMs });
  if (recentHits.size > 5000) {
    for (const [storedKey, entry] of recentHits) {
      if (entry.times.every((time) => now - time >= entry.windowMs)) recentHits.delete(storedKey);
    }
  }
  return true;
}

type SessionRow = {
  id: string;
  status: string;
  scheduled_start: string;
  scheduled_end: string;
  lecturer_latitude: number | null;
  lecturer_longitude: number | null;
  allowed_radius_m: number;
  course_id: string;
  course: PublicCourse;
};

// A whole class can have this page open at once, so the session row is reused
// for a few seconds instead of being read from the database for every poll.
const sessionCache = new Map<string, { at: number; row: SessionRow | null }>();
const SESSION_CACHE_MS = 5000;
const courseCache = new Map<string, { at: number; course: PublicCourse }>();
const COURSE_CACHE_MS = 10 * 60_000;

async function courseFor(admin: ReturnType<typeof createAdminClient>, courseId: string): Promise<PublicCourse> {
  const cached = courseCache.get(courseId);
  if (cached && Date.now() - cached.at < COURSE_CACHE_MS) return cached.course;
  const course = await lookupCourse(admin, courseId);
  if (course) courseCache.set(courseId, { at: Date.now(), course });
  if (courseCache.size > 500) courseCache.clear();
  return course;
}

function state(
  name: "measured" | "weak_gps" | "waiting" | "ended" | "invalid",
  message: string,
  extra: Record<string, unknown> = {},
) {
  return jsonResponse({ state: name, bars: 0, canSubmit: false, label: "", message, ...extra });
}

function sessionInfo(session: SessionRow) {
  return {
    course: session.course,
    scheduledStart: session.scheduled_start,
    scheduledEnd: session.scheduled_end,
  };
}

Deno.serve(async (request) => {
  const preflight = handleOptions(request);
  if (preflight) return preflight;

  try {
    const body = await request.json().catch(() => null);
    if (!body || typeof body.token !== "string" || !/^[a-f0-9]{64}$/i.test(body.token)) {
      return state("invalid", "This QR code is invalid. Scan the current session QR code again.");
    }

    const { latitude, longitude, accuracyM } = body;
    if (!isFiniteNumber(latitude) || latitude < -90 || latitude > 90 ||
        !isFiniteNumber(longitude) || longitude < -180 || longitude > 180 ||
        !isFiniteNumber(accuracyM) || accuracyM <= 0 || accuracyM > 100_000) {
      return jsonResponse({ error: "Location reading is invalid." }, 400);
    }
    const deviceKey = typeof body.deviceKey === "string" ? body.deviceKey : "";
    if (deviceKey.length < 16 || deviceKey.length > 128) {
      return jsonResponse({ error: "This browser could not establish an identifier. Refresh and try again." }, 400);
    }

    const tokenHash = await sha256(body.token);
    let session: SessionRow | null;
    const cached = sessionCache.get(tokenHash);
    if (cached && Date.now() - cached.at < SESSION_CACHE_MS) {
      session = cached.row;
    } else {
      const admin = createAdminClient();
      const { data, error: sessionError } = await admin
        .from("attendance_sessions")
        .select("id, status, scheduled_start, scheduled_end, lecturer_latitude, lecturer_longitude, allowed_radius_m, course_id")
        .eq("qr_token_hash", tokenHash)
        .maybeSingle();
      if (sessionError) {
        console.error("proximity-check session lookup failed", { code: sessionError.code, message: sessionError.message });
        return jsonResponse({ error: "We couldn't check this session." }, 500);
      }
      session = data ? { ...(data as Omit<SessionRow, "course">), course: await courseFor(admin, data.course_id) } : null;
      sessionCache.set(tokenHash, { at: Date.now(), row: session });
      if (sessionCache.size > 500) {
        const cutoff = Date.now() - SESSION_CACHE_MS;
        for (const [key, entry] of sessionCache) if (entry.at < cutoff) sessionCache.delete(key);
      }
    }
    if (!session) return state("invalid", "This QR code is invalid or has been replaced.");

    if (session.status === "scheduled") {
      return state("waiting", "Attendance has not started yet. Your lecturer needs to activate it.", sessionInfo(session));
    }
    const now = Date.now();
    if (session.status !== "active" || now > new Date(session.scheduled_end).getTime()) {
      return state("ended", "This attendance session has ended.", sessionInfo(session));
    }
    if (now < new Date(session.scheduled_start).getTime() - 10 * 60_000) {
      return state("waiting", "Check-in is not open yet. Please wait for the scheduled lecture time.", sessionInfo(session));
    }
    if (session.lecturer_latitude === null || session.lecturer_longitude === null) {
      return state("waiting", "The lecturer's location has not been captured yet.", sessionInfo(session));
    }

    const ip = clientIp(request);
    const deviceHash = await sha256(`${session.id}:device:${deviceKey}`);
    const ipHash = await sha256(`${session.id}:ip:${ip}`);
    // The page checks at most about once every 3 seconds and stops after four
    // minutes, so an honest phone stays far below these limits. The per-device
    // hourly cap stops one phone from probing endlessly. The network limit is
    // high because many students can share one mobile IP.
    if (
      !withinLimit(`d:${deviceHash}`, 30, 60_000) ||
      !withinLimit(`dh:${deviceHash}`, 250, 3_600_000) ||
      !withinLimit(`i:${ipHash}`, 3000, 60_000)
    ) {
      return jsonResponse({ error: "Too many location checks. Wait a moment and try again." }, 429);
    }

    const radius = session.allowed_radius_m;
    const maxAccuracy = Math.min(100, Math.max(30, radius));
    if (accuracyM > maxAccuracy) {
      return state(
        "weak_gps",
        "Your GPS signal is too weak to confirm your position yet. Wait a few seconds, or move near a window or outside.",
        { label: "GPS signal too weak", accuracyM: Math.round(accuracyM), maxAccuracyM: maxAccuracy, ...sessionInfo(session) },
      );
    }

    const distance = distanceInMetres(
      session.lecturer_latitude as number,
      session.lecturer_longitude as number,
      latitude,
      longitude,
    );

    let bars = 0;
    let label = "Out of range";
    let message = "You are too far from the lecture venue to check in.";
    if (distance <= radius * 0.5) {
      bars = 4;
      label = "Very close";
      message = "You are inside the attendance area. You can check in now.";
    } else if (distance <= radius * 0.85) {
      bars = 3;
      label = "In range";
      message = "You are inside the attendance area. You can check in now.";
    } else if (distance <= radius) {
      bars = 2;
      label = "Near the edge of the area";
      message = "You are near the edge of the attendance area. Moving a little closer makes check-in more reliable.";
    } else if (distance <= radius * 1.5) {
      bars = 1;
      label = "Just outside the area";
      message = "You are just outside the attendance area. Move a little closer to the lecture venue.";
    }

    return jsonResponse({
      state: "measured",
      bars,
      canSubmit: distance <= radius,
      label,
      message,
      accuracyM: Math.round(accuracyM),
      maxAccuracyM: maxAccuracy,
      distanceM: roundToFive(distance),
      radiusM: radius,
      moveCloserM: distance > radius ? Math.max(5, Math.ceil((distance - radius) / 5) * 5) : 0,
      ...sessionInfo(session),
    });
  } catch (error) {
    console.error("proximity-check failed", error);
    return jsonResponse({ error: "An unexpected server error occurred." }, 500);
  }
});
