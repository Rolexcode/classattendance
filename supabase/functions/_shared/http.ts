import { createClient, type User } from "npm:@supabase/supabase-js@2";

export const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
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
