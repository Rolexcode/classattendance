import { useEffect, useMemo, useState } from "react";
import Auth from "./components/Auth";
import { supabase } from "./lib/supabase";
import {
  Activity, ArrowUpRight, Bell, BookOpen, CalendarDays,
  Check, ChevronDown, ChevronRight, CircleHelp, Clock3,
  Copy, Download, FileSpreadsheet, Filter,
  LayoutDashboard, MapPin, MoreHorizontal, Plus, QrCode, Search, Settings,
  ShieldCheck, Users, X, Zap
} from "lucide-react";
import { QRCodeSVG } from "qrcode.react";

type Course = {
  id: string;
  code: string;
  title: string;
  level: string;
  students: number;
  color: string;
};

type AttendanceSession = {
  id: string;
  courseId: string;
  date: string;
  time: string;
  status: "Active" | "Scheduled" | "Completed";
  present: number;
  radius: number;
};

const initialCourses: Course[] = [
  { id: "c1", code: "CSC 301", title: "Data Structures & Algorithms", level: "300 Level", students: 312, color: "blue" },
  { id: "c2", code: "CSC 205", title: "Object-Oriented Programming", level: "200 Level", students: 186, color: "violet" },
  { id: "c3", code: "CSC 411", title: "Software Engineering", level: "400 Level", students: 94, color: "orange" },
];

const initialSessions: AttendanceSession[] = [
  { id: "CA-301-029", courseId: "c1", date: "Today", time: "10:00 AM", status: "Active", present: 247, radius: 50 },
  { id: "CA-205-028", courseId: "c2", date: "Yesterday", time: "1:00 PM", status: "Completed", present: 163, radius: 40 },
  { id: "CA-411-027", courseId: "c3", date: "Nov 26", time: "9:00 AM", status: "Completed", present: 82, radius: 50 },
];

const initialRecords = [
  { name: "Adebayo Oluwaseun", matric: "2021/CSC/014", time: "10:02:14 AM", status: "Verified" },
  { name: "Oladimeji Favour", matric: "2021/CSC/027", time: "10:02:19 AM", status: "Verified" },
  { name: "Chukwuemeka Daniel", matric: "2021/CSC/031", time: "10:02:26 AM", status: "Verified" },
  { name: "Ibrahim Zainab", matric: "2021/CSC/044", time: "10:02:33 AM", status: "Verified" },
  { name: "Olabode Jeremiah", matric: "2021/CSC/058", time: "10:02:41 AM", status: "Verified" },
];

