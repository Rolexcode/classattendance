import {
  createAdminClient,
  handleOptions,
  isFiniteNumber,
  jsonResponse,
  sha256,
} from "../_shared/http.ts";

// Live "how close am I?" signal for the student check-in screen. It never saves
// anything. It answers with a coarse signal level, never the exact distance or
// the lecturer's position, so the check cannot be used to map the lecturer's
// location precisely.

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
};

// A whole class can have this page open at once, so the session row is reused
// for a few seconds instead of being read from the database for every poll.
const sessionCache = new Map<string, { at: number; row: SessionRow | null }>();
const SESSION_CACHE_MS = 5000;

function state(
  name: "measured" | "weak_gps" | "waiting" | "ended" | "invalid",
  message: string,
  extra: Record<string, unknown> = {},
) {
  return jsonResponse({ state: name, bars: 0, canSubmit: false, label: "", message, ...extra });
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
        .select("id, status, scheduled_start, scheduled_end, lecturer_latitude, lecturer_longitude, allowed_radius_m")
        .eq("qr_token_hash", tokenHash)
        .maybeSingle();
      if (sessionError) return jsonResponse({ error: "We couldn't check this session." }, 500);
      session = (data as SessionRow | null) ?? null;
      sessionCache.set(tokenHash, { at: Date.now(), row: session });
      if (sessionCache.size > 500) {
        const cutoff = Date.now() - SESSION_CACHE_MS;
        for (const [key, entry] of sessionCache) if (entry.at < cutoff) sessionCache.delete(key);
      }
    }
    if (!session) return state("invalid", "This QR code is invalid or has been replaced.");

    if (session.status === "scheduled") {
      return state("waiting", "Attendance has not started yet. Your lecturer needs to activate it.");
    }
    const now = Date.now();
    if (session.status !== "active" || now > new Date(session.scheduled_end).getTime()) {
      return state("ended", "This attendance session has ended.");
    }
    if (now < new Date(session.scheduled_start).getTime() - 10 * 60_000) {
      return state("waiting", "Check-in is not open yet. Please wait for the scheduled lecture time.");
    }
    if (session.lecturer_latitude === null || session.lecturer_longitude === null) {
      return state("waiting", "The lecturer's location has not been captured yet.");
    }

    const forwardedFor = request.headers.get("x-forwarded-for") ?? "";
    const ip = forwardedFor.split(",")[0].trim() ||
      request.headers.get("cf-connecting-ip") ||
      request.headers.get("x-real-ip") ||
      "unknown";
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
        { label: "GPS signal too weak", accuracyM: Math.round(accuracyM), maxAccuracyM: maxAccuracy },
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
    });
  } catch (error) {
    console.error("proximity-check failed", error);
    return jsonResponse({ error: "An unexpected server error occurred." }, 500);
  }
});
