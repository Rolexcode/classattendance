import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase } from "../lib/supabase";
import { ArrowLeft, Check, RefreshCw, Search, ShieldAlert, ShieldCheck, UserRound, X } from "lucide-react";

type Application = {
  id: string;
  full_name?: string | null;
  academic_title?: string | null;
  institution?: string | null;
  institution_name?: string | null;
  faculty?: string | null;
  department?: string | null;
  verification_status?: string | null;
  email?: string | null;
  created_at?: string | null;
  [key: string]: unknown;
};

function messageFrom(error: unknown, fallback: string) {
  if (error && typeof error === "object" && "message" in error && typeof error.message === "string") return error.message;
  return fallback;
}

export default function AdminPage() {
  const [applications, setApplications] = useState<Application[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");

  const loadApplications = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const { data, error: invokeError } = await supabase.functions.invoke("admin-review", { body: { action: "list" } });
      if (invokeError) throw invokeError;
      if (data?.error) throw new Error(data.error);
      if (!Array.isArray(data?.applications)) throw new Error("The server returned an unexpected response.");
      setApplications(data.applications);
    } catch (err) {
      setError(messageFrom(err, "Applications could not be loaded. Check your connection and try again."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void loadApplications(); }, [loadApplications]);

  const filtered = useMemo(() => applications.filter((item) => {
    const status = item.verification_status ?? "pending";
    const text = [item.full_name, item.email, item.institution, item.institution_name, item.faculty, item.department, item.id].join(" ").toLowerCase();
    return (filter === "all" || status === filter) && text.includes(search.toLowerCase());
  }), [applications, filter, search]);

  async function signOut() {
    setError("");
    try {
      const { error: signOutError } = await supabase.auth.signOut();
      if (signOutError) throw signOutError;
      window.location.href = "/";
    } catch (err) {
      setError(messageFrom(err, "Sign out failed. Please try again."));
    }
  }

  async function review(item: Application, status: "approved" | "rejected" | "suspended") {
    const label = status === "approved" ? "approve" : status === "rejected" ? "reject" : "suspend";
    if (!window.confirm(`Are you sure you want to ${label} ${item.full_name || "this lecturer"}?`)) return;
    setBusyId(item.id);
    setError("");
    setNotice("");
    try {
      const { data, error: invokeError } = await supabase.functions.invoke("admin-review", {
        body: { action: "review", lecturerId: item.id, status },
      });
      if (invokeError) throw invokeError;
      if (data?.error) throw new Error(data.error);
      if (!data?.lecturer?.id) throw new Error("The server did not confirm the status update.");
      setApplications((current) => current.map((entry) => entry.id === item.id ? { ...entry, verification_status: data.lecturer.verification_status } : entry));
      setNotice(`${item.full_name || "Lecturer"} was ${label}d successfully.`);
    } catch (err) {
      setError(messageFrom(err, "The review action failed. No change was confirmed."));
    } finally {
      setBusyId("");
    }
  }

  return (
    <main className="admin-shell">
      <header className="admin-topbar">
        <a href="/" className="admin-brand"><span className="brand-symbol"><ShieldCheck size={19} /></span> class<span>attendance</span> <small>ADMIN</small></a>
        <div><button className="outline-button" onClick={() => { window.location.href = "/"; }}><ArrowLeft size={15} /> Lecturer workspace</button><button className="outline-button" onClick={() => void signOut()}>Sign out</button></div>
      </header>
      <section className="admin-content">
        <div className="admin-heading"><div><div className="section-kicker">PLATFORM ADMINISTRATION</div><h1>Lecturer applications</h1><p>Review lecturer registrations and manage access to the workspace.</p></div><button className="outline-button" onClick={() => void loadApplications()} disabled={loading}><RefreshCw size={15} /> Refresh</button></div>
        <div className="admin-stats">
          <article><span>Total applications</span><strong>{applications.length}</strong></article>
          <article><span>Pending review</span><strong>{applications.filter((a) => (a.verification_status ?? "pending") === "pending").length}</strong></article>
          <article><span>Approved</span><strong>{applications.filter((a) => a.verification_status === "approved").length}</strong></article>
          <article><span>Rejected / suspended</span><strong>{applications.filter((a) => ["rejected", "suspended"].includes(a.verification_status ?? "")).length}</strong></article>
        </div>
        <section className="panel admin-table-panel">
          <div className="admin-toolbar"><div className="search-box"><Search size={16} /><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name, email, institution..." /></div><select value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter by status"><option value="all">All statuses</option><option value="pending">Pending</option><option value="approved">Approved</option><option value="rejected">Rejected</option><option value="suspended">Suspended</option></select></div>
          {notice && <div className="admin-notice"><Check size={16} />{notice}<button onClick={() => setNotice("")} aria-label="Dismiss notice"><X size={14} /></button></div>}
          {error && <div className="admin-error" role="alert"><ShieldAlert size={17} /><span>{error}</span><button onClick={() => void loadApplications()}>Retry</button></div>}
          {loading ? <div className="admin-empty"><RefreshCw className="spin" size={22} /><p>Loading lecturer applications…</p></div> :
            filtered.length === 0 ? <div className="admin-empty"><UserRound size={24} /><h2>No applications found</h2><p>{applications.length ? "Try changing your search or status filter." : "New lecturer registrations will appear here."}</p></div> :
            <div className="admin-table-wrap"><table><thead><tr><th>LECTURER</th><th>INSTITUTION</th><th>FACULTY / DEPARTMENT</th><th>SUBMITTED</th><th>STATUS</th><th>ACTIONS</th></tr></thead><tbody>
              {filtered.map((item) => {
                const status = item.verification_status ?? "pending";
                const busy = busyId === item.id;
                return <tr key={item.id}>
                  <td><strong>{item.academic_title ? item.academic_title + " " : ""}{item.full_name || "Name not provided"}</strong><small>{item.email ?? "Email not available"}</small><small>{item.id}</small></td>
                  <td>{String(item.institution ?? item.institution_name ?? "Not provided")}</td>
                  <td>{String(item.faculty ?? "—")}<small>{String(item.department ?? "Department not provided")}</small></td>
                  <td>{item.created_at ? new Date(item.created_at).toLocaleDateString() : "—"}</td>
                  <td><span className={`admin-status ${status}`}>{status}</span></td>
                  <td><div className="admin-actions">
                    {status !== "approved" && <button disabled={busy} className="admin-approve" onClick={() => void review(item, "approved")}>{busy ? "Saving…" : "Approve"}</button>}
                    {status !== "rejected" && <button disabled={busy} className="admin-reject" onClick={() => void review(item, "rejected")}>Reject</button>}
                    {status !== "suspended" && status === "approved" && <button disabled={busy} className="admin-suspend" onClick={() => void review(item, "suspended")}>Suspend</button>}
                  </div></td>
                </tr>;
              })}
            </tbody></table></div>
          }
        </section>
        <p className="admin-security-note"><ShieldCheck size={15} /> Admin actions are authorized by the server. Being signed in alone does not grant admin access.</p>
      </section>
    </main>
  );
}
