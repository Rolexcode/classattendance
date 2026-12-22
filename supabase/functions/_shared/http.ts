import { createClient, type User } from "npm:@supabase/supabase-js@2";

export const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  // Browsers may reuse the preflight answer for two hours, saving a round trip
  // per request on slow mobile networks.
  "Access-Control-Max-Age": "7200",
};

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" },
  });
}

export function handleOptions(request: Request): Response | null {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed." }, 405);
  }
  return null;
}

export function createAdminClient() {
  const url = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

  if (!url || !serviceRoleKey) {
    throw new Error("Server Supabase configuration is missing.");
  }

  return createClient(url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/**
 * A request-scoped client which applies the lecturer's JWT and therefore the
 * existing Row Level Security rules. Use this for ownership checks; reserve
 * the service-role client for mutations that browsers must never perform.
 */
export function createLecturerClient(request: Request) {
  const url = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const authorization = request.headers.get("Authorization") ?? "";

  if (!url || !anonKey || !authorization) {
    throw new Error("Lecturer request configuration is missing.");
  }

  return createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: authorization } },
  });
}

export async function requireApprovedLecturer(
  request: Request,
): Promise<{
  admin: ReturnType<typeof createAdminClient>;
  lecturer: ReturnType<typeof createLecturerClient>;
  user: User;
} | Response> {
  const authorization = request.headers.get("Authorization") ?? "";
  const token = authorization.match(/^Bearer\s+(.+)$/i)?.[1];

  if (!token) return jsonResponse({ error: "Sign in to continue." }, 401);

  const admin = createAdminClient();
  const lecturer = createLecturerClient(request);
  const { data, error } = await admin.auth.getUser(token);

  if (error || !data.user) {
    return jsonResponse({ error: "Your sign-in session is invalid or expired." }, 401);
  }

  const { data: profile, error: profileError } = await admin
    .from("lecturer_profiles")
    .select("verification_status")
    .eq("id", data.user.id)
    .maybeSingle();

  if (profileError) {
    return jsonResponse({ error: "We couldn't verify your lecturer approval." }, 500);
  }
  if (profile?.verification_status !== "approved") {
    return jsonResponse({ error: "Only approved lecturers can manage attendance sessions." }, 403);
  }

  return { admin, lecturer, user: data.user };
}

export function isUuid(value: unknown): value is string {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

export async function sha256(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export function createQrToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * The caller's IP address. Cloudflare sets cf-connecting-ip and x-real-ip in
 * front of Supabase and overwrites any value a client sends, whereas the first
 * x-forwarded-for entry is whatever the client chose to put there.
 */
export function clientIp(request: Request): string {
  const trusted = request.headers.get("cf-connecting-ip") ?? request.headers.get("x-real-ip");
  if (trusted?.trim()) return trusted.trim();
  const forwarded = (request.headers.get("x-forwarded-for") ?? "").split(",").map((part) => part.trim()).filter(Boolean);
  return forwarded.at(-1) ?? "unknown";
}

export function distanceInMetres(lat1: number, lon1: number, lat2: number, lon2: number): number {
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

/** Distances shown to students are rounded to the nearest 5 metres. */
export function roundToFive(metres: number): number {
  return Math.round(metres / 5) * 5;
}

export type PublicCourse = { code: string; title: string } | null;

/**
 * Course details a student may see once they hold a valid session QR. Read with
 * a separate query rather than an embed: attendance_sessions has two foreign
 * keys to courses, which makes an embed ambiguous. The course name is only a
 * label, so a failed lookup returns null and never blocks a check-in.
 */
export async function lookupCourse(
  admin: ReturnType<typeof createAdminClient>,
  courseId: string | null | undefined,
): Promise<PublicCourse> {
  if (!courseId) return null;
  const { data, error } = await admin
    .from("courses")
    .select("course_code, title")
    .eq("id", courseId)
    .maybeSingle();
  if (error) {
    console.warn("course lookup failed", { code: error.code, message: error.message });
    return null;
  }
  if (!data) return null;
  return { code: data.course_code ?? "", title: data.title ?? "" };
}
