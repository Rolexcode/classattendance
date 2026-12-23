import {
  createSecureToken,
  handleOptions,
  isUuid,
  jsonResponse,
  requireApprovedLecturer,
  requireAuthenticatedUser,
  sha256,
  type AuthContext,
} from "../_shared/http.ts";

/**
 * Course delegation management. Browsers never write course_delegates
 * directly; every change goes through here with the service role.
 *
 * Actions:
 *   invite  (approved lecturer, course owner) - create an HOC invite.
 *   revoke  (approved lecturer, course owner) - end a delegation at once.
 *   renew   (approved lecturer, course owner) - extend / reactivate.
 *   accept  (any signed-in user holding the invite token for their email).
 *
 * The raw invite token is returned once, inside acceptUrl, so the lecturer
 * can share the link manually (e.g. WhatsApp) when email delivery fails or
 * is rate-limited. Only its SHA-256 hash is stored, and it is cleared on
 * accept/revoke/expiry so a link can never be replayed.
 */

const DELEGATE_COLUMNS =
  "id, course_id, lecturer_id, delegate_user_id, invited_email, invitee_name, " +
  "role, status, invite_expires_at, expires_at, accepted_at, revoked_at, " +
  "created_at, updated_at";

const INVITE_TTL_MS = 7 * 24 * 60 * 60_000;
const MAX_DELEGATION_MS = 2 * 365 * 24 * 60 * 60_000;

function normalizeEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  return email;
}

function parseFutureDate(value: unknown): Date | null | "invalid" {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") return "invalid";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "invalid";
  if (date.getTime() <= Date.now()) return "invalid";
  if (date.getTime() > Date.now() + MAX_DELEGATION_MS) return "invalid";
  return date;
}

function addMonths(date: Date, months: number): Date {
  const copy = new Date(date);
  copy.setMonth(copy.getMonth() + months);
  return copy;
}

/**
 * Where accept links point. Prefer the configured site URL; fall back to the
 * origin the lecturer's browser called from. The token is in the link, so
 * only ever build it for our own app origin.
 */
function siteOrigin(request: Request): string | null {
  const configured = Deno.env.get("CLASSATTENDANCE_SITE_URL")?.trim();
  if (configured) {
    try {
      return new URL(configured).origin;
    } catch {
      console.warn("CLASSATTENDANCE_SITE_URL is not a valid URL; ignoring it.");
    }
  }
  const origin = request.headers.get("origin");
  if (origin) {
    try {
      return new URL(origin).origin;
    } catch {
      // fall through
    }
  }
  return null;
}

async function isCourseOwner(
  auth: AuthContext,
  courseId: string,
): Promise<boolean | Response> {
  const { data, error } = await auth.admin.rpc("is_course_owner", {
    p_course_id: courseId,
    p_user_id: auth.user.id,
  });
  if (error) {
    console.error("is_course_owner check failed", {
      code: error.code,
      message: error.message,
      courseId,
      userId: auth.user.id,
    });
    return jsonResponse({ error: "We couldn't verify that course." }, 500);
  }
  return data === true;
}

type DelegateRow = {
  id: string;
  course_id: string;
  delegate_user_id: string | null;
  invited_email: string;
  invitee_name: string | null;
  status: string;
  invite_expires_at: string | null;
  expires_at: string;
  [key: string]: unknown;
};

async function loadDelegate(
  auth: AuthContext,
  delegateId: string,
): Promise<{ delegate: DelegateRow; error?: undefined } | { delegate?: undefined; error: Response }> {
  const { data, error } = await auth.admin
    .from("course_delegates")
    .select(DELEGATE_COLUMNS)
    .eq("id", delegateId)
    .maybeSingle();
  if (error) {
    console.error("delegate lookup failed", { code: error.code, message: error.message });
    return { error: jsonResponse({ error: "We couldn't load that delegation." }, 500) };
  }
  if (!data) {
    return { error: jsonResponse({ error: "That delegation was not found." }, 404) };
  }
  return { delegate: data as unknown as DelegateRow };
}

