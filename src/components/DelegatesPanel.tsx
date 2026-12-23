import { useCallback, useEffect, useState } from "react";
import { Copy, ShieldCheck, UserPlus } from "lucide-react";
import {
  inviteDelegate,
  listCourseDelegates,
  renewDelegate,
  revokeDelegate,
  type CourseDelegateRow,
} from "../lib/delegates";
import {
  deriveDelegateStatus,
  isValidEmail,
  normalizeEmail,
} from "../lib/delegation";

type Props = {
  courseId: string;
  courseCode: string;
  notify: (message: string) => void;
};

function formatDate(value: string | null): string {
  if (!value) return "—";
  return new Date(value).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

/**
 * Lecturer-only panel for one owned course: invite a head of class, see
 * delegation status/expiry, copy the accept link, revoke or renew.
 * Rendered only for courses the signed-in lecturer owns; the server enforces
 * the same rule.
 */
export default function DelegatesPanel({ courseId, courseCode, notify }: Props) {
  const [delegates, setDelegates] = useState<CourseDelegateRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [expiresOn, setExpiresOn] = useState("");
  const [inviting, setInviting] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [acceptUrl, setAcceptUrl] = useState<string | null>(null);
  const [emailSent, setEmailSent] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      setDelegates(await listCourseDelegates(courseId));
    } catch (error) {
      setLoadError(
        error instanceof Error
          ? error.message
          : "Delegations could not be loaded.",
      );
    } finally {
      setLoading(false);
    }
  }, [courseId]);

  useEffect(() => {
    setAcceptUrl(null);
    void load();
  }, [load]);

  async function invite(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!isValidEmail(email)) {
      notify("Enter a valid email address for your HOC.");
      return;
    }
    if (name.trim().length < 2) {
      notify("Enter your HOC's full name.");
      return;
    }
    setInviting(true);
    try {
      const result = await inviteDelegate({
        courseId,
        email: normalizeEmail(email),
        name,
        expiresAt: expiresOn
          ? new Date(`${expiresOn}T23:59:59`).toISOString()
          : null,
      });
      setAcceptUrl(result.acceptUrl);
      setEmailSent(result.emailSent);
      setEmail("");
      setName("");
      setExpiresOn("");
      notify(
        result.emailSent
          ? "Invite emailed to your HOC. You can also share the link below."
          : "Invite created. Share the accept link below with your HOC.",
      );
      await load();
    } catch (error) {
      notify(error instanceof Error ? error.message : "The invite could not be created.");
    } finally {
      setInviting(false);
    }
  }

  async function revoke(delegate: CourseDelegateRow) {
    const label = delegate.invitee_name ?? delegate.invited_email;
    if (!window.confirm(`Revoke ${label}'s access to ${courseCode}? This takes effect immediately.`)) {
      return;
    }
    setBusyId(delegate.id);
    try {
      await revokeDelegate(delegate.id);
      notify("Delegation revoked. Access has ended.");
      await load();
    } catch (error) {
      notify(error instanceof Error ? error.message : "The delegation could not be revoked.");
    } finally {
      setBusyId(null);
    }
  }

  async function renew(delegate: CourseDelegateRow) {
    setBusyId(delegate.id);
    try {
      const { delegate: updated } = await renewDelegate(delegate.id);
      notify(`Delegation renewed until ${formatDate(updated.expires_at)}.`);
      await load();
    } catch (error) {
      notify(error instanceof Error ? error.message : "The delegation could not be renewed.");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className="panel delegates-panel">
      <div className="panel-heading">
        <div>
          <div className="section-kicker">HEAD OF CLASS</div>
          <h2>Delegates for {courseCode}</h2>
        </div>
        <span className="verified-label"><ShieldCheck size={15} /> This course only</span>
      </div>
      <p className="field-hint">
        Your head of class can create and activate sessions, show the QR code,
        and view and export this course's attendance. They cannot edit or
        delete the course, manage delegates, or see your other courses.
      </p>

      <form className="delegate-invite-form" onSubmit={invite}>
        <label>
          HOC full name
          <input
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Adaeze Okafor"
          />
        </label>
        <label>
          HOC email
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="hoc@example.com"
          />
        </label>
        <label>
          Access ends (optional)
          <input
            type="date"
            value={expiresOn}
            onChange={(e) => setExpiresOn(e.target.value)}
          />
        </label>
        <button className="primary-button" type="submit" disabled={inviting}>
          <UserPlus size={16} /> {inviting ? "Inviting..." : "Invite HOC"}
        </button>
      </form>
      <p className="field-hint">
        Without an end date, access lasts about one semester (5 months). The
        invite link itself expires after 7 days.
      </p>

      {acceptUrl && (
        <div className="delegate-accept-link" role="status">
          <span>
            <strong>{emailSent ? "Invite emailed." : "Email not sent."}</strong>{" "}
            Share this accept link with your HOC (it works once, for the
            invited email only):
            <small>{acceptUrl}</small>
          </span>
          <button
            type="button"
            className="outline-button"
            onClick={() => {
              void navigator.clipboard?.writeText(acceptUrl)
                .then(() => notify("Accept link copied"))
                .catch(() => notify("Copy failed. Long-press the link to copy it."));
            }}
          >
            <Copy size={15} /> Copy link
          </button>
        </div>
      )}

      {loading ? (
        <p className="field-hint">Loading delegations…</p>
      ) : loadError ? (
        <div className="workspace-load-error" role="alert">
          <span>{loadError}</span>
          <button className="outline-button" onClick={() => void load()}>Try again</button>
        </div>
      ) : delegates.length === 0 ? (
        <p className="field-hint">No head of class delegated for this course yet.</p>
      ) : (
        <div className="course-table-wrap">
          <table>
            <thead>
              <tr>
                <th>HOC</th>
                <th>STATUS</th>
                <th>ACCESS ENDS</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {delegates.map((delegate) => {
                const status = deriveDelegateStatus(delegate);
                return (
                  <tr key={delegate.id}>
                    <td>
                      <div className="session-table-title">
                        <strong>{delegate.invitee_name ?? "Head of class"}</strong>
                        <small>{delegate.invited_email}</small>
                      </div>
                    </td>
                    <td>
                      <span className={`status-tag delegate-${status}`}>{status}</span>
                      {status === "invited" && (
                        <small className="flag-note">
                          Invite expires {formatDate(delegate.invite_expires_at)}
                        </small>
                      )}
                    </td>
                    <td>{formatDate(delegate.expires_at)}</td>
                    <td>
                      {(status === "active" || status === "expired" || status === "revoked") &&
                        delegate.delegate_user_id && (
                          <button
                            className="text-button"
                            disabled={busyId === delegate.id}
                            onClick={() => void renew(delegate)}
                          >
                            Renew
                          </button>
                        )}
                      {(status === "invited" || status === "active") && (
                        <button
                          className="text-button"
                          disabled={busyId === delegate.id}
                          onClick={() => void revoke(delegate)}
                        >
                          Revoke
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
