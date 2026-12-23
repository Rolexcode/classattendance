import { describe, expect, it } from "vitest";
import {
  actorLabel,
  canDelegateAction,
  courseRoleFor,
  deriveDelegateStatus,
  isDelegationLive,
  isValidEmail,
  normalizeEmail,
  type DelegationAction,
} from "./delegation";

const ALL_ACTIONS: DelegationAction[] = [
  "createSession",
  "activateSession",
  "closeSession",
  "rotateQr",
  "viewRecords",
  "exportRecords",
  "editCourse",
  "deleteCourse",
  "manageDelegates",
];

describe("permission matrix", () => {
  it("owner can do everything", () => {
    for (const action of ALL_ACTIONS) {
      expect(canDelegateAction("owner", action)).toBe(true);
    }
  });

  it("delegate (HOC) can run attendance but not manage the course", () => {
    const allowed: DelegationAction[] = [
      "createSession",
      "activateSession",
      "closeSession",
      "rotateQr",
      "viewRecords",
      "exportRecords",
    ];
    for (const action of allowed) {
      expect(canDelegateAction("delegate", action)).toBe(true);
    }
    for (const action of ["editCourse", "deleteCourse", "manageDelegates"] as const) {
      expect(canDelegateAction("delegate", action)).toBe(false);
    }
  });

  it("anyone else can do nothing", () => {
    for (const action of ALL_ACTIONS) {
      expect(canDelegateAction("none", action)).toBe(false);
    }
  });
});

describe("courseRoleFor", () => {
  it("owner is owner regardless of delegation rows", () => {
    expect(courseRoleFor("lec-1", "lec-1", false)).toBe("owner");
    expect(courseRoleFor("lec-1", "lec-1", true)).toBe("owner");
  });

  it("non-owner with an active delegation is delegate", () => {
    expect(courseRoleFor("lec-1", "hoc-1", true)).toBe("delegate");
  });

  it("non-owner without a delegation, and signed-out users, are none", () => {
    expect(courseRoleFor("lec-1", "other-lecturer", false)).toBe("none");
    expect(courseRoleFor("lec-1", null, true)).toBe("none");
    expect(courseRoleFor(null, "hoc-1", false)).toBe("none");
  });
});

describe("email normalization", () => {
  it("trims and lowercases", () => {
    expect(normalizeEmail("  Adaeze@Example.COM ")).toBe("adaeze@example.com");
  });

  it("validates shape", () => {
    expect(isValidEmail("hoc@example.com")).toBe(true);
    expect(isValidEmail("  HOC@Example.com ")).toBe(true);
    expect(isValidEmail("not-an-email")).toBe(false);
    expect(isValidEmail("a@b")).toBe(false);
    expect(isValidEmail("a b@example.com")).toBe(false);
    expect(isValidEmail("")).toBe(false);
  });
});

describe("deriveDelegateStatus", () => {
  const now = new Date("2026-12-23T12:00:00Z");

  it("invited stays invited inside the 7-day window", () => {
    expect(
      deriveDelegateStatus(
        {
          status: "invited",
          invite_expires_at: "2026-12-30T12:00:00Z",
          expires_at: "2027-05-23T12:00:00Z",
        },
        now,
      ),
    ).toBe("invited");
  });

  it("invited past its invite expiry reads as expired", () => {
    expect(
      deriveDelegateStatus(
        {
          status: "invited",
          invite_expires_at: "2026-12-22T12:00:00Z",
          expires_at: "2027-05-23T12:00:00Z",
        },
        now,
      ),
    ).toBe("expired");
  });

  it("active delegation past its end date reads as expired", () => {
    expect(
      deriveDelegateStatus(
        { status: "active", expires_at: "2026-12-23T11:59:59Z" },
        now,
      ),
    ).toBe("expired");
  });

  it("active delegation inside its window stays active and live", () => {
    const delegate = { status: "active" as const, expires_at: "2027-05-23T12:00:00Z" };
    expect(deriveDelegateStatus(delegate, now)).toBe("active");
    expect(isDelegationLive(delegate, now)).toBe(true);
  });

  it("revoked and expired never come back on their own", () => {
    expect(
      deriveDelegateStatus({ status: "revoked", expires_at: "2027-05-23T12:00:00Z" }, now),
    ).toBe("revoked");
    expect(
      isDelegationLive({ status: "revoked", expires_at: "2027-05-23T12:00:00Z" }, now),
    ).toBe(false);
    expect(
      isDelegationLive({ status: "invited", expires_at: "2027-05-23T12:00:00Z" }, now),
    ).toBe(false);
  });
});

describe("actorLabel", () => {
  it("labels You / Lecturer / HOC", () => {
    expect(actorLabel("lec-1", "lec-1", "lec-1")).toBe("You");
    expect(actorLabel("hoc-1", "lec-1", "hoc-1")).toBe("You");
    expect(actorLabel("lec-1", "lec-1", "hoc-1")).toBe("Lecturer");
    expect(actorLabel("hoc-1", "lec-1", "lec-1")).toBe("HOC");
  });

  it("no actor (auto-closed) is null", () => {
    expect(actorLabel(null, "lec-1", "lec-1")).toBeNull();
    expect(actorLabel(undefined, "lec-1", "lec-1")).toBeNull();
  });
});
