export default function App() {
  return (
    <main className="app-shell">
      <header className="topbar">
        <a className="brand" href="/" aria-label="ClassAttendance home">
          <span className="brand-mark">C</span>
          <span>ClassAttendance</span>
        </a>
        <span className="status-label">Project foundation</span>
      </header>

      <section className="hero">
        <p className="eyebrow">DIGITAL ATTENDANCE FOR UNIVERSITY CLASSROOMS</p>
        <h1>Attendance should take seconds, not a lecture.</h1>
        <p className="intro">
          A simpler way for lecturers to create sessions, verify student
          check-ins and keep organised attendance records.
        </p>
        <div className="principles">
          <article>
            <span className="number">01</span>
            <h2>Prepare ahead</h2>
            <p>Create a session and print its QR code before heading to class.</p>
          </article>
          <article>
            <span className="number">02</span>
            <h2>Activate on arrival</h2>
            <p>Capture the lecturer's location for that specific lecture session.</p>
          </article>
          <article>
            <span className="number">03</span>
            <h2>Keep the record</h2>
            <p>Save verified check-ins so attendance can be reviewed and exported.</p>
          </article>
        </div>
        <p className="foundation-note">
          The application foundation is in place. Core workflows and secure
          data handling are the next implementation milestones.
        </p>
      </section>
    </main>
  );
}
