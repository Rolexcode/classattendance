import { lazy, Suspense, useEffect, useMemo, useState } from "react";

const Auth = lazy(() => import("./components/Auth"));
const SettingsPage = lazy(() => import("./components/SettingsPage"));
const NotificationsPage = lazy(() => import("./components/NotificationsPage"));
const AdminPage = lazy(() => import("./components/AdminPage"));
const SessionAttendanceList = lazy(() => import("./components/SessionAttendanceList"));
const AcceptDelegation = lazy(() => import("./components/AcceptDelegation"));
const DelegatesPanel = lazy(() => import("./components/DelegatesPanel"));
const RosterPanel = lazy(() => import("./components/RosterPanel"));

function DeferredScreen({ children }: { children: React.ReactNode }) {
  return <Suspense fallback={<main className="student-checkin"><p>Loading…</p></main>}>{children}</Suspense>;
}
import { supabase } from "./lib/supabase";
import { getBestLocation } from "./lib/location";
import { createLecturerCourse, listAccessibleCourses, type CourseRow } from "./lib/courses";
import { getAccountContext, type AccountContext } from "./lib/delegates";
import { actorLabel } from "./lib/delegation";
import {
  activateAttendanceSession,
  closeAttendanceSession,
  createAttendanceSession,
  expireStaleSessions,
  getAttendanceCounts,
  listLecturerSessions,
  listRecentAttendance,
  rotateAttendanceQr,
  type AttendanceRecordRow,
  type AttendanceSessionRow,
} from "./lib/attendance";
import {
  Activity, ArrowUpRight, Bell, BookOpen, CalendarDays,
  Check, ChevronDown, ChevronRight, CircleHelp, Clock3,
  Copy, Download, FileSpreadsheet, Filter,
  LayoutDashboard, MapPin, MoreHorizontal, Plus, QrCode, Search, Settings,
  ShieldCheck, Users, X, Zap
} from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import "./lecturer.css";

type VisibleDiagnostic = {
  operation: string;
  message: string;
  code?: string;
  details?: string;
  hint?: string;
  online: boolean;
  timestamp: string;
};

type Course = {
  id: string;
  code: string;
  title: string;
  level: string;
  students: number;
  color: string;
  /** The lecturer who owns the course. */
  ownerId: string;
  /** True when this course was delegated to the signed-in user (HOC). */
  isDelegated: boolean;
};

type AttendanceSession = {
  id: string;
  courseId: string;
  date: string;
  time: string;
  status: "Active" | "Scheduled" | "Completed" | "Expired";
  present: number;
  flagged: number;
  radius: number;
  scheduledStart: string;
  scheduledEnd: string;
  anchorAccuracy: number | null;
  qrToken?: string;
  createdBy: string | null;
  activatedBy: string | null;
  closedBy: string | null;
};

const courseColors = ["blue", "violet", "orange"];

function mapCourse(row: CourseRow, index: number, currentUserId?: string): Course {
  return {
    id: row.id,
    code: row.course_code,
    title: row.title,
    level: row.level ?? "Level not set",
    students: row.expected_students ?? 0,
    color: courseColors[index % courseColors.length],
    ownerId: row.lecturer_id,
    isDelegated: Boolean(currentUserId) && row.lecturer_id !== currentUserId,
  };
}

function mapSession(row: AttendanceSessionRow): AttendanceSession {
  const start = new Date(row.scheduled_start);
  return {
    id: row.id,
    courseId: row.course_id,
    date: start.toLocaleDateString(),
    time: start.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }),
    status: row.status === "active"
      ? (new Date(row.scheduled_end).getTime() <= Date.now() ? "Completed" : "Active")
      : row.status === "scheduled"
        ? (new Date(row.scheduled_end).getTime() <= Date.now() ? "Expired" : "Scheduled")
        : row.status === "expired" ? "Expired" : "Completed",
    present: 0,
    flagged: 0,
    radius: row.allowed_radius_m,
    scheduledStart: row.scheduled_start,
    scheduledEnd: row.scheduled_end,
    anchorAccuracy: typeof row.lecturer_accuracy_m === "number" ? row.lecturer_accuracy_m : null,
    createdBy: row.created_by ?? null,
    activatedBy: row.activated_by ?? null,
    closedBy: row.closed_by ?? null,
  };
}

function anchorQuality(accuracyM: number): { label: string; tone: "good" | "ok" | "weak" } {
  if (accuracyM <= 15) return { label: "Good", tone: "good" };
  if (accuracyM <= 30) return { label: "Okay", tone: "ok" };
  return { label: "Rough", tone: "weak" };
}

