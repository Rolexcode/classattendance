
import { useState } from "react";
import { supabase } from "../lib/supabase";
import { QrCode, User, ArrowRight } from "lucide-react";

type AuthProps = {
  onAuthenticated: () => void;
  /**
   * Delegate (head of class) mode: name + email + password only, no
   * institution/faculty/department and no lecturer approval queue. Used on
   * the accept-delegation page.
   */
  delegateMode?: boolean;
  initialEmail?: string;
  initialMode?: "login" | "register";
};

export default function Auth({
  onAuthenticated,
  delegateMode = false,
  initialEmail = "",
  initialMode = "login",
}: AuthProps) {
  const [mode, setMode] = useState<"login" | "register">(initialMode);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");

  const [email, setEmail] = useState(initialEmail);
  const [password, setPassword] = useState("");
  const [fullName, setFullName] = useState("");
  const [academicTitle, setAcademicTitle] = useState("");
  const [institution, setInstitution] = useState("");
  const [faculty, setFaculty] = useState("");
  const [department, setDepartment] = useState("");

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoading(true);
    setMessage("");

    try {
      if (mode === "register") {
        const { data, error } = await supabase.auth.signUp({
          email,
          password,
          options: {
            // Come back to the invite link after email confirmation so the
            // token is not lost.
            ...(delegateMode ? { emailRedirectTo: window.location.href } : {}),
            // account_type only picks the profile row; course access comes
            // from accepting a delegation invite, never from this metadata.
            data: delegateMode
              ? { full_name: fullName, account_type: "delegate" }
              : {
                  full_name: fullName,
                  academic_title: academicTitle,
                  institution_name: institution,
                  faculty,
                  department,
                },
          },
        });

        if (error) throw error;

        if (data.session) {
          onAuthenticated();
        } else {
          setMessage("Registration received. Check your email to verify your account before signing in.");
          setMode("login");
        }
      } else {
        const { data, error } = await supabase.auth.signInWithPassword({
          email,
          password,
        });

        if (error) throw error;

        if (data.session) onAuthenticated();
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Something went wrong.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="student-checkin">
      <header className="student-brand">
        <span className="brand-symbol"><QrCode size={20} /></span>
        <strong>class<span>attendance</span></strong>
      </header>

      <section className="student-card">
        <div className="student-check-icon"><User size={24} /></div>
        <div className="section-kicker">
          {delegateMode ? "HEAD OF CLASS" : "LECTURER WORKSPACE"}
        </div>
        <h1>{mode === "login" ? "Welcome back" : "Create your account"}</h1>
        <p className="student-intro">
          {delegateMode
            ? mode === "login"
              ? "Sign in with the email your lecturer invited."
              : "Create your head-of-class account with the email your lecturer invited. No approval wait."
            : mode === "login"
              ? "Sign in to manage your courses and attendance."
              : "Register as a lecturer to get started."}
        </p>

        <form className="student-form" onSubmit={handleSubmit}>
          {mode === "register" && (
            <>
              <label>Full name
                <input required value={fullName} onChange={(e) => setFullName(e.target.value)} placeholder="Your full name" />
              </label>
              {!delegateMode && (<>
              <label>Academic title (optional)
                <input value={academicTitle} onChange={(e) => setAcademicTitle(e.target.value)} placeholder="e.g. Dr., Prof." />
              </label>
              <label>Institution
                <input required value={institution} onChange={(e) => setInstitution(e.target.value)} placeholder="University or institution" />
              </label>
              <label>Faculty
                <input required value={faculty} onChange={(e) => setFaculty(e.target.value)} placeholder="Your faculty" />
              </label>
              <label>Department
                <input required value={department} onChange={(e) => setDepartment(e.target.value)} placeholder="Your department" />
              </label>
              </>)}
            </>
          )}

          <label>Email address
            <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@institution.edu" />
          </label>

          <label>Password
            <input type="password" required minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} placeholder="At least 8 characters" />
          </label>

          {message && <p className="student-error" role="alert">{message}</p>}

          <button className="primary-button student-submit" disabled={loading}>
            {loading ? "Please wait..." : mode === "login" ? "Sign in" : "Create account"}
            <ArrowRight size={16} />
          </button>
        </form>

        <p className="student-intro" style={{ textAlign: "center", marginTop: 22 }}>
          {mode === "login"
            ? delegateMode ? "New head of class?" : "New lecturer?"
            : "Already registered?"}{" "}
          <button
            type="button"
            className="text-button"
            onClick={() => {
              setMode(mode === "login" ? "register" : "login");
              setMessage("");
            }}
          >
            {mode === "login" ? "Create an account" : "Sign in"}
          </button>
        </p>
      </section>
    </main>
  );
}