async function invite(request: Request, body: Record<string, unknown>) {
  const auth = await requireApprovedLecturer(request);
  if (auth instanceof Response) return auth;

  if (!isUuid(body.courseId)) {
    return jsonResponse({ error: "Choose a valid course." }, 400);
  }
  const email = normalizeEmail(body.email);
  if (!email) {
    return jsonResponse({ error: "Enter a valid email address for your HOC." }, 400);
  }
  if (email === (auth.user.email ?? "").trim().toLowerCase()) {
    return jsonResponse(
      { error: "You already manage this course. Invite your head of class instead." },
      400,
    );
  }
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (name.length < 2 || name.length > 120) {
    return jsonResponse({ error: "Enter your HOC's full name." }, 400);
  }
  const expiresAt = parseFutureDate(body.expiresAt);
  if (expiresAt === "invalid") {
    return jsonResponse(
      { error: "Choose a delegation end date in the future, within two years." },
      400,
    );
  }

  const owner = await isCourseOwner(auth, body.courseId);
  if (owner instanceof Response) return owner;
  if (!owner) {
    return jsonResponse(
      { error: "Only the lecturer who owns a course can delegate it." },
      403,
    );
  }

  // A stale, never-accepted invite for the same email would block re-inviting
  // (one live row per course + email). Expire it first.
  const { error: staleError } = await auth.admin
    .from("course_delegates")
    .update({ status: "expired", invite_token_hash: null })
    .eq("course_id", body.courseId)
    .eq("invited_email", email)
    .eq("status", "invited")
    .lt("invite_expires_at", new Date().toISOString());
  if (staleError) {
    console.error("stale invite cleanup failed", staleError);
    return jsonResponse({ error: "The invite could not be created." }, 500);
  }

  const token = createSecureToken();
  const tokenHash = await sha256(token);

  const insert: Record<string, unknown> = {
    course_id: body.courseId,
    lecturer_id: auth.user.id,
    invited_email: email,
    invitee_name: name,
    role: "hoc",
    status: "invited",
    invite_token_hash: tokenHash,
    invite_expires_at: new Date(Date.now() + INVITE_TTL_MS).toISOString(),
  };
  // Omit expires_at to take the database default (about one semester).
  if (expiresAt) insert.expires_at = expiresAt.toISOString();

  const { data: delegate, error: insertError } = await auth.admin
    .from("course_delegates")
    .insert(insert)
    .select(DELEGATE_COLUMNS)
    .single();

  if (insertError || !delegate) {
    if (insertError?.code === "23505") {
      return jsonResponse(
        {
          error:
            "That email already has a pending invite or active delegation for this course. Revoke it first if you want to start again.",
        },
        409,
      );
    }
    console.error("invite insert failed", insertError);
    return jsonResponse({ error: "The invite could not be created." }, 500);
  }

  const origin = siteOrigin(request);
  const acceptUrl = origin
    ? `${origin}/accept-delegation?token=${token}`
    : null;

  // Best-effort email. Supabase Auth creates the delegate account (the signup
  // trigger gives it a delegate profile, no lecturer approval) and emails a
  // sign-in link that lands on the accept page. If the person already has an
  // account, or email is rate-limited, the lecturer shares acceptUrl manually
  // and the HOC signs in (or registers) there instead.
  let emailSent = false;
  if (acceptUrl) {
    const { error: inviteError } = await auth.admin.auth.admin.inviteUserByEmail(
      email,
      {
        redirectTo: acceptUrl,
        data: { account_type: "delegate", full_name: name },
      },
    );
    if (inviteError) {
      console.warn("delegate invite email not sent", {
        code: inviteError.code,
        message: inviteError.message,
      });
    } else {
      emailSent = true;
    }
  }

  return jsonResponse({ delegate, acceptUrl, emailSent }, 201);
}

async function revoke(request: Request, body: Record<string, unknown>) {
  const auth = await requireApprovedLecturer(request);
  if (auth instanceof Response) return auth;
  if (!isUuid(body.delegateId)) {
    return jsonResponse({ error: "Choose a valid delegation." }, 400);
  }

  const loaded = await loadDelegate(auth, body.delegateId);
  if (loaded.error) return loaded.error;
  const delegate = loaded.delegate;

  const owner = await isCourseOwner(auth, delegate.course_id);
  if (owner instanceof Response) return owner;
  if (!owner) {
    return jsonResponse(
      { error: "Only the lecturer who owns a course can revoke its delegation." },
      403,
    );
  }

  if (delegate.status === "revoked") {
    return jsonResponse({ delegate });
  }

  const { data: updated, error } = await auth.admin
    .from("course_delegates")
    .update({
      status: "revoked",
      revoked_at: new Date().toISOString(),
      invite_token_hash: null,
    })
    .eq("id", delegate.id)
    .select(DELEGATE_COLUMNS)
    .single();

  if (error || !updated) {
    console.error("revoke failed", error);
    return jsonResponse({ error: "The delegation could not be revoked." }, 500);
  }
  return jsonResponse({ delegate: updated });
}

async function renew(request: Request, body: Record<string, unknown>) {
  const auth = await requireApprovedLecturer(request);
  if (auth instanceof Response) return auth;
  if (!isUuid(body.delegateId)) {
    return jsonResponse({ error: "Choose a valid delegation." }, 400);
  }
  const requestedExpiry = parseFutureDate(body.expiresAt);
  if (requestedExpiry === "invalid") {
    return jsonResponse(
      { error: "Choose a delegation end date in the future, within two years." },
      400,
    );
  }

  const loaded = await loadDelegate(auth, body.delegateId);
  if (loaded.error) return loaded.error;
  const delegate = loaded.delegate;

  const owner = await isCourseOwner(auth, delegate.course_id);
  if (owner instanceof Response) return owner;
  if (!owner) {
    return jsonResponse(
      { error: "Only the lecturer who owns a course can renew its delegation." },
      403,
    );
  }

  // A delegation that was never accepted has no account to reactivate; the
  // lecturer should send a fresh invite (new token) instead.
  if (!delegate.delegate_user_id && delegate.status !== "invited") {
    return jsonResponse(
      { error: "That invite was never accepted. Send a fresh invite instead." },
      409,
    );
  }

  const currentExpiry = new Date(delegate.expires_at);
  const base = currentExpiry.getTime() > Date.now() ? currentExpiry : new Date();
  const expiresAt = requestedExpiry ?? addMonths(base, 5);

  const update: Record<string, unknown> = {
    expires_at: expiresAt.toISOString(),
  };
  if (delegate.status === "expired" || delegate.status === "revoked") {
    update.status = "active";
    update.revoked_at = null;
  }

  const { data: updated, error } = await auth.admin
    .from("course_delegates")
    .update(update)
    .eq("id", delegate.id)
    .select(DELEGATE_COLUMNS)
    .single();

  if (error || !updated) {
    if (error?.code === "23505") {
      return jsonResponse(
        {
          error:
            "That email already has a pending invite or active delegation for this course.",
        },
        409,
      );
    }
    console.error("renew failed", error);
    return jsonResponse({ error: "The delegation could not be renewed." }, 500);
  }
  return jsonResponse({ delegate: updated });
}

