import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function reply(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" },
  });
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return reply({ error: "Method not allowed." }, 405);

  try {
    const url = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
    const authorization = request.headers.get("Authorization") ?? "";
    const token = authorization.match(/^Bearer\s+(.+)$/i)?.[1];
    if (!url || !serviceKey || !anonKey) return reply({ error: "Server configuration is incomplete." }, 500);
    if (!token) return reply({ error: "Sign in to access administration." }, 401);

    const adminIds = (Deno.env.get("CLASSATTENDANCE_ADMIN_IDS") ?? "")
      .split(",").map((id) => id.trim()).filter(Boolean);
    if (adminIds.length === 0) return reply({ error: "Admin access has not been configured yet." }, 503);

    const authClient = createClient(url, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: authorization } },
    });
    const { data: authData, error: authError } = await authClient.auth.getUser(token);
    if (authError || !authData.user) return reply({ error: "Your sign-in session is invalid or expired." }, 401);
    if (!adminIds.includes(authData.user.id)) return reply({ error: "You do not have permission to access admin tools." }, 403);

    const db = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
    let payload: Record<string, unknown>;
    try { payload = await request.json(); } catch { return reply({ error: "Request body must be valid JSON." }, 400); }

    if (payload.action === "list") {
      const { data, error } = await db.from("lecturer_profiles")
        .select("*").order("created_at", { ascending: false }).limit(200);
      if (error) {
        console.error("Admin lecturer list failed:", error);
        return reply({ error: "Lecturer applications could not be loaded. Please retry." }, 500);
      }
      // Email addresses live in the auth system, so look them up once and attach them.
      const emails = new Map<string, string>();
      for (let page = 1; page <= 5; page += 1) {
        const { data: usersPage, error: usersError } = await db.auth.admin.listUsers({ page, perPage: 1000 });
        if (usersError) {
          console.error("Admin email lookup failed:", usersError);
          break;
        }
        for (const user of usersPage.users) if (user.email) emails.set(user.id, user.email);
        if (usersPage.users.length < 1000) break;
      }
      return reply({
        applications: (data ?? []).map((application) => ({ ...application, email: emails.get(application.id) ?? null })),
      });
    }

    if (payload.action === "review") {
      const id = typeof payload.lecturerId === "string" ? payload.lecturerId : "";
      const status = payload.status;
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
        return reply({ error: "A valid lecturer ID is required." }, 400);
      }
      if (!["approved", "rejected", "suspended", "pending"].includes(String(status))) {
        return reply({ error: "Choose a valid review status." }, 400);
      }
      const { data, error } = await db.from("lecturer_profiles")
        .update({ verification_status: status, reviewed_at: new Date().toISOString(), reviewed_by: authData.user.id }).eq("id", id)
        .select("id, verification_status").maybeSingle();
      if (error) {
        console.error("Admin lecturer review failed:", error);
        return reply({ error: "The application status could not be updated. Please retry." }, 500);
      }
      if (!data) return reply({ error: "Lecturer application was not found." }, 404);
      return reply({ lecturer: data });
    }

    return reply({ error: "Unknown admin action." }, 400);
  } catch (error) {
    console.error("Admin review function error:", error);
    return reply({ error: "An unexpected server error occurred. Please try again." }, 500);
  }
});
