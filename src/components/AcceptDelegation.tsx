import { useState } from "react";
import { CheckCircle2, QrCode, ShieldCheck } from "lucide-react";
import Auth from "./Auth";
import { supabase } from "../lib/supabase";
import { acceptDelegation } from "../lib/delegates";

type Props = {
  /** The signed-in user, if any (App keeps this current). */
  user: { id: string; email?: string | null } | null;
};

/**
 * /accept-delegation?token=… — where an invited head of class lands.
 *
 * Signed out: delegate signup / sign-in form (name + email + password, no
 * lecturer approval). Signed in: one Accept button. The server binds the
 * invite to the invited email, so accepting while signed in as someone else
 * fails with a clear message.
 */
export default function AcceptDelegation({ user }: Props) {
  const token = new URLSearchParams(window.location.search).get("token") ?? "";
  const [accepting, setAccepting] = useState(false);
  const [error, setError] = useState("");
  const [accepted, setAccepted] = useState(false);

  async function accept() {
    setAccepting(true);
    setError("");
    try {
      await acceptDelegation(token);
      setAccepted(true);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "This invite could not be accepted. Ask your lecturer for a new link.",
      );
    } finally {
      setAccepting(false);
    }
  }

  if (!token) {
    return (
      <main className="student-checkin">
        <section className="student-card">
          <h1>This invite link is incomplete</h1>
          <p>
            The link is missing its invite code. Open the exact link your
            lecturer sent you, or ask them to send it again.
          </p>
          <a className="primary-button" href="/">Go to ClassAttendance</a>
        </section>
      </main>
    );
  }

  if (!user) {
    return (
      <>
        <main className="student-checkin" style={{ paddingBottom: 0 }}>
          <section className="student-card" style={{ marginBottom: 16 }}>
            <div className="section-kicker">COURSE DELEGATION</div>
            <h1>You're invited to run attendance</h1>
            <p>
              Your lecturer has made you head of class for one course. Create
              your account — or sign in if you already have one — using the
              email address the invite was sent to, then accept the invite.
            </p>
          </section>
        </main>
        <Auth delegateMode initialMode="register" onAuthenticated={() => {}} />
      </>
    );
  }

  return (
    <main className="student-checkin">
      <header className="student-brand">
        <span className="brand-symbol"><QrCode size={20} /></span>
        <strong>class<span>attendance</span></strong>
      </header>
      <section className="student-card">
        {accepted ? (
          <>
            <div className="student-check-icon"><CheckCircle2 size={24} /></div>
            <div className="section-kicker">HEAD OF CLASS</div>
            <h1>You're in</h1>
            <p>
              The delegated course is now in your workspace. You can create
              sessions, activate them at the venue, and view and export that
              course's attendance. Tip: set a password in Settings so you can
              sign in again later.
            </p>
            <a className="primary-button student-submit" href="/">
              Open my workspace
            </a>
          </>
        ) : (
          <>
            <div className="student-check-icon"><ShieldCheck size={24} /></div>
            <div className="section-kicker">COURSE DELEGATION</div>
            <h1>Accept this delegation?</h1>
            <p>
              You're signed in as <strong>{user.email ?? "your account"}</strong>.
              Accepting gives you head-of-class access to one course: create
              and activate attendance sessions, show the QR code, and view and
              export its attendance list.
            </p>
            {error && <p className="student-error" role="alert">{error}</p>}
            <button
              className="primary-button student-submit"
              disabled={accepting}
              onClick={() => void accept()}
            >
              {accepting ? "Accepting..." : "Accept delegation"}
            </button>
            <p className="student-intro" style={{ textAlign: "center", marginTop: 18 }}>
              Wrong account?{" "}
              <button
                type="button"
                className="text-button"
                onClick={() => void supabase.auth.signOut()}
              >
                Sign out
              </button>{" "}
              and sign in with the invited email.
            </p>
          </>
        )}
      </section>
    </main>
  );
}