async function accept(request: Request, body: Record<string, unknown>) {
  const auth = await requireAuthenticatedUser(request);
  if (auth instanceof Response) return auth;

  const token = typeof body.token === "string" ? body.token.trim() : "";
  if (token.length < 32 || token.length > 256) {
    return jsonResponse({ error: "This invite link is invalid." }, 400);
  }
  const tokenHash = await sha256(token);

  const { data: delegate, error: lookupError } = await auth.admin
    .from("course_delegates")
    .select(`${DELEGATE_COLUMNS}, invite_token_hash`)
    .eq("invite_token_hash", tokenHash)
    .maybeSingle();

  if (lookupError) {
    console.error("accept lookup failed", lookupError);
    return jsonResponse({ error: "We couldn't verify this invite." }, 500);
  }
  if (!delegate || delegate.status !== "invited") {
    return jsonResponse(
      { error: "This invite link is invalid or has already been used." },
      400,
    );
  }

  if (
    delegate.invite_expires_at &&
    new Date(delegate.invite_expires_at).getTime() <= Date.now()
  ) {
    await auth.admin
      .from("course_delegates")
      .update({ status: "expired", invite_token_hash: null })
      .eq("id", delegate.id)
      .eq("status", "invited");
    return jsonResponse(
      { error: "This invite has expired. Ask your lecturer to send a new one." },
      410,
    );
  }

  // The invite is bound to one email address; holding the link is not enough.
  const userEmail = (auth.user.email ?? "").trim().toLowerCase();
  if (!userEmail || userEmail !== delegate.invited_email) {
    return jsonResponse(
      {
        error:
          `This invite was sent to ${delegate.invited_email}. Sign in with that email address to accept it.`,
      },
      403,
    );
  }

  const { data: updated, error: updateError } = await auth.admin
    .from("course_delegates")
    .update({
      delegate_user_id: auth.user.id,
      status: "active",
      accepted_at: new Date().toISOString(),
      invite_token_hash: null,
    })
    .eq("id", delegate.id)
    .eq("status", "invited")
    .eq("invite_token_hash", tokenHash)
    .select(DELEGATE_COLUMNS)
    .maybeSingle();

  if (updateError) {
    console.error("accept update failed", updateError);
    return jsonResponse({ error: "The invite could not be accepted." }, 500);
  }
  if (!updated) {
    return jsonResponse(
      { error: "This invite link is invalid or has already been used." },
      400,
    );
  }

  // Make sure the account has a profile row. An existing lecturer accepting a
  // delegation keeps their lecturer profile; only brand-new delegate accounts
  // get a delegate profile here (normally already created by the trigger).
  const fullName =
    (typeof auth.user.user_metadata?.full_name === "string" &&
      auth.user.user_metadata.full_name.trim()) ||
    delegate.invitee_name ||
    "Head of class";
  const { error: profileError } = await auth.admin
    .from("profiles")
    .upsert(
      { id: auth.user.id, full_name: fullName, account_type: "delegate" },
      { onConflict: "id", ignoreDuplicates: true },
    );
  if (profileError) {
    // The delegation is active either way; surface this in logs only.
    console.error("accept profile upsert failed", profileError);
  }

  return jsonResponse({ delegate: updated });
}

Deno.serve(async (request) => {
  const preflight = handleOptions(request);
  if (preflight) return preflight;

  try {
    const body = await request.json().catch(() => null) as
      | Record<string, unknown>
      | null;
    if (!body || typeof body.action !== "string") {
      return jsonResponse({ error: "Choose an action." }, 400);
    }

    switch (body.action) {
      case "invite":
        return await invite(request, body);
      case "revoke":
        return await revoke(request, body);
      case "renew":
        return await renew(request, body);
      case "accept":
        return await accept(request, body);
      default:
        return jsonResponse({ error: "Unknown action." }, 400);
    }
  } catch (error) {
    console.error("manage-delegation failed", error);
    return jsonResponse({ error: "An unexpected server error occurred." }, 500);
  }
});
