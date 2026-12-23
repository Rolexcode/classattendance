import { useEffect, useState } from "react";
import { supabase } from "../lib/supabase";
import { Bell, LockKeyhole, LogOut, ShieldCheck, UserRound, Save, RefreshCw } from "lucide-react";

type Props = { user: any; onSignOut: () => void | Promise<void>; notify: (message: string) => void; isDelegateOnly?: boolean };
type LecturerProfile = {
  full_name: string;
  academic_title: string | null;
  institution_name: string;
  faculty: string;
  department: string;
  verification_status: string;
};
type ProfileForm = {
  full_name: string;
  academic_title: string;
  institution_name: string;
  faculty: string;
  department: string;
};

const emptyProfile: ProfileForm = {
  full_name: "",
  academic_title: "",
  institution_name: "",
  faculty: "",
  department: "",
};

export default function SettingsPage({ user, onSignOut, notify, isDelegateOnly = false }: Props) {
  const [profile, setProfile] = useState<ProfileForm>(emptyProfile);
  const [verificationStatus, setVerificationStatus] = useState("unknown");
  const [profileLoading, setProfileLoading] = useState(true);
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileError, setProfileError] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordSaving, setPasswordSaving] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [preferences, setPreferences] = useState(() => {
    try {
      const saved = localStorage.getItem("classattendance:notification-preferences");
      const parsed = saved ? JSON.parse(saved) : {};
      return {
        session: typeof parsed.session === "boolean" ? parsed.session : true,
        attendance: typeof parsed.attendance === "boolean" ? parsed.attendance : true,
        product: typeof parsed.product === "boolean" ? parsed.product : false,
      };
    } catch {
      return { session: true, attendance: true, product: false };
    }
  });

  async function loadProfile() {
    if (!user?.id) {
      setProfileError("Your account session is unavailable. Sign in again to load your profile.");
      setProfileLoading(false);
      return;
    }
    setProfileLoading(true);
    setProfileError("");
    try {
      const { data, error } = await supabase
        .from("lecturer_profiles")
        .select("full_name, academic_title, institution_name, faculty, department, verification_status")
        .eq("id", user.id)
        .single();
      if (error) throw error;
      if (!data) throw new Error("Your lecturer profile could not be found.");
      const row = data as LecturerProfile;
      setProfile({
        full_name: row.full_name ?? "",
        academic_title: row.academic_title ?? "",
        institution_name: row.institution_name ?? "",
        faculty: row.faculty ?? "",
        department: row.department ?? "",
      });
      setVerificationStatus(row.verification_status ?? "unknown");
    } catch (error) {
      console.error("Profile load failed:", error);
      setProfileError(error instanceof Error ? error.message : "We couldn't load your lecturer profile. Please try again.");
    } finally {
      setProfileLoading(false);
    }
  }

  useEffect(() => {
    // Delegates (heads of class) have no lecturer profile to load.
    if (isDelegateOnly) {
      setProfileLoading(false);
      return;
    }
    void loadProfile();
  }, [user?.id, isDelegateOnly]);

  function updatePreference(key: "session" | "attendance" | "product", checked: boolean) {
    const next = { ...preferences, [key]: checked };
    setPreferences(next);
    try {
      localStorage.setItem("classattendance:notification-preferences", JSON.stringify(next));
      notify("Notification preferences saved on this device");
    } catch (error) {
      console.error("Notification preference save failed:", error);
      notify("Could not save preferences on this device. Check your browser storage settings.");
    }
  }

  async function saveProfile(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!user?.id) return notify("Your session has expired. Sign in again before saving.");
    const cleaned = {
      full_name: profile.full_name.trim(),
      academic_title: profile.academic_title.trim() || null,
      institution_name: profile.institution_name.trim(),
      faculty: profile.faculty.trim(),
      department: profile.department.trim(),
    };
    if (!cleaned.full_name || !cleaned.institution_name || !cleaned.faculty || !cleaned.department) {
      return notify("Complete all required profile fields before saving.");
    }
    setProfileSaving(true);
    setProfileError("");
    try {
      const { data, error } = await supabase
        .from("lecturer_profiles")
        .update(cleaned)
        .eq("id", user.id)
        .select("full_name, academic_title, institution_name, faculty, department, verification_status")
        .single();
      if (error) throw error;
      if (!data) throw new Error("The profile update was not confirmed by the server.");
      const row = data as LecturerProfile;
      setProfile({
        full_name: row.full_name,
        academic_title: row.academic_title ?? "",
        institution_name: row.institution_name,
        faculty: row.faculty,
        department: row.department,
      });
      setVerificationStatus(row.verification_status);
      notify("Lecturer profile updated successfully.");
    } catch (error) {
      console.error("Profile update failed:", error);
      const message = error instanceof Error ? error.message : "Your profile could not be saved. Please try again.";
      setProfileError(message);
      notify(message);
    } finally {
      setProfileSaving(false);
    }
  }

  async function changePassword(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (password.length < 8) return notify("Use at least 8 characters for your new password.");
    if (password !== confirmPassword) return notify("The passwords do not match.");
    setPasswordSaving(true);
    try {
      const { error } = await supabase.auth.updateUser({ password });
      if (error) throw error;
      setPassword("");
      setConfirmPassword("");
      notify("Password updated successfully.");
    } catch (error) {
      console.error("Password update failed:", error);
      notify(error instanceof Error ? error.message : "Password could not be updated. Please try again.");
    } finally {
      setPasswordSaving(false);
    }
  }

  async function handleSignOut() {
    setSigningOut(true);
    try {
      await onSignOut();
    } catch (error) {
      console.error("Sign out failed:", error);
      notify("Sign out could not be completed. Please try again.");
      setSigningOut(false);
    }
  }

  return (
    <>
      <section className="welcome-row">
        <div><div className="date-line">WORKSPACE PREFERENCES</div><h1>Settings</h1><p>{isDelegateOnly ? "Manage your account security and notifications." : "Manage your lecturer profile, account security and notifications."}</p></div>
      </section>
      <div className="settings-layout">
        <section className="panel settings-panel profile-edit-panel">
          <div className="settings-heading"><span className="settings-icon"><UserRound size={18} /></span><div><h2>{isDelegateOnly ? "Head of class account" : "Lecturer profile"}</h2><p>{isDelegateOnly ? "You run attendance for your delegated course" : "Keep your academic details up to date"}</p></div></div>
          {isDelegateOnly ? (<>
          <div className="settings-detail"><span>Email address</span><strong>{user.email ?? "Not available"}</strong></div>
          <div className="settings-detail"><span>Account ID</span><strong className="settings-id">{user.id}</strong></div>
          <div className="settings-note"><ShieldCheck size={16} /> Your access covers only the course your lecturer delegated to you, until it expires or is revoked.</div>
          </>) : (<>
          <div className="profile-status-line"><span>Account review status</span><strong className={`profile-status ${verificationStatus}`}>{verificationStatus.replace("_", " ")}</strong></div>
          {profileLoading ? (
            <div className="settings-loading"><RefreshCw size={16} className="settings-spin" /> Loading your lecturer profile…</div>
          ) : profileError && !profile.full_name ? (
            <div className="settings-error" role="alert"><p>{profileError}</p><button type="button" className="outline-button" onClick={() => void loadProfile()}>Try again</button></div>
          ) : (
            <form className="settings-form profile-form" onSubmit={saveProfile}>
              <label>Full name<input required maxLength={120} value={profile.full_name} onChange={(e) => setProfile({ ...profile, full_name: e.target.value })} placeholder="Your full name" /></label>
              <label>Academic title <span className="optional-label">Optional</span><input maxLength={80} value={profile.academic_title} onChange={(e) => setProfile({ ...profile, academic_title: e.target.value })} placeholder="e.g. Dr., Prof., Mr." /></label>
              <label>Institution<input required maxLength={180} value={profile.institution_name} onChange={(e) => setProfile({ ...profile, institution_name: e.target.value })} placeholder="University or institution" /></label>
              <div className="form-row">
                <label>Faculty<input required maxLength={180} value={profile.faculty} onChange={(e) => setProfile({ ...profile, faculty: e.target.value })} placeholder="Faculty" /></label>
                <label>Department<input required maxLength={180} value={profile.department} onChange={(e) => setProfile({ ...profile, department: e.target.value })} placeholder="Department" /></label>
              </div>
              {profileError && <p className="settings-inline-error" role="alert">{profileError}</p>}
              <div className="settings-save-row"><span className="settings-footnote">Your approval status and administrator review details cannot be edited here.</span><button className="primary-button" disabled={profileSaving}>{profileSaving ? "Saving profile…" : <><Save size={15} /> Save profile</>}</button></div>
            </form>
          )}
          <div className="settings-detail"><span>Email address</span><strong>{user.email ?? "Not available"}</strong></div>
          <div className="settings-detail"><span>Account ID</span><strong className="settings-id">{user.id}</strong></div>
          <div className="settings-note"><ShieldCheck size={16} /> Your lecturer identity and approval status are managed by ClassAttendance administrators.</div>
          </>)}
        </section>
        <section className="panel settings-panel">
          <div className="settings-heading"><span className="settings-icon"><LockKeyhole size={18} /></span><div><h2>Security</h2><p>Keep your account protected</p></div></div>
          <form className="settings-form" onSubmit={changePassword}>
            <label>New password<input type="password" minLength={8} required autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="At least 8 characters" /></label>
            <label>Confirm new password<input type="password" minLength={8} required autoComplete="new-password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} placeholder="Enter the password again" /></label>
            <button className="primary-button" disabled={passwordSaving}>{passwordSaving ? "Updating…" : "Update password"}</button>
          </form>
        </section>
        <section className="panel settings-panel">
          <div className="settings-heading"><span className="settings-icon"><Bell size={18} /></span><div><h2>Notifications</h2><p>Choose which updates you want to receive</p></div></div>
          <div className="preference-row"><span><strong>Session updates</strong><small>Reminders and changes to attendance sessions</small></span><input aria-label="Session updates" type="checkbox" checked={preferences.session} onChange={(e) => updatePreference("session", e.target.checked)} /></div>
          <div className="preference-row"><span><strong>Attendance activity</strong><small>Updates when students check in</small></span><input aria-label="Attendance activity" type="checkbox" checked={preferences.attendance} onChange={(e) => updatePreference("attendance", e.target.checked)} /></div>
          <div className="preference-row"><span><strong>Product announcements</strong><small>New features and important platform news</small></span><input aria-label="Product announcements" type="checkbox" checked={preferences.product} onChange={(e) => updatePreference("product", e.target.checked)} /></div>
          <p className="settings-footnote">These preferences are saved on this device. Email and push delivery will be connected when notification services are enabled.</p>
        </section>
        <section className="panel settings-panel signout-panel">
          <div><h2>Sign out</h2><p>End your current ClassAttendance session on this device.</p></div>
          <button className="outline-button" disabled={signingOut} onClick={() => void handleSignOut()}><LogOut size={15} /> {signingOut ? "Signing out…" : "Sign out"}</button>
        </section>
      </div>
    </>
  );
}