function localDateValue(date = new Date()): string {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

function localTimeValue(date = new Date()): string {
  return date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
}

// The QR token is kept on this device so the lecturer can show it again after
// closing the tab. It is removed as soon as the session has ended.
const qrStorageKey = (sessionId: string) => `classattendance:qr:${sessionId}`;
function readQr(sessionId: string): string | null {
  try { return localStorage.getItem(qrStorageKey(sessionId)); } catch { return null; }
}
function saveQr(sessionId: string, token: string) {
  try { localStorage.setItem(qrStorageKey(sessionId), token); } catch { /* storage unavailable */ }
}
function forgetQr(sessionId: string) {
  try { localStorage.removeItem(qrStorageKey(sessionId)); } catch { /* storage unavailable */ }
}

function App() {
  const [authLoading, setAuthLoading] = useState(true);
  const [user, setUser] = useState<any>(null);
  const [approvalStatus, setApprovalStatus] = useState<string | null>(null);
  const [account, setAccount] = useState<AccountContext | null>(null);

  useEffect(() => {
    let mounted = true;

    async function checkUser(session: any) {
      if (!session) {
        if (mounted) {
          setUser(null);
          setApprovalStatus(null);
          setAccount(null);
          setAuthLoading(false);
        }
        return;
      }

      if (mounted) setUser(session.user);

      try {
        // Who is this: approved/pending lecturer, delegate (HOC), or both?
        const context = await getAccountContext(session.user.id);
        if (!mounted) return;
        setAccount(context);
        setApprovalStatus(
          context.hasLecturerProfile ? context.approvalStatus : null,
        );
      } catch (error) {
        console.error("Account check failed:", error);
        if (mounted) setApprovalStatus("error");
      } finally {
        if (mounted) setAuthLoading(false);
      }
    }

    supabase.auth.getSession()
      .then(({ data, error }) => {
        if (error) throw error;
        return checkUser(data.session);
      })
      .catch((error) => {
        console.error("Session restore failed:", error);
        if (mounted) {
          setUser(null);
          setApprovalStatus(null);
          setAccount(null);
          setAuthLoading(false);
        }
      });

    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      (_event, session) => {
        setTimeout(() => {
          void checkUser(session);
        }, 0);
      }
    );

    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, []);
  const [activeNav, setActiveNav] = useState("Overview");
  const [courses, setCourses] = useState<Course[]>([]);
  const [sessions, setSessions] = useState<AttendanceSession[]>([]);
  const [attendanceRecords, setAttendanceRecords] = useState<AttendanceRecordRow[]>([]);
  const [totalCheckIns, setTotalCheckIns] = useState(0);
  const [listSession, setListSession] = useState<AttendanceSession | null>(null);
  const [showCourseModal, setShowCourseModal] = useState(false);
  const [showSessionModal, setShowSessionModal] = useState(false);
  const [showQrModal, setShowQrModal] = useState(false);
  const [selectedCourse, setSelectedCourse] = useState<Course | null>(null);
  const [selectedSession, setSelectedSession] = useState<AttendanceSession | null>(null);
  const [qrToken, setQrToken] = useState<string | null>(null);
  const [courseCode, setCourseCode] = useState("");
  const [courseTitle, setCourseTitle] = useState("");
  const [courseLevel, setCourseLevel] = useState("300 Level");
  const [courseCount, setCourseCount] = useState("100");
  const [courseFormError, setCourseFormError] = useState("");
  const [sessionRadius, setSessionRadius] = useState("50");
  const [customSessionRadius, setCustomSessionRadius] = useState("150");
  const [sessionDate, setSessionDate] = useState(localDateValue());
  const [sessionTime, setSessionTime] = useState(localTimeValue());
  const [sessionDuration, setSessionDuration] = useState("120");
  const [search, setSearch] = useState("");
  const [toast, setToast] = useState("");
  const [diagnostic, setDiagnostic] = useState<VisibleDiagnostic | null>(null);
  const [activating, setActivating] = useState(false);
  const [activationAccuracy, setActivationAccuracy] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [dataLoading, setDataLoading] = useState(false);
  const [workspaceError, setWorkspaceError] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);

  const isApprovedLecturer = approvalStatus === "approved";
  const isDelegateOnly = account?.isDelegateOnly ?? false;
  const canUseWorkspace = account?.canUseWorkspace ?? isApprovedLecturer;
  const workspaceRoleLabel = isDelegateOnly ? "Head of class" : "Lecturer";
  const totalStudents = courses.reduce((sum, course) => sum + course.students, 0);
  const currentSession = sessions.find((session) => session.status === "Active");
  const qrSessionLive = selectedSession ? (selectedSession.status === "Scheduled" || selectedSession.status === "Active") : false;
  const filteredCourses = useMemo(
    () => courses.filter((course) => `${course.code} ${course.title}`.toLowerCase().includes(search.toLowerCase())),
    [courses, search],
  );

  useEffect(() => {
    if (!user || !canUseWorkspace) return;
    let cancelled = false;
    setDataLoading(true);
    setWorkspaceError("");
    Promise.all([listAccessibleCourses(), expireStaleSessions().then(() => listLecturerSessions()), getAttendanceCounts(), listRecentAttendance(10)])
      .then(([courseRows, sessionRows, counts, recent]) => {
        if (cancelled) return;
        const mappedCourses = courseRows.map((row, index) => mapCourse(row, index, user.id));
        setCourses(mappedCourses);
        setSelectedCourse((current) => current
          ? mappedCourses.find((course) => course.id === current.id) ?? mappedCourses[0] ?? null
          : mappedCourses[0] ?? null);
        setSessions(sessionRows.map((row) => ({
          ...mapSession(row),
          present: counts.get(row.id)?.present ?? 0,
          flagged: counts.get(row.id)?.flagged ?? 0,
        })));
        for (const row of sessionRows) {
          if (row.status === "closed" || row.status === "expired" || new Date(row.scheduled_end).getTime() <= Date.now()) forgetQr(row.id);
        }
        setTotalCheckIns(Array.from(counts.values()).reduce((sum, value) => sum + value.present, 0));
        setAttendanceRecords(recent);
      })
      .catch((error) => {
        if (!cancelled) setWorkspaceError(error instanceof Error ? error.message : "Could not load your workspace.");
      })
      .finally(() => { if (!cancelled) setDataLoading(false); });
    return () => { cancelled = true; };
  }, [user, canUseWorkspace, refreshKey]);

  useEffect(() => {
    if (!selectedCourse && courses.length > 0) setSelectedCourse(courses[0]);
  }, [courses, selectedCourse]);

  // While a session is live, keep its check-in count current without reloading
  // everything else.
  const hasLiveSession = sessions.some((session) => session.status === "Active");
  useEffect(() => {
    if (!hasLiveSession) return;
    let stopped = false;
    const refresh = () => {
      if (document.visibilityState !== "visible") return;
      getAttendanceCounts()
        .then((counts) => {
          if (stopped) return;
          setSessions((items) => items.map((item) => ({
            ...item,
            present: counts.get(item.id)?.present ?? item.present,
            flagged: counts.get(item.id)?.flagged ?? item.flagged,
          })));
          setTotalCheckIns(Array.from(counts.values()).reduce((sum, value) => sum + value.present, 0));
        })
        .catch(() => undefined);
    };
    const timer = window.setInterval(refresh, 15000);
    return () => { stopped = true; window.clearInterval(timer); };
  }, [hasLiveSession]);

  function notify(message: string) {
    setToast(message);
    window.setTimeout(() => setToast(""), 2600);
  }

  // "Created by You · Activated by HOC · Closed by Lecturer" for a session.
  function sessionAuditLine(session: AttendanceSession): string | null {
    const course = courses.find((c) => c.id === session.courseId);
    const parts: string[] = [];
    const created = actorLabel(session.createdBy, course?.ownerId, user?.id);
    const activated = actorLabel(session.activatedBy, course?.ownerId, user?.id);
    const closed = actorLabel(session.closedBy, course?.ownerId, user?.id);
    if (created) parts.push(`Created by ${created}`);
    if (activated) parts.push(`Activated by ${activated}`);
    if (closed) parts.push(`Closed by ${closed}`);
    return parts.length ? parts.join(" · ") : null;
  }

  async function createCourse(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setCourseFormError("");
    const normalizedCode = courseCode.replace(/\s+/g, "").toLowerCase();
    const existing = courses.find((item) => item.code.replace(/\s+/g, "").toLowerCase() === normalizedCode);
    if (existing) {
      setCourseFormError(`You already have ${existing.code} (${existing.title}). Use "Create session" on that course instead of adding it again.`);
      return;
    }
    setSaving(true);
    try {
      const row = await createLecturerCourse({
        title: courseTitle,
        course_code: courseCode,
        level: courseLevel,
        expected_students: courseCount.trim() ? Number(courseCount) : null,
      });
      const course = mapCourse(row, courses.length, user?.id);
      setCourses((items) => [course, ...items]);
      setSelectedCourse(course);
      setCourseCode("");
      setCourseTitle("");
      setCourseCount("100");
      setShowCourseModal(false);
      setActiveNav("Courses");
      notify("Course saved to your workspace");
    } catch (error) {
      console.error("Course creation failed:", error);
      const value = error && typeof error === "object" ? error as Record<string, unknown> : {};
      if (value.code === "23505") {
        setCourseFormError("You already have a course with this code. Use \"Create session\" on it instead of adding it again.");
        return;
      }
      const message = typeof value.message === "string" ? value.message : error instanceof Error ? error.message : "The request failed without a readable error message.";
      setDiagnostic({
        operation: "Create course", message,
        code: typeof value.code === "string" ? value.code : undefined,
        details: typeof value.details === "string" ? value.details : undefined,
        hint: typeof value.hint === "string" ? value.hint : undefined,
        online: navigator.onLine, timestamp: new Date().toISOString(),
      });
      notify("Course creation failed. See the error report below.");
    } finally {
      setSaving(false);
    }
  }

  async function createSession(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedCourse) {
      notify("Create a course before preparing attendance.");
      return;
    }
    setSaving(true);
    try {
      const start = new Date(`${sessionDate}T${sessionTime}`);
      if (!Number.isFinite(start.getTime())) throw new Error("Choose a valid lecture date and time.");
      const result = await createAttendanceSession({
        courseId: selectedCourse.id,
        scheduledStart: start.toISOString(),
        durationMinutes: Number(sessionDuration),
        allowedRadiusM: Number(sessionRadius === "custom" ? customSessionRadius : sessionRadius),
      });
      const session = { ...mapSession(result.session), qrToken: result.token };
      saveQr(session.id, result.token);
      setSessions((items) => [session, ...items]);
      setShowSessionModal(false);
      setActiveNav("Attendance");
      setSelectedSession(session);
      setQrToken(result.token);
      setShowQrModal(true);
      notify("Session created. Share the QR, then tap Activate location when you reach the venue.");
    } catch (error) {
      const value = error && typeof error === "object" ? error as Record<string, unknown> : {};
      setDiagnostic({
        operation: "Create attendance session",
        message: typeof value.message === "string" ? value.message : error instanceof Error ? error.message : "The request failed without a readable error message.",
        code: typeof value.code === "string" ? value.code : undefined,
        details: typeof value.details === "string" ? value.details : undefined,
        hint: typeof value.hint === "string" ? value.hint : undefined,
        online: navigator.onLine, timestamp: new Date().toISOString(),
      });
      notify("Session creation failed. See the error report below.");
    } finally {
      setSaving(false);
    }
  }

  async function openSessionQr(session: AttendanceSession) {
    setSelectedSession(session);
    setQrToken(null);
    setShowQrModal(true);
    const token = session.qrToken ?? readQr(session.id);
    if (token) setQrToken(token);
  }

  async function replaceSessionQr() {
    if (!selectedSession) return;
    const confirmed = window.confirm("Generate a replacement QR? This invalidates every previously printed or shared QR for this session.");
    if (!confirmed) return;
    try {
      const result = await rotateAttendanceQr(selectedSession.id);
      saveQr(selectedSession.id, result.token);
      const updated = { ...selectedSession, qrToken: result.token };
      setSelectedSession(updated);
      setSessions((items) => items.map((item) => item.id === updated.id ? updated : item));
      setQrToken(result.token);
      notify("Replacement QR generated. Share or print this new code.");
    } catch (error) {
      notify(error instanceof Error ? error.message : "Replacement QR could not be generated.");
    }
  }

  async function exportQrImage(share: boolean) {
    const svg = document.querySelector(".qr-preview svg");
    if (!(svg instanceof SVGSVGElement) || !qrToken) {
      notify("QR image is not available on this device.");
      return;
    }
    const serialized = new XMLSerializer().serializeToString(svg);
    const svgBlob = new Blob([serialized], { type: "image/svg+xml;charset=utf-8" });
    const objectUrl = URL.createObjectURL(svgBlob);
    try {
      const image = new Image();
      await new Promise<void>((resolve, reject) => {
        image.onload = () => resolve();
        image.onerror = () => reject(new Error("QR image could not be prepared."));
        image.src = objectUrl;
      });
      const canvas = document.createElement("canvas");
      canvas.width = 760;
      canvas.height = 760;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Image export is not supported by this browser.");
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 80, 80, 600, 600);
      const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((value) => value ? resolve(value) : reject(new Error("PNG export failed.")), "image/png"));
      const file = new File([blob], `attendance-qr-${selectedSession?.id.slice(0, 8)}.png`, { type: "image/png" });
      if (share && navigator.share && (!navigator.canShare || navigator.canShare({ files: [file] }))) {
        await navigator.share({ files: [file], title: "Attendance QR code" });
      } else {
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = file.name;
        link.click();
        URL.revokeObjectURL(url);
        if (share) notify("Image downloaded. Attach it to your WhatsApp message.");
      }
    } catch (error) {
      notify(error instanceof Error ? error.message : "QR image export failed.");
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  }

  async function activateSession(recapture = false) {
    if (!selectedSession) return;
    setActivating(true);
    try {
      if (!navigator.geolocation) throw new Error("Location is not supported by this browser.");
      const position = await getBestLocation({
        durationMs: 20000,
        targetAccuracyM: 25,
        onProgress: (fix) => setActivationAccuracy(Math.round(fix.coords.accuracy)),
      });
      await activateAttendanceSession(selectedSession.id, {
        latitude: position.coords.latitude,
        longitude: position.coords.longitude,
        accuracyM: position.coords.accuracy,
      }, { recapture });
      const accuracy = Math.round(position.coords.accuracy);
      const updated = { ...selectedSession, status: "Active" as const, anchorAccuracy: position.coords.accuracy, activatedBy: user?.id ?? selectedSession.activatedBy };
      setSessions((items) => items.map((item) => item.id === selectedSession.id ? updated : item));
      setSelectedSession(updated);
      notify(`${recapture ? "Location updated" : "Attendance is open"}. Your location is accurate to about ${accuracy} m (${anchorQuality(accuracy).label.toLowerCase()}).`);
    } catch (error) {
      const geoCode = (error as GeolocationPositionError | null)?.code;
      const message = geoCode === 1
        ? "Location permission is required to activate this session."
        : typeof geoCode === "number"
          ? "We couldn't get an accurate location. Move to an open area and retry."
          : error instanceof Error ? error.message : "Session activation failed.";
      notify(message);
    } finally {
      setActivating(false);
      setActivationAccuracy(null);
    }
  }

  async function closeSession() {
    if (!selectedSession) return;
    try {
      await closeAttendanceSession(selectedSession.id);
      forgetQr(selectedSession.id);
      const updated = { ...selectedSession, status: "Completed" as const, closedBy: user?.id ?? selectedSession.closedBy };
      setSessions((items) => items.map((item) => item.id === selectedSession.id ? updated : item));
      setSelectedSession(updated);
      notify("Attendance session closed");
    } catch (error) {
      notify(error instanceof Error ? error.message : "Session could not be closed.");
    }
  }

  const navItems = [
    { label: "Overview", icon: LayoutDashboard },
    { label: "Courses", icon: BookOpen },
    { label: "Attendance", icon: CalendarDays },
  ];

  if (authLoading) return <p>Loading your workspace...</p>;

  // Invite landing page: works signed out (delegate signup) and signed in.
  if (window.location.pathname === "/accept-delegation") {
    return <DeferredScreen><AcceptDelegation user={user} /></DeferredScreen>;
  }

  if (!user) return <DeferredScreen><Auth onAuthenticated={() => { }} /></DeferredScreen>;
  if (window.location.pathname === "/admin" || window.location.pathname.startsWith("/admin/")) return <DeferredScreen><AdminPage /></DeferredScreen>;

  if (approvalStatus === "error") {
    return (
      <main className="student-checkin">
        <section className="student-card">
          <h1>We couldn't load your lecturer profile</h1>
          <p>
            Your account is signed in, but we couldn't verify its lecturer
            profile. Check your connection and try again. If this continues,
            contact the ClassAttendance team.
          </p>
          <button
            className="primary-button"
            onClick={() => window.location.reload()}
          >
            Try again
          </button>
          <button
            className="text-button"
            onClick={() => void supabase.auth.signOut()}
          >
            Sign out
          </button>
        </section>
      </main>
    );
  }

  // Delegate-only accounts (heads of class) and anyone holding an active
  // delegation skip the lecturer approval gate. A pending lecturer with no
  // delegation still waits for approval, exactly as before.
  if (!canUseWorkspace) {
    const isRejected = approvalStatus === "rejected";
    const isSuspended = approvalStatus === "suspended";

    return (
      <main className="student-checkin">
        <section className="student-card">
          <h1>
            {isRejected
              ? "Application not approved"
              : isSuspended
                ? "Account temporarily suspended"
                : "Account awaiting approval"}
          </h1>
          <p>
            {isRejected
              ? "Your lecturer registration was not approved. Please contact the ClassAttendance team if you believe this is a mistake."
              : isSuspended
                ? "Access to your lecturer workspace has been suspended. Please contact the ClassAttendance team for assistance."
                : "Your lecturer registration has been received. You can access your workspace once your details are reviewed and approved."}
          </p>
          <button
            className="primary-button"
            onClick={() => void supabase.auth.signOut()}
          >
            Sign out
          </button>
        </section>
      </main>
    );
  }

  return (
    <div className="app">
      <aside className="sidebar">
        <a className="brand" href="#" onClick={(event) => { event.preventDefault(); setActiveNav("Overview"); }}>
          <span className="brand-symbol"><QrCode size={20} strokeWidth={2.4} /></span>
          <span>class<span className="brand-light">attendance</span></span>
        </a>
        <div className="workspace-label">WORKSPACE</div>
        <button className={`workspace-switch ${activeNav === "Overview" ? "selected" : ""}`} onClick={() => setActiveNav("Overview")}>
          <span className="workspace-avatar">{(user.email?.[0] ?? "L").toUpperCase()}</span>
          <span className="workspace-copy"><strong>{user.email?.split("@")[0] ?? workspaceRoleLabel}</strong><small>{isDelegateOnly ? "HOC workspace" : "Lecturer workspace"}</small></span>
          <ChevronDown size={15} />
        </button>
        <div className="nav-label">MENU</div>
        <nav className="nav-list">
          {navItems.map(({ label, icon: Icon }) => (
            <button key={label} className={`nav-item ${activeNav === label ? "active" : ""}`} onClick={() => setActiveNav(label)}>
              <Icon size={18} strokeWidth={1.9} /><span>{label}</span>
              {label === "Attendance" && sessions.length > 0 && <span className="nav-count">{sessions.length}</span>}
            </button>
          ))}
        </nav>
        <div className="nav-label course-nav-label">{isDelegateOnly ? "DELEGATED COURSES" : "YOUR COURSES"} {isApprovedLecturer && <button onClick={() => setShowCourseModal(true)} aria-label="Add course"><Plus size={15} /></button>}</div>
        <div className="mini-course-list">
          {courses.slice(0, 4).map((course) => (
            <button key={course.id} className="mini-course" onClick={() => { setSelectedCourse(course); setActiveNav("Courses"); }}>
              <span className={`course-dot ${course.color}`}></span><span>{course.code}</span>{course.isDelegated && <span className="hoc-badge">HOC</span>}
            </button>
          ))}
        </div>
        <div className="sidebar-bottom">
          <button className="nav-item" onClick={() => setActiveNav("Settings")}><Settings size={18} /><span>Settings</span></button>
          <button className="nav-item" onClick={() => notify("Help centre coming soon")}><CircleHelp size={18} /><span>Help & support</span></button>
          <div className="profile-card">
            <div className="profile-avatar">{(user.email?.[0] ?? "L").toUpperCase()}</div>
            <div className="profile-copy"><strong>{user.email ?? `${workspaceRoleLabel} account`}</strong><small>{workspaceRoleLabel}</small></div>
            <MoreHorizontal size={18} />
          </div>
        </div>
      </aside>

      <main className="main">
        <header className="topbar">
          <div className="breadcrumbs"><span>Workspace</span><ChevronRight size={14} /><strong>{activeNav}</strong></div>
          <div className="top-actions">
            <span className="demo-pill">{isDelegateOnly ? "HOC WORKSPACE" : "LECTURER WORKSPACE"}</span>
            <button className="icon-button" onClick={() => setActiveNav("Notifications")} aria-label="Notifications"><Bell size={18} /><i></i></button>
            <div className="top-avatar">{(user.email?.[0] ?? "L").toUpperCase()}</div>
          </div>
        </header>

        <div className="content">{dataLoading && <p className="field-hint">Loading your workspace…</p>}{workspaceError && <div className="workspace-load-error" role="alert"><span>{workspaceError}</span><button className="outline-button" onClick={() => setRefreshKey((value) => value + 1)}>Try again</button></div>}
          {activeNav === "Overview" && (
            <>
              <section className="welcome-row">
                <div><div className="date-line"><CalendarDays size={14} /> {new Date().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" }).toUpperCase()}</div><h1>Good day, {user.email?.split("@")[0] ?? "Lecturer"} <span>✦</span></h1><p>Here's what's happening with your classes today.</p></div>
                <button className="primary-button" onClick={() => setShowSessionModal(true)}><Plus size={17} /> Create attendance</button>
              </section>
              <section className="stats-grid">
                <StatCard label="Total courses" value={String(courses.length).padStart(2, "0")} note="Across your workspace" icon={<BookOpen size={18} />} tone="blue" />
                <StatCard label="Expected students" value={totalStudents.toLocaleString()} note="Based on course estimates" icon={<Users size={18} />} tone="violet" />
                <StatCard label="Attendance sessions" value={String(sessions.length)} note="Across your courses" icon={<CalendarDays size={18} />} tone="orange" />
                <StatCard label="Attendance records" value={String(totalCheckIns)} note="Recorded check-ins" icon={<Activity size={18} />} tone="green" />
              </section>
              <section className="dashboard-grid">
                <div className="panel active-panel">
                  <div className="panel-heading"><div><div className="section-kicker">LIVE SESSION</div><h2>Attendance in progress</h2></div><span className="live-status"><i></i> {currentSession ? "LIVE NOW" : "NO ACTIVE SESSION"}</span></div>
                  <div className="live-course">
                    <div className="course-icon blue"><BookOpen size={20} /></div>
                    <div><strong>{currentSession ? courses.find((c) => c.id === currentSession.courseId)?.code : "No active session"}</strong><p>{currentSession ? courses.find((c) => c.id === currentSession.courseId)?.title : "Activate a prepared session when you arrive at the venue."}</p></div>
                    {currentSession && <button className="more-button" onClick={() => void openSessionQr(currentSession)}><MoreHorizontal size={19} /></button>}
                  </div>
                  <div className="attendance-progress"><div className="progress-copy"><strong>{currentSession?.present ?? 0} <span>/ {currentSession ? (courses.find((course) => course.id === currentSession.courseId)?.students || "—") : "—"}</span></strong><small>Students checked in</small></div><strong className="progress-percent">{currentSession ? (courses.find((course) => course.id === currentSession.courseId)?.students ? `${Math.min(100, Math.round(currentSession.present / (courses.find((course) => course.id === currentSession.courseId)!.students) * 100))}%` : "LIVE") : "—"}</strong></div>
                  <div className="progress-track"><span style={{ width: currentSession ? `${courses.find((course) => course.id === currentSession.courseId)?.students ? Math.min(100, currentSession.present / courses.find((course) => course.id === currentSession.courseId)!.students * 100) : 0}%` : "0%" }}></span></div>
                  <div className="live-meta"><span><Clock3 size={14} /> {currentSession ? currentSession.time : "Not started"}</span><span><MapPin size={14} /> {currentSession?.radius ?? "—"}m radius</span><span><Zap size={14} /> Server verified</span></div>
                  <div className="panel-footer"><button className="text-button" onClick={() => setActiveNav("Attendance")}>View attendance <ArrowUpRight size={15} /></button>{currentSession && <button className="outline-button" onClick={() => void openSessionQr(currentSession)}>Open session</button>}</div>
                </div>
                <div className="panel quick-panel">
                  <div className="panel-heading"><div><div className="section-kicker">QUICK ACTIONS</div><h2>Make something happen</h2></div></div>
                  {isApprovedLecturer && <button className="quick-action" onClick={() => setShowCourseModal(true)}><span className="quick-icon violet"><Plus size={18} /></span><span><strong>Add a course</strong><small>Set up a new course for attendance</small></span><ChevronRight size={17} /></button>}
                  <button className="quick-action" onClick={() => setShowSessionModal(true)}><span className="quick-icon blue"><QrCode size={18} /></span><span><strong>Prepare a QR code</strong><small>Create and print before class</small></span><ChevronRight size={17} /></button>
                  <button className="quick-action" onClick={() => setActiveNav("Attendance")}><span className="quick-icon green"><FileSpreadsheet size={18} /></span><span><strong>View attendance lists</strong><small>See who checked in and download the list</small></span><ChevronRight size={17} /></button>
                  <div className="tip-box"><ShieldCheck size={17} /><span><strong>One session, one location.</strong> Activate attendance when you arrive at the classroom.</span></div>
                </div>
              </section>
              <section className="panel courses-panel">
                <div className="panel-heading"><div><div className="section-kicker">{isDelegateOnly ? "DELEGATED TO YOU" : "YOUR TEACHING"}</div><h2>Courses overview</h2></div><button className="text-button" onClick={() => setActiveNav("Courses")}>All courses <ArrowUpRight size={15} /></button></div>
                <div className="course-table-wrap"><table><thead><tr><th>COURSE</th><th>LEVEL</th><th>EXPECTED STUDENTS</th><th>LAST SESSION</th><th></th></tr></thead><tbody>
                  {courses.map((course) => <tr key={course.id}><td><div className="table-course"><span className={`course-icon small ${course.color}`}><BookOpen size={15} /></span><span><strong>{course.code}</strong>{course.isDelegated && <span className="hoc-badge">HOC</span>}<small>{course.title}</small></span></div></td><td>{course.level}</td><td>{course.students}</td><td>{sessions.find((session) => session.courseId === course.id)?.date ?? "No session yet"}</td><td><button className="text-button" onClick={() => { setSelectedCourse(course); setShowSessionModal(true); }}>Create session</button></td></tr>)}
                </tbody></table></div>
              </section>
            </>
          )}

          {activeNav === "Courses" && (
            <>
              <section className="welcome-row"><div><div className="date-line">{isDelegateOnly ? "HEAD OF CLASS WORKSPACE" : "YOUR TEACHING WORKSPACE"}</div><h1>{isDelegateOnly ? "Delegated courses" : "Your courses"}</h1><p>{isDelegateOnly ? "Run attendance for the course your lecturer delegated to you." : "Manage the courses you teach and prepare attendance for each lecture."}</p></div>{isApprovedLecturer && <button className="primary-button" onClick={() => setShowCourseModal(true)}><Plus size={17} /> Add course</button>}</section>
              {!dataLoading && courses.length === 0 && (
                <section className="panel" style={{ padding: 20, marginBottom: 16 }}>
                  <h2>{isDelegateOnly ? "No delegated course yet" : "No courses yet"}</h2>
                  <p className="field-hint">{isDelegateOnly
                    ? "When your lecturer delegates a course to you and you accept the invite, it will appear here. If you already accepted, ask your lecturer to check the delegation has not expired or been revoked."
                    : "Add your first course to start taking attendance."}</p>
                </section>
              )}
              <div className="toolbar"><div className="search-box"><Search size={17} /><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search courses..." /></div><button className="outline-button" onClick={() => setSearch("")}><Filter size={16} /> Clear filters</button></div>
              <section className="course-cards">{filteredCourses.map((course) => <article className="panel course-card" key={course.id}><div className="course-card-top"><span className={`course-icon ${course.color}`}><BookOpen size={20} /></span></div><div className="course-code">{course.code}{course.isDelegated && <span className="hoc-badge">HOC</span>}</div><h2>{course.title}</h2><p>{course.level}</p><div className="course-card-footer"><span><Users size={15} /> {course.students} expected students</span><span className="course-card-actions">{!course.isDelegated && isApprovedLecturer && <button className="text-button" onClick={() => setSelectedCourse(course)}>Delegates</button>}<button className="text-button" onClick={() => setSelectedCourse(course)}>Class list</button><button className="text-button" onClick={() => { setSelectedCourse(course); setShowSessionModal(true); }}>Create session <ArrowUpRight size={15} /></button></span></div></article>)}
                {isApprovedLecturer && <button className="add-course-card" onClick={() => setShowCourseModal(true)}><span><Plus size={20} /></span><strong>Add another course</strong><small>Set up a course in seconds</small></button>}
              </section>
              {isApprovedLecturer && selectedCourse && !selectedCourse.isDelegated && (
                <DeferredScreen>
                  <DelegatesPanel courseId={selectedCourse.id} courseCode={selectedCourse.code} notify={notify} />
                </DeferredScreen>
              )}
              {selectedCourse && (
                <DeferredScreen>
                  <RosterPanel
                    courseId={selectedCourse.id}
                    courseCode={selectedCourse.code}
                    isOwner={!selectedCourse.isDelegated && isApprovedLecturer}
                    notify={notify}
                  />
                </DeferredScreen>
              )}
            </>
          )}

          {activeNav === "Settings" && <DeferredScreen><SettingsPage isDelegateOnly={isDelegateOnly} user={user} onSignOut={async () => { const { error } = await supabase.auth.signOut(); if (error) throw error; }} notify={notify} /></DeferredScreen>}
          {activeNav === "Notifications" && <DeferredScreen><NotificationsPage onOpenSettings={() => setActiveNav("Settings")} /></DeferredScreen>}
          {activeNav === "Attendance" && (
            <>
              <section className="welcome-row"><div><div className="date-line">SESSION HISTORY</div><h1>Attendance records</h1><p>Review attendance sessions and download the records you need.</p></div><button className="primary-button" onClick={() => setShowSessionModal(true)}><Plus size={17} /> New session</button></section>
              <section className="stats-grid compact-stats"><StatCard label="Total sessions" value={String(sessions.length).padStart(2, "0")} note="Across all courses" icon={<CalendarDays size={18} />} tone="blue" /><StatCard label="Students present" value={String(totalCheckIns)} note="Recorded check-ins" icon={<Users size={18} />} tone="green" /><StatCard label="Check-ins per session" value={sessions.length ? (totalCheckIns / sessions.length).toFixed(1) : "0"} note="Recorded check-ins per session" icon={<Activity size={18} />} tone="violet" /></section>
              <section className="panel sessions-panel"><div className="panel-heading"><div><div className="section-kicker">YOUR SCHEDULE</div><h2>Scheduled and recent sessions</h2></div></div><div className="course-table-wrap"><table><thead><tr><th>SESSION</th><th>DATE & TIME</th><th>RADIUS</th><th>STUDENTS PRESENT</th><th>STATUS</th><th></th></tr></thead><tbody>{sessions.map((session) => { const course = courses.find((c) => c.id === session.courseId); return <tr key={session.id}><td><div className="session-table-title"><strong>{course?.code ?? "Course"}</strong><small>{session.id}</small>{sessionAuditLine(session) && <small>{sessionAuditLine(session)}</small>}</div></td><td>{session.date} · {session.time}</td><td>{session.radius}m</td><td>{session.present || "—"} / {course?.students ?? "—"}{session.flagged > 0 && <small className="flag-note">{session.flagged} flagged</small>}</td><td><span className={`status-tag ${session.status.toLowerCase()}`}>{session.status}</span></td><td><button className="text-button" onClick={() => setListSession(session)}>View list</button><button className="text-button" onClick={() => void openSessionQr(session)}>QR</button></td></tr>; })}</tbody></table></div></section>
              <section className="panel records-panel"><div className="panel-heading"><div><div className="section-kicker">LATEST CHECK-INS</div><h2>Recent student submissions</h2></div><span className="verified-label"><ShieldCheck size={15} /> Server-verified check-ins</span></div><div className="course-table-wrap"><table><thead><tr><th>STUDENT</th><th>MATRIC NUMBER</th><th>TIME SUBMITTED</th><th>VERIFICATION</th></tr></thead><tbody>{attendanceRecords.slice(0, 10).map((record) => <tr key={record.id}><td><strong>{record.student_name}</strong></td><td>{record.matric_number}</td><td>{new Date(record.submitted_at).toLocaleString()}</td><td>{record.verification_status === "flagged" ? <span className="flag-badge">Flagged</span> : <span className="verified-label"><Check size={14} /> accepted</span>}</td></tr>)}</tbody></table></div></section>
            </>
          )}
          <footer className="page-footer"><span>© 2026 ClassAttendance</span><span>Built for better classrooms <span className="footer-heart">✦</span></span></footer>
        </div>
      </main>

      {listSession && <Suspense fallback={null}><SessionAttendanceList
        sessionId={listSession.id}
        courseId={listSession.courseId}
        isOwner={!(courses.find((c) => c.id === listSession.courseId)?.isDelegated ?? false)}
        courseCode={courses.find((c) => c.id === listSession.courseId)?.code ?? "Course"}
        courseTitle={courses.find((c) => c.id === listSession.courseId)?.title ?? ""}
        dateLabel={listSession.date}
        timeLabel={listSession.time}
        status={listSession.status}
        expectedStudents={courses.find((c) => c.id === listSession.courseId)?.students ?? 0}
        onClose={() => { setListSession(null); setRefreshKey((value) => value + 1); }}
        notify={notify}
      /></Suspense>}

      {showCourseModal && isApprovedLecturer && <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) setShowCourseModal(false); }}><form className="modal" onSubmit={createCourse}><div className="modal-header"><div><div className="section-kicker">COURSE SETUP</div><h2>Add a course</h2><p>Create this once. You'll reuse it for every lecture.</p></div><button type="button" className="icon-button" onClick={() => { setShowCourseModal(false); setCourseFormError(""); }}><X size={19} /></button></div><label>Course title<input required value={courseTitle} onChange={(e) => setCourseTitle(e.target.value)} placeholder="e.g. Data Structures & Algorithms" /></label><div className="form-row"><label>Course code<input required value={courseCode} onChange={(e) => { setCourseCode(e.target.value); setCourseFormError(""); }} placeholder="e.g. CSC 301" /></label><label>Level<select value={courseLevel} onChange={(e) => setCourseLevel(e.target.value)}><option>100 Level</option><option>200 Level</option><option>300 Level</option><option>400 Level</option><option>500 Level</option><option>Other</option></select></label></div>{courseFormError && <p role="alert" style={{ color: "#b42318", fontSize: 13, margin: "4px 0 0" }}>{courseFormError}</p>}<label>Expected number of students <input type="number" min="1" value={courseCount} onChange={(e) => setCourseCount(e.target.value)} placeholder="e.g. 300" /></label><p className="field-hint">This is an estimate for your dashboard, not a limit on attendance.</p><div className="modal-actions"><button type="button" className="outline-button" onClick={() => { setShowCourseModal(false); setCourseFormError(""); }}>Cancel</button><button className="primary-button" type="submit" disabled={saving}>{saving ? "Saving..." : <><Plus size={16} /> Create course</>}</button></div></form></div>}

      {showSessionModal && <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) setShowSessionModal(false); }}><form className="modal" onSubmit={createSession}><div className="modal-header"><div><div className="section-kicker">ATTENDANCE SETUP</div><h2>Prepare a session</h2><p>Create and print your QR code before heading to class.</p></div><button type="button" className="icon-button" onClick={() => setShowSessionModal(false)}><X size={19} /></button></div><label>Course<select required value={selectedCourse?.id ?? ""} onChange={(e) => setSelectedCourse(courses.find((c) => c.id === e.target.value) ?? null)}>{courses.map((course) => <option key={course.id} value={course.id}>{course.code} — {course.title}</option>)}</select></label><div className="form-row"><label>Lecture date<input type="date" required value={sessionDate} onChange={(e) => setSessionDate(e.target.value)} /></label><label>Start time<input type="time" required value={sessionTime} onChange={(e) => setSessionTime(e.target.value)} /></label></div><label>Permitted location radius<select value={sessionRadius} onChange={(e) => setSessionRadius(e.target.value)}><option value="30">30 metres</option><option value="50">50 metres</option><option value="75">75 metres</option><option value="100">100 metres</option><option value="150">150 metres</option><option value="200">200 metres</option><option value="250">250 metres</option><option value="300">300 metres</option><option value="500">500 metres</option><option value="custom">Custom range</option></select></label>{sessionRadius === "custom" && <label>Custom radius (30–500 metres)<input type="number" min="30" max="500" step="1" required value={customSessionRadius} onChange={(e) => setCustomSessionRadius(e.target.value)} placeholder="Enter radius in metres" /><small className="field-hint">Choose a radius that covers your lecture venue.</small></label>}<label>Session duration<select value={sessionDuration} onChange={(e) => setSessionDuration(e.target.value)}><option value="60">1 hour</option><option value="90">1 hour 30 minutes</option><option value="120">2 hours</option><option value="180">3 hours</option><option value="240">4 hours</option></select></label><div className="info-callout"><MapPin size={17} /><span><strong>Location is captured later.</strong> When you arrive at the classroom, activate this session from your phone. The QR code can be printed now.</span></div><div className="modal-actions"><button type="button" className="outline-button" onClick={() => setShowSessionModal(false)}>Cancel</button><button className="primary-button" type="submit" disabled={saving || !selectedCourse}>{saving ? "Creating session..." : <><QrCode size={16} /> Generate QR code</>}</button></div></form></div>}

      {showQrModal && selectedSession && <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) setShowQrModal(false); }}>
        <div className="modal qr-modal">
          <div className="modal-header">
            <div><div className="section-kicker">SESSION DETAILS</div><h2>{selectedSession.id.slice(0, 8).toUpperCase()}</h2><p>{courses.find((c) => c.id === selectedSession.courseId)?.code ?? "Course"} · {selectedSession.date} · {selectedSession.time}</p></div>
            <button className="icon-button" onClick={() => setShowQrModal(false)}><X size={19} /></button>
          </div>
          <div className="qr-preview">
            {!qrSessionLive
              ? <p className="qr-unavailable">This session has ended, so attendance is closed. Use View list on the Attendance page to see who checked in.</p>
              : qrToken
                ? <><QRCodeSVG value={`${window.location.origin}/check-in/${qrToken}`} size={190} level="H" includeMargin /><strong>Scan to check in</strong><small>Students can check in only after you activate this session at the venue.</small></>
                : <p className="qr-unavailable">The QR code is not saved on this device. Tap Generate replacement QR to show it again. The old QR will stop working.</p>}
          </div>
          {qrSessionLive && qrToken && <div className="session-share-link"><span>Secure student check-in link ready</span><button className="icon-button" onClick={() => { navigator.clipboard?.writeText(`${window.location.origin}/check-in/${qrToken}`); notify("Secure check-in link copied"); }}><Copy size={16} /></button></div>}
          {selectedSession.status === "Active" && selectedSession.anchorAccuracy !== null && (() => {
            const accuracy = Math.round(selectedSession.anchorAccuracy);
            const quality = anchorQuality(accuracy);
            return (
              <div className={`anchor-quality ${quality.tone}`} role="status">
                <MapPin size={16} />
                <span>
                  <strong>Your location: {quality.label} (about ±{accuracy} m)</strong>
                  <small>{quality.tone === "weak"
                    ? "This reading is rough, so students near the edge may be turned away. Stand near a window or doorway and tap Recapture location."
                    : "Students are measured from where you were standing when you activated. If you move to another room, tap Recapture location."}</small>
                </span>
              </div>
            );
          })()}
          <div className="qr-actions">
            {qrSessionLive && <button className="outline-button" disabled={!qrToken} onClick={() => window.print()}><Download size={16} /> Print QR</button>}
            {qrSessionLive && <button className="outline-button" disabled={!qrToken} onClick={() => void exportQrImage(false)}><Download size={16} /> Download image</button>}
            {qrSessionLive && <button className="outline-button" disabled={!qrToken} onClick={() => void exportQrImage(true)}>Share image</button>}
            {!qrToken && qrSessionLive && <button className="outline-button" onClick={() => void replaceSessionQr()}>Generate replacement QR</button>}
            {selectedSession.status === "Scheduled" && <button className="primary-button" disabled={activating} onClick={() => void activateSession()}><MapPin size={16} />{activating ? (activationAccuracy !== null ? `Getting location... ±${activationAccuracy}m` : "Getting location...") : "Activate location"}</button>}
            {selectedSession.status === "Active" && <button className="outline-button" disabled={activating} onClick={() => void activateSession(true)}><MapPin size={16} />{activating ? (activationAccuracy !== null ? `Getting location... ±${activationAccuracy}m` : "Getting location...") : "Recapture location"}</button>}
            {selectedSession.status === "Active" && <button className="primary-button" onClick={() => void closeSession()}>Close attendance</button>}
            {selectedSession.status === "Completed" && <span className="status-tag completed">Session closed</span>}
            {selectedSession.status === "Expired" && <span className="status-tag completed">Session expired</span>}
          </div>
          <p className="field-hint qr-note"><ShieldCheck size={14} /> QR codes stay the same when you reopen a session. A replacement QR invalidates the previous printed or shared code. Location is captured only when you activate at the venue.</p>
        </div>
      </div>}
      {diagnostic && <section role="alert" aria-live="assertive" style={{ position: "fixed", zIndex: 10000, left: "max(12px, env(safe-area-inset-left))", right: "max(12px, env(safe-area-inset-right))", bottom: "max(12px, env(safe-area-inset-bottom))", maxHeight: "72dvh", overflowY: "auto", background: "#fff", color: "#172033", border: "1px solid #f0b7b7", borderTop: "4px solid #c93636", borderRadius: 16, padding: 16, boxShadow: "0 16px 50px rgba(15,23,42,.24)", fontFamily: "inherit" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
          <div><strong style={{ fontSize: 16 }}>We couldn't complete that request</strong><div style={{ color: "#64748b", fontSize: 12, marginTop: 3 }}>{diagnostic.operation} · {new Date(diagnostic.timestamp).toLocaleString()}</div></div>
          <button type="button" aria-label="Close error report" onClick={() => setDiagnostic(null)} style={{ border: 0, background: "#f1f5f9", borderRadius: 9, padding: "8px 11px", fontSize: 18 }}>×</button>
        </div>
        <div style={{ marginTop: 12, padding: 12, background: "#fff5f5", borderRadius: 10, overflowWrap: "anywhere", fontSize: 14, lineHeight: 1.5 }}>
          <strong>Error</strong><div>{diagnostic.message}</div>
          {diagnostic.code && <div style={{ marginTop: 6 }}><strong>Code:</strong> {diagnostic.code}</div>}
        </div>
        <div style={{ color: "#475569", fontSize: 12, margin: "10px 0 12px" }}>Phone internet: {diagnostic.online ? "Connected" : "Offline"}. This does not prove Supabase is reachable.</div>
        <button type="button" className="primary-button" style={{ width: "100%", justifyContent: "center" }} onClick={() => {
          const report = ["ClassAttendance error details", "Operation: " + diagnostic.operation, "Time: " + diagnostic.timestamp, "Phone online: " + diagnostic.online, "Message: " + diagnostic.message, "Code: " + (diagnostic.code ?? "Not provided")].join("\n");
          if (navigator.clipboard?.writeText) void navigator.clipboard.writeText(report).then(() => notify("Error details copied.")).catch(() => notify("Copy failed. Please screenshot this panel."));
          else notify("Copy is not available. Please screenshot this panel.");
        }}>Copy error details</button>
        <p style={{ color: "#64748b", fontSize: 11, margin: "9px 0 0" }}>No passwords or secret keys are included. If this keeps happening, contact support with these details.</p>
      </section>}
      {toast && <div className="toast"><Check size={16} />{toast}</div>}
    </div>
  );
}


function StatCard({ label, value, note, icon, tone }: { label: string; value: string; note: string; icon: React.ReactNode; tone: string }) {
  return <article className="stat-card"><div className="stat-top"><span>{label}</span><span className={`stat-icon ${tone}`}>{icon}</span></div><strong>{value}</strong><small>{note}</small></article>;
}

export default App;
