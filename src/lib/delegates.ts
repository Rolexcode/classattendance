import { supabase } from "./supabase";
import { invokeEdgeFunction } from "./attendance";
import { normalizeEmail, type DelegateStatus } from "./delegation";

export type CourseDelegateRow = {
  id: string;
  course_id: string;
  lecturer_id: string;
  delegate_user_id: string | null;
  invited_email: string;
  invitee_name: string | null;
  role: "hoc";
  status: DelegateStatus;
  invite_expires_at: string | null;
  expires_at: string;
  accepted_at: string | null;
  revoked_at: string | null;
  created_at: string;
  updated_at: string;
};

// invite_token_hash is deliberately absent: the browser has no grant on it.
const DELEGATE_COLUMNS =
  "id, course_id, lecturer_id, delegate_user_id, invited_email, invitee_name, " +
  "role, status, invite_expires_at, expires_at, accepted_at, revoked_at, " +
  "created_at, updated_at";

/**
 * Delegations for one course. Row Level Security lets the course owner (and
 * each delegate, for their own row) read these; writes go through the
 * manage-delegation Edge Function.
 */
export async function listCourseDelegates(
  courseId: string,
): Promise<CourseDelegateRow[]> {
  const { data, error } = await supabase
    .from("course_delegates")
    .select(DELEGATE_COLUMNS)
    .eq("course_id", courseId)
    .order("created_at", { ascending: false });

  if (error) throw error;
  return (data ?? []) as unknown as CourseDelegateRow[];
}

export type InviteDelegateResult = {
  delegate: CourseDelegateRow;
  /** Shareable accept link; null only if the site origin is unknown. */
  acceptUrl: string | null;
  /** Whether the Supabase invite email was sent. */
  emailSent: boolean;
};

export async function inviteDelegate(input: {
  courseId: string;
  email: string;
  name: string;
  expiresAt?: string | null;
}): Promise<InviteDelegateResult> {
  return invokeEdgeFunction<InviteDelegateResult>("manage-delegation", {
    action: "invite",
    courseId: input.courseId,
    email: normalizeEmail(input.email),
    name: input.name.trim(),
    expiresAt: input.expiresAt ?? null,
  });
}

export async function revokeDelegate(
  delegateId: string,
): Promise<{ delegate: CourseDelegateRow }> {
  return invokeEdgeFunction("manage-delegation", {
    action: "revoke",
    delegateId,
  });
}

export async function renewDelegate(
  delegateId: string,
  expiresAt?: string | null,
): Promise<{ delegate: CourseDelegateRow }> {
  return invokeEdgeFunction("manage-delegation", {
    action: "renew",
    delegateId,
    expiresAt: expiresAt ?? null,
  });
}

export async function acceptDelegation(
  token: string,
): Promise<{ delegate: CourseDelegateRow }> {
  return invokeEdgeFunction("manage-delegation", {
    action: "accept",
    token,
  });
}

export type AccountContext = {
  /** profiles.account_type; null when no profile row is visible yet. */
  accountType: "lecturer" | "delegate" | null;
  fullName: string | null;
  /** lecturer_profiles.verification_status; null when not a lecturer. */
  approvalStatus: string | null;
  hasLecturerProfile: boolean;
  /** Holds at least one active, unexpired delegation. */
  hasActiveDelegation: boolean;
  /**
   * Delegate-only accounts (HOCs) bypass the lecturer approval gate. A user
   * who is both a lecturer and a delegate keeps the lecturer gate for their
   * own courses but still reaches delegated courses.
   */
  isDelegateOnly: boolean;
  /** May open the workspace (approved lecturer, delegate, or both). */
  canUseWorkspace: boolean;
};

/**
 * Loads who the signed-in user is: lecturer, delegate, or both.
 *
 * Deploy-order safety: if this frontend ships before migration 0014, the
 * profiles/course_delegates tables do not exist; that reads as a plain
 * lecturer account instead of an error, matching the old behaviour.
 */
export async function getAccountContext(userId: string): Promise<AccountContext> {
  const [profileResult, lecturerResult, delegationResult] = await Promise.all([
    supabase
      .from("profiles")
      .select("full_name, account_type")
      .eq("id", userId)
      .maybeSingle(),
    supabase
      .from("lecturer_profiles")
      .select("verification_status")
      .eq("id", userId)
      .maybeSingle(),
    supabase
      .from("course_delegates")
      .select("id")
      .eq("delegate_user_id", userId)
      .eq("status", "active")
      .gt("expires_at", new Date().toISOString())
      .limit(1),
  ]);

  const missingTable = (code: string | undefined) =>
    code === "42P01" || code === "PGRST205" || code === "PGRST204";

  if (lecturerResult.error && !missingTable(lecturerResult.error.code)) {
    throw lecturerResult.error;
  }
  if (profileResult.error && !missingTable(profileResult.error.code)) {
    throw profileResult.error;
  }

  const profile = profileResult.error ? null : profileResult.data;
  const approvalStatus = lecturerResult.data?.verification_status ?? null;
  const hasLecturerProfile = Boolean(lecturerResult.data);
  const hasActiveDelegation = Boolean(
    !delegationResult.error && delegationResult.data?.length,
  );
  const accountType =
    profile?.account_type === "delegate" || profile?.account_type === "lecturer"
      ? profile.account_type
      : null;
  const isDelegateOnly = accountType === "delegate" && !hasLecturerProfile;

  return {
    accountType,
    fullName: profile?.full_name ?? null,
    approvalStatus,
    hasLecturerProfile,
    hasActiveDelegation,
    isDelegateOnly,
    canUseWorkspace:
      approvalStatus === "approved" || isDelegateOnly || hasActiveDelegation,
  };
}
