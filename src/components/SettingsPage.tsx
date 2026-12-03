import { useState } from "react";
import { supabase } from "../lib/supabase";
import { Bell, LockKeyhole, LogOut, ShieldCheck, UserRound } from "lucide-react";

type Props = { user: any; onSignOut: () => void; notify: (message: string) => void };

export default function SettingsPage({ user, onSignOut, notify }: Props) {
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [saving, setSaving] = useState(false);
  const [preferences, setPreferences] = useState(() => {
    try {
      const saved = localStorage.getItem("classattendance:notification-preferences");
      return saved ? JSON.parse(saved) : { session: true, attendance: true, product: false };
    } catch {
      return { session: true, attendance: true, product: false };
    }
  });

  function updatePreference(key: "session" | "attendance" | "product", checked: boolean) {
    const next = { ...preferences, [key]: checked };
    setPreferences(next);
    localStorage.setItem("classattendance:notification-preferences", JSON.stringify(next));
    notify("Notification preferences saved on this device");
  }

  async function changePassword(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (password.length < 8) return notify("Use at least 8 characters for your new password.");
    if (password !== confirmPassword) return notify("The passwords do not match.");
    setSaving(true);
    const { error } = await supabase.auth.updateUser({ password });
    setSaving(false);
    if (error) return notify(error.message);
    setPassword("");
    setConfirmPassword("");
    notify("Password updated successfully");
  }

  return (
    <>
      <section className="welcome-row">
        <div><div className="date-line">WORKSPACE PREFERENCES</div><h1>Settings</h1><p>Manage your lecturer account, security and notifications.</p></div>
      </section>
      <div className="settings-layout">
        <section className="panel settings-panel">
          <div className="settings-heading"><span className="settings-icon"><UserRound size={18} /></span><div><h2>Account information</h2><p>Your signed-in lecturer account</p></div></div>
          <div className="settings-detail"><span>Email address</span><strong>{user.email ?? "Not available"}</strong></div>
          <div className="settings-detail"><span>Account ID</span><strong className="settings-id">{user.id}</strong></div>
          <div className="settings-note"><ShieldCheck size={16} /> Your lecturer identity and approval status are managed by ClassAttendance administrators.</div>
        </section>
        <section className="panel settings-panel">
          <div className="settings-heading"><span className="settings-icon"><LockKeyhole size={18} /></span><div><h2>Security</h2><p>Keep your account protected</p></div></div>
          <form className="settings-form" onSubmit={changePassword}>
            <label>New password<input type="password" minLength={8} required value={password} onChange={(e) => setPassword(e.target.value)} placeholder="At least 8 characters" /></label>
            <label>Confirm new password<input type="password" minLength={8} required value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} placeholder="Enter the password again" /></label>
            <button className="primary-button" disabled={saving}>{saving ? "Updating..." : "Update password"}</button>
          </form>
        </section>
        <section className="panel settings-panel">
          <div className="settings-heading"><span className="settings-icon"><Bell size={18} /></span><div><h2>Notifications</h2><p>Choose which updates you want to receive</p></div></div>
          <div className="preference-row"><span><strong>Session updates</strong><small>Reminders and changes to attendance sessions</small></span><input aria-label="Session updates" type="checkbox" checked={!!preferences.session} onChange={(e) => updatePreference("session", e.target.checked)} /></div>
          <div className="preference-row"><span><strong>Attendance activity</strong><small>Updates when students check in</small></span><input aria-label="Attendance activity" type="checkbox" checked={!!preferences.attendance} onChange={(e) => updatePreference("attendance", e.target.checked)} /></div>
          <div className="preference-row"><span><strong>Product announcements</strong><small>New features and important platform news</small></span><input aria-label="Product announcements" type="checkbox" checked={!!preferences.product} onChange={(e) => updatePreference("product", e.target.checked)} /></div>
          <p className="settings-footnote">These preferences are saved on this device. Email and push delivery will be connected when notification services are enabled.</p>
        </section>
        <section className="panel settings-panel signout-panel">
          <div><h2>Sign out</h2><p>End your current ClassAttendance session on this device.</p></div>
          <button className="outline-button" onClick={onSignOut}><LogOut size={15} /> Sign out</button>
        </section>
      </div>
    </>
  );
}
