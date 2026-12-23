/**
 * Pure delegation rules, shared by the UI and unit tests.
 *
 * The database (can_manage_course + RLS) and the Edge Functions are the
 * authority; this module only decides what the interface offers, so a bug
 * here can hide a button but can never grant access.
 */

export type CourseRole = "owner" | "delegate" | "none";

export type DelegationAction =
  | "createSession"
  | "activateSession"
  | "closeSession"
  | "rotateQr"
  | "viewRecords"
  | "exportRecords"
  | "editCourse"
  | "deleteCourse"
  | "manageDelegates";

const DELEGATE_ACTIONS: ReadonlySet<DelegationAction> = new Set([
  "createSession",
  "activateSession",
  "closeSession",
  "rotateQr",
  "viewRecords",
  "exportRecords",
]);

/**
 * Permission matrix. The owner can do everything; a delegate (HOC) can run
 * attendance for the delegated course but can never edit/delete the course
 * or manage delegations; anyone else can do nothing.
 */
export function canDelegateAction(role: CourseRole, action: DelegationAction): boolean {
  if (role === "owner") return true;
  if (role === "delegate") return DELEGATE_ACTIONS.has(action);
  return false;
}

/** The caller's role for a course, from the course owner id. */
export function courseRoleFor(
  courseOwnerId: string | null | undefined,
  userId: string | null | undefined,
  hasActiveDelegation: boolean,
): CourseRole {
  if (!userId) return "none";
  if (courseOwnerId && courseOwnerId === userId) return "owner";
  return hasActiveDelegation ? "delegate" : "none";
}

export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

export function isValidEmail(value: string): boolean {
  const email = normalizeEmail(value);
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export type DelegateStatus = "invited" | "active" | "revoked" | "expired";

export type DelegateStatusInput = {
  status: DelegateStatus;
  invite_expires_at?: string | null;
  expires_at: string;
};

/**
 * The status to show right now. Stored status only changes when something
 * touches the row, so an invite past its 7 days and a delegation past its
 * end date both read as expired even before the database catches up.
 */
export function deriveDelegateStatus(
  delegate: DelegateStatusInput,
  now: Date = new Date(),
): DelegateStatus {
  if (delegate.status === "invited" && delegate.invite_expires_at) {
    if (new Date(delegate.invite_expires_at).getTime() <= now.getTime()) {
      return "expired";
    }
  }
  if (delegate.status === "active") {
    if (new Date(delegate.expires_at).getTime() <= now.getTime()) {
      return "expired";
    }
  }
  return delegate.status;
}

/** Whether a delegation currently grants course access. */
export function isDelegationLive(
  delegate: DelegateStatusInput,
  now: Date = new Date(),
): boolean {
  return deriveDelegateStatus(delegate, now) === "active";
}

/**
 * Who performed a session action, for the audit line: "You" for the signed-in
 * user, "Lecturer" for the course owner, "HOC" for anyone else (the delegate).
 * Returns null when there is no actor (e.g. auto-closed by expiry).
 */
export function actorLabel(
  actorId: string | null | undefined,
  courseOwnerId: string | null | undefined,
  currentUserId: string | null | undefined,
): "You" | "Lecturer" | "HOC" | null {
  if (!actorId) return null;
  if (currentUserId && actorId === currentUserId) return "You";
  if (courseOwnerId && actorId === courseOwnerId) return "Lecturer";
  return "HOC";
}