function App() {
  const [authLoading, setAuthLoading] = useState(true);
  const [user, setUser] = useState<any>(null);
  const [approvalStatus, setApprovalStatus] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;

    async function checkUser(session: any) {
      if (!session) {
        if (mounted) {
          setUser(null);
          setApprovalStatus(null);
          setAuthLoading(false);
        }
        return;
      }

      if (mounted) setUser(session.user);

      const { data, error } = await supabase
        .from("lecturer_profiles")
        .select("verification_status")
        .eq("id", session.user.id)
        .single();

      if (!mounted) return;

      setApprovalStatus(error ? "error" : data.verification_status);
      setAuthLoading(false);
    }

    supabase.auth.getSession().then(({ data }) => checkUser(data.session));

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
  const [courses, setCourses] = useState(initialCourses);
  const [sessions, setSessions] = useState(initialSessions);
  const [showCourseModal, setShowCourseModal] = useState(false);
  const [showSessionModal, setShowSessionModal] = useState(false);
  const [showQrModal, setShowQrModal] = useState(false);
  const [selectedCourse, setSelectedCourse] = useState<Course>(initialCourses[0]);
  const [selectedSession, setSelectedSession] = useState<AttendanceSession>(initialSessions[0]);
  const [courseCode, setCourseCode] = useState("");
  const [courseTitle, setCourseTitle] = useState("");
  const [courseLevel, setCourseLevel] = useState("300 Level");
  const [courseCount, setCourseCount] = useState("100");
  const [sessionRadius, setSessionRadius] = useState("50");
  const [sessionDate, setSessionDate] = useState("2026-11-30");
  const [sessionTime, setSessionTime] = useState("10:00");
  const [search, setSearch] = useState("");
  const [toast, setToast] = useState("");
  const [activating, setActivating] = useState(false);

  const totalStudents = courses.reduce((sum, course) => sum + course.students, 0);
  const currentSession = sessions.find((session) => session.status === "Active");
  const filteredCourses = useMemo(
    () => courses.filter((course) => `${course.code} ${course.title}`.toLowerCase().includes(search.toLowerCase())),
    [courses, search],
  );

  function notify(message: string) {
    setToast(message);
    window.setTimeout(() => setToast(""), 2600);
  }

  function createCourse(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const course: Course = {
      id: crypto.randomUUID(),
      code: courseCode.trim().toUpperCase(),
      title: courseTitle.trim(),
      level: courseLevel,
      students: Number(courseCount) || 0,
      color: ["blue", "violet", "orange"][courses.length % 3],
    };
    setCourses((items) => [course, ...items]);
    setSelectedCourse(course);
    setCourseCode("");
    setCourseTitle("");
    setCourseCount("100");
    setShowCourseModal(false);
    setActiveNav("Courses");
    notify("Course created");
  }

  function createSession(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const session: AttendanceSession = {
      id: `CA-${selectedCourse.code.replace(/\s/g, "")}-${String(sessions.length + 30).padStart(3, "0")}`,
      courseId: selectedCourse.id,
      date: sessionDate,
      time: sessionTime,
      status: "Scheduled",
      present: 0,
      radius: Number(sessionRadius),
    };
    setSessions((items) => [session, ...items]);
    setSelectedSession(session);
    setShowSessionModal(false);
    setShowQrModal(true);
    notify("Attendance session prepared");
  }

  function activateSession() {
    setActivating(true);
    if (!navigator.geolocation) {
      setActivating(false);
      notify("Location is not supported by this browser");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      () => {
        setSessions((items) => items.map((item) => item.id === selectedSession.id ? { ...item, status: "Active" } : item));
        setSelectedSession((item) => ({ ...item, status: "Active" }));
        setActivating(false);
        notify("Demo: location captured. Session activated.");
      },
      () => {
        setActivating(false);
        notify("Location permission is needed to activate this session");
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 },
    );
  }

  function exportCsv() {
    const rows = [["Student name", "Matric number", "Time submitted", "Status"], ...initialRecords.map((r) => [r.name, r.matric, r.time, r.status])];
    const csv = rows.map((row) => row.map((cell) => `"${cell.replace(/"/g, '""')}"`).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${selectedCourse.code.replace(/\s/g, "-")}-attendance-demo.csv`;
    link.click();
    URL.revokeObjectURL(url);
    notify("Demo attendance CSV downloaded");
  }

  const navItems = [
    { label: "Overview", icon: LayoutDashboard },
    { label: "Courses", icon: BookOpen },
    { label: "Attendance", icon: CalendarDays },
  ];

  if (window.location.pathname.startsWith("/check-in/")) return <StudentCheckIn />;
  if (authLoading) return <p>Loading your workspace...</p>;

  if (!user) return <Auth onAuthenticated={() => { }} />;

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

  if (approvalStatus !== "approved") {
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
          <span className="workspace-avatar">JD</span>
          <span className="workspace-copy"><strong>Dr. James D.</strong><small>Lecturer workspace</small></span>
          <ChevronDown size={15} />
        </button>
        <div className="nav-label">MENU</div>
        <nav className="nav-list">
          {navItems.map(({ label, icon: Icon }) => (
            <button key={label} className={`nav-item ${activeNav === label ? "active" : ""}`} onClick={() => setActiveNav(label)}>
              <Icon size={18} strokeWidth={1.9} /><span>{label}</span>
              {label === "Attendance" && <span className="nav-count">3</span>}
            </button>
          ))}
        </nav>
        <div className="nav-label course-nav-label">YOUR COURSES <button onClick={() => setShowCourseModal(true)} aria-label="Add course"><Plus size={15} /></button></div>
        <div className="mini-course-list">
          {courses.slice(0, 4).map((course) => (
            <button key={course.id} className="mini-course" onClick={() => { setSelectedCourse(course); setActiveNav("Courses"); }}>
              <span className={`course-dot ${course.color}`}></span><span>{course.code}</span>
            </button>
          ))}
        </div>
        <div className="sidebar-bottom">
          <button className="nav-item" onClick={() => notify("Settings will be available after account setup")}><Settings size={18} /><span>Settings</span></button>
          <button className="nav-item" onClick={() => notify("Help centre coming soon")}><CircleHelp size={18} /><span>Help & support</span></button>
          <div className="profile-card">
            <div className="profile-avatar">JD</div>
            <div className="profile-copy"><strong>Dr. James Daramola</strong><small>Lecturer</small></div>
            <MoreHorizontal size={18} />
          </div>
        </div>
      </aside>

      <main className="main">
        <header className="topbar">
          <div className="breadcrumbs"><span>Workspace</span><ChevronRight size={14} /><strong>{activeNav}</strong></div>
          <div className="top-actions">
            <span className="demo-pill"><span></span> DEMO MODE</span>
            <button className="icon-button" onClick={() => notify("You're all caught up")} aria-label="Notifications"><Bell size={18} /><i></i></button>
            <div className="top-avatar">JD</div>
          </div>
        </header>

        <div className="content">
          {activeNav === "Overview" && (
            <>
              <section className="welcome-row">
                <div><div className="date-line"><CalendarDays size={14} /> MONDAY, NOVEMBER 30, 2026</div><h1>Good morning, James <span>✦</span></h1><p>Here's what's happening with your classes today.</p></div>
                <button className="primary-button" onClick={() => setShowSessionModal(true)}><Plus size={17} /> Create attendance</button>
              </section>
              <section className="stats-grid">
                <StatCard label="Total courses" value={String(courses.length).padStart(2, "0")} note="Across your workspace" icon={<BookOpen size={18} />} tone="blue" />
                <StatCard label="Students enrolled" value={totalStudents.toLocaleString()} note="Expected course enrolment" icon={<Users size={18} />} tone="violet" />
                <StatCard label="Sessions this month" value="18" note="+3 from last month" icon={<CalendarDays size={18} />} tone="orange" />
                <StatCard label="Average attendance" value="86.4%" note="+4.2% from last month" icon={<Activity size={18} />} tone="green" />
              </section>
              <section className="dashboard-grid">
                <div className="panel active-panel">
                  <div className="panel-heading"><div><div className="section-kicker">LIVE SESSION</div><h2>Attendance in progress</h2></div><span className="live-status"><i></i> LIVE NOW</span></div>
                  <div className="live-course">
                    <div className="course-icon blue"><BookOpen size={20} /></div>
                    <div><strong>{currentSession ? courses.find((c) => c.id === currentSession.courseId)?.code : "CSC 301"}</strong><p>{currentSession ? courses.find((c) => c.id === currentSession.courseId)?.title : "Data Structures & Algorithms"}</p></div>
                    <button className="more-button" onClick={() => setShowQrModal(true)}><MoreHorizontal size={19} /></button>
                  </div>
                  <div className="attendance-progress"><div className="progress-copy"><strong>{currentSession?.present ?? 247} <span>/ {courses[0]?.students ?? 312}</span></strong><small>Students checked in</small></div><strong className="progress-percent">79.2%</strong></div>
                  <div className="progress-track"><span style={{ width: "79.2%" }}></span></div>
                  <div className="live-meta"><span><Clock3 size={14} /> Started 10:00 AM</span><span><MapPin size={14} /> 50m radius</span><span><Zap size={14} /> Live updates</span></div>
                  <div className="panel-footer"><button className="text-button" onClick={() => setActiveNav("Attendance")}>View attendance <ArrowUpRight size={15} /></button><button className="outline-button" onClick={() => { setSelectedSession(currentSession ?? initialSessions[0]); setShowQrModal(true); }}>Open session</button></div>
                </div>
                <div className="panel quick-panel">
                  <div className="panel-heading"><div><div className="section-kicker">QUICK ACTIONS</div><h2>Make something happen</h2></div></div>
                  <button className="quick-action" onClick={() => setShowCourseModal(true)}><span className="quick-icon violet"><Plus size={18} /></span><span><strong>Add a course</strong><small>Set up a new course for attendance</small></span><ChevronRight size={17} /></button>
                  <button className="quick-action" onClick={() => setShowSessionModal(true)}><span className="quick-icon blue"><QrCode size={18} /></span><span><strong>Prepare a QR code</strong><small>Create and print before class</small></span><ChevronRight size={17} /></button>
                  <button className="quick-action" onClick={exportCsv}><span className="quick-icon green"><FileSpreadsheet size={18} /></span><span><strong>Export attendance</strong><small>Download a CSV attendance sheet</small></span><ChevronRight size={17} /></button>
                  <div className="tip-box"><ShieldCheck size={17} /><span><strong>One session, one location.</strong> Activate attendance when you arrive at the classroom.</span></div>
                </div>
              </section>
              <section className="panel courses-panel">
                <div className="panel-heading"><div><div className="section-kicker">YOUR TEACHING</div><h2>Courses overview</h2></div><button className="text-button" onClick={() => setActiveNav("Courses")}>All courses <ArrowUpRight size={15} /></button></div>
                <div className="course-table-wrap"><table><thead><tr><th>COURSE</th><th>LEVEL</th><th>EXPECTED STUDENTS</th><th>LAST SESSION</th><th></th></tr></thead><tbody>
                  {courses.map((course, index) => <tr key={course.id}><td><div className="table-course"><span className={`course-icon small ${course.color}`}><BookOpen size={15} /></span><span><strong>{course.code}</strong><small>{course.title}</small></span></div></td><td>{course.level}</td><td>{course.students}</td><td>{index === 0 ? "Today, 10:00 AM" : index === 1 ? "Yesterday" : "Nov 26, 2026"}</td><td><button className="row-more" onClick={() => { setSelectedCourse(course); setShowSessionModal(true); }}><MoreHorizontal size={18} /></button></td></tr>)}
                </tbody></table></div>
              </section>
            </>
          )}

          {activeNav === "Courses" && (
            <>
              <section className="welcome-row"><div><div className="date-line">YOUR TEACHING WORKSPACE</div><h1>Your courses</h1><p>Manage the courses you teach and prepare attendance for each lecture.</p></div><button className="primary-button" onClick={() => setShowCourseModal(true)}><Plus size={17} /> Add course</button></section>
              <div className="toolbar"><div className="search-box"><Search size={17} /><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search courses..." /></div><button className="outline-button" onClick={() => setSearch("")}><Filter size={16} /> Clear filters</button></div>
              <section className="course-cards">{filteredCourses.map((course) => <article className="panel course-card" key={course.id}><div className="course-card-top"><span className={`course-icon ${course.color}`}><BookOpen size={20} /></span><button className="row-more"><MoreHorizontal size={18} /></button></div><div className="course-code">{course.code}</div><h2>{course.title}</h2><p>{course.level}</p><div className="course-card-footer"><span><Users size={15} /> {course.students} expected students</span><button className="text-button" onClick={() => { setSelectedCourse(course); setShowSessionModal(true); }}>Create session <ArrowUpRight size={15} /></button></div></article>)}
                <button className="add-course-card" onClick={() => setShowCourseModal(true)}><span><Plus size={20} /></span><strong>Add another course</strong><small>Set up a course in seconds</small></button>
              </section>
            </>
          )}

          {activeNav === "Attendance" && (
            <>
              <section className="welcome-row"><div><div className="date-line">SESSION HISTORY</div><h1>Attendance records</h1><p>Review attendance sessions and download the records you need.</p></div><button className="primary-button" onClick={() => setShowSessionModal(true)}><Plus size={17} /> New session</button></section>
              <section className="stats-grid compact-stats"><StatCard label="Total sessions" value={String(sessions.length).padStart(2, "0")} note="Across all courses" icon={<CalendarDays size={18} />} tone="blue" /><StatCard label="Students present" value="492" note="Across recent sessions" icon={<Users size={18} />} tone="green" /><StatCard label="Average attendance" value="86.4%" note="This semester" icon={<Activity size={18} />} tone="violet" /></section>
              <section className="panel sessions-panel"><div className="panel-heading"><div><div className="section-kicker">ALL SESSIONS</div><h2>Recent attendance</h2></div><button className="outline-button" onClick={exportCsv}><Download size={15} /> Export CSV</button></div><div className="course-table-wrap"><table><thead><tr><th>SESSION</th><th>DATE & TIME</th><th>RADIUS</th><th>STUDENTS PRESENT</th><th>STATUS</th><th></th></tr></thead><tbody>{sessions.map((session) => { const course = courses.find((c) => c.id === session.courseId); return <tr key={session.id}><td><div className="session-table-title"><strong>{course?.code ?? "Course"}</strong><small>{session.id}</small></div></td><td>{session.date} · {session.time}</td><td>{session.radius}m</td><td>{session.present || "—"} / {course?.students ?? "—"}</td><td><span className={`status-tag ${session.status.toLowerCase()}`}>{session.status}</span></td><td><button className="row-more" onClick={() => { setSelectedSession(session); setShowQrModal(true); }}><ArrowUpRight size={17} /></button></td></tr>; })}</tbody></table></div></section>
              <section className="panel records-panel"><div className="panel-heading"><div><div className="section-kicker">LATEST CHECK-INS</div><h2>Recent student submissions</h2></div><span className="verified-label"><ShieldCheck size={15} /> Location checked (demo)</span></div><div className="course-table-wrap"><table><thead><tr><th>STUDENT</th><th>MATRIC NUMBER</th><th>TIME SUBMITTED</th><th>VERIFICATION</th></tr></thead><tbody>{initialRecords.map((record) => <tr key={record.matric}><td><strong>{record.name}</strong></td><td>{record.matric}</td><td>{record.time}</td><td><span className="verified-label"><Check size={14} /> {record.status}</span></td></tr>)}</tbody></table></div></section>
            </>
          )}
          <footer className="page-footer"><span>© 2026 ClassAttendance</span><span>Built for better classrooms <span className="footer-heart">✦</span></span><span className="demo-disclaimer">Demo data · Not connected to a live database</span></footer>
        </div>
      </main>

      {showCourseModal && <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) setShowCourseModal(false); }}><form className="modal" onSubmit={createCourse}><div className="modal-header"><div><div className="section-kicker">COURSE SETUP</div><h2>Add a course</h2><p>Create this once. You'll reuse it for every lecture.</p></div><button type="button" className="icon-button" onClick={() => setShowCourseModal(false)}><X size={19} /></button></div><label>Course title<input required value={courseTitle} onChange={(e) => setCourseTitle(e.target.value)} placeholder="e.g. Data Structures & Algorithms" /></label><div className="form-row"><label>Course code<input required value={courseCode} onChange={(e) => setCourseCode(e.target.value)} placeholder="e.g. CSC 301" /></label><label>Level<select value={courseLevel} onChange={(e) => setCourseLevel(e.target.value)}><option>100 Level</option><option>200 Level</option><option>300 Level</option><option>400 Level</option><option>500 Level</option><option>Other</option></select></label></div><label>Expected number of students <input type="number" min="1" value={courseCount} onChange={(e) => setCourseCount(e.target.value)} placeholder="e.g. 300" /></label><p className="field-hint">This is an estimate for your dashboard, not a limit on attendance.</p><div className="modal-actions"><button type="button" className="outline-button" onClick={() => setShowCourseModal(false)}>Cancel</button><button className="primary-button" type="submit"><Plus size={16} /> Create course</button></div></form></div>}

      {showSessionModal && <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) setShowSessionModal(false); }}><form className="modal" onSubmit={createSession}><div className="modal-header"><div><div className="section-kicker">ATTENDANCE SETUP</div><h2>Prepare a session</h2><p>Create and print your QR code before heading to class.</p></div><button type="button" className="icon-button" onClick={() => setShowSessionModal(false)}><X size={19} /></button></div><label>Course<select value={selectedCourse.id} onChange={(e) => setSelectedCourse(courses.find((c) => c.id === e.target.value) ?? courses[0])}>{courses.map((course) => <option key={course.id} value={course.id}>{course.code} — {course.title}</option>)}</select></label><div className="form-row"><label>Lecture date<input type="date" required value={sessionDate} onChange={(e) => setSessionDate(e.target.value)} /></label><label>Start time<input type="time" required value={sessionTime} onChange={(e) => setSessionTime(e.target.value)} /></label></div><label>Permitted location radius<select value={sessionRadius} onChange={(e) => setSessionRadius(e.target.value)}><option value="20">20 metres</option><option value="30">30 metres</option><option value="50">50 metres</option><option value="75">75 metres</option><option value="100">100 metres</option><option value="150">150 metres</option></select></label><div className="info-callout"><MapPin size={17} /><span><strong>Location is captured later.</strong> When you arrive at the classroom, activate this session from your phone. The QR code can be printed now.</span></div><div className="modal-actions"><button type="button" className="outline-button" onClick={() => setShowSessionModal(false)}>Cancel</button><button className="primary-button" type="submit"><QrCode size={16} /> Generate QR code</button></div></form></div>}

      {showQrModal && <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) setShowQrModal(false); }}><div className="modal qr-modal"><div className="modal-header"><div><div className="section-kicker">SESSION QR CODE</div><h2>{selectedSession.id}</h2><p>{courses.find((c) => c.id === selectedSession.courseId)?.code ?? selectedCourse.code} · {selectedSession.date} · {selectedSession.time}</p></div><button className="icon-button" onClick={() => setShowQrModal(false)}><X size={19} /></button></div><div className="qr-preview"><QRCodeSVG value={`${window.location.origin}/check-in/${selectedSession.id}`} size={190} level="H" includeMargin /><strong>Scan to check in</strong><small>Attendance opens when your lecturer activates this session.</small></div><div className="session-share-link"><span>{window.location.host}/check-in/{selectedSession.id}</span><button className="icon-button" onClick={() => { navigator.clipboard?.writeText(`${window.location.origin}/check-in/${selectedSession.id}`); notify("Session link copied"); }}><Copy size={16} /></button></div><div className="qr-actions"><button className="outline-button" onClick={() => window.print()}><Download size={16} /> Print QR</button>{selectedSession.status !== "Active" ? <button className="primary-button" disabled={activating} onClick={activateSession}><MapPin size={16} />{activating ? "Getting location..." : "Activate at venue"}</button> : <span className="status-tag active"><i></i> Session active</span>}</div><p className="field-hint qr-note"><ShieldCheck size={14} /> Demo only: activation requests browser location, but check-ins are not yet connected to a backend.</p></div></div>}

      {toast && <div className="toast"><Check size={16} />{toast}</div>}
    </div>
  );
}

function StudentCheckIn() {
  const [name, setName] = useState("");
  const [matric, setMatric] = useState("");
  const [status, setStatus] = useState<"idle" | "locating" | "success" | "error">("idle");
  const [message, setMessage] = useState("");
  const sessionId = window.location.pathname.split("/").filter(Boolean).at(-1) ?? "SESSION";

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setStatus("locating");
    if (!navigator.geolocation) {
      setStatus("error");
      setMessage("Your browser does not support location services.");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      () => {
        setStatus("success");
        setMessage("Demo check-in complete. No attendance has been saved to a live database yet.");
      },
      () => {
        setStatus("error");
        setMessage("We couldn't access your location. Allow location permission and try again.");
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 },
    );
  }

  return (
    <main className="student-checkin">
      <header className="student-brand"><span className="brand-symbol"><QrCode size={20} /></span><strong>class<span>attendance</span></strong><span className="demo-pill"><span /> DEMO MODE</span></header>
      <section className="student-card">
        <div className="student-check-icon"><QrCode size={24} /></div>
        <div className="section-kicker">STUDENT CHECK-IN</div>
        <h1>Mark your attendance</h1>
        <p className="student-intro">Enter your details to continue. Your location will be requested for this attendance session.</p>
        <div className="student-session"><span>SESSION</span><strong>{sessionId}</strong><span className="status-tag scheduled">Awaiting live connection</span></div>
        {status === "success" ? (
          <div className="checkin-success"><span><Check size={22} /></span><h2>You're checked in (demo)</h2><p>{message}</p><small>{name} · {matric}</small></div>
        ) : (
          <form onSubmit={submit} className="student-form">
            <label>Full name<input required value={name} onChange={(e) => setName(e.target.value)} placeholder="Enter your full name" /></label>
            <label>Matric number<input required value={matric} onChange={(e) => setMatric(e.target.value)} placeholder="e.g. 2021/CSC/014" /></label>
            <div className="student-location-note"><MapPin size={17} /><span><strong>Location verification</strong><small>Only requested when you submit. We do not continuously track your location.</small></span></div>
            {status === "error" && <p className="student-error">{message}</p>}
            <button className="primary-button student-submit" disabled={status === "locating"}>{status === "locating" ? "Checking location..." : "Continue to check-in"} <ArrowUpRight size={16} /></button>
          </form>
        )}
        <p className="student-footnote"><ShieldCheck size={14} /> This is a visual prototype. Live attendance verification will be connected after backend setup.</p>
      </section>
      <footer className="student-footer">© 2026 ClassAttendance · Built for better classrooms</footer>
    </main>
  );
}

function StatCard({ label, value, note, icon, tone }: { label: string; value: string; note: string; icon: React.ReactNode; tone: string }) {
  return <article className="stat-card"><div className="stat-top"><span>{label}</span><span className={`stat-icon ${tone}`}>{icon}</span></div><strong>{value}</strong><small>{note}</small></article>;
}

export default App;
