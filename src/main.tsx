import React from "react";
import ReactDOM from "react-dom/client";
import "./styles.css";

const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("The application root element is missing.");

const root = ReactDOM.createRoot(rootElement);
const isStudentCheckIn = window.location.pathname.startsWith("/check-in/");

root.render(
  <main className="student-checkin" aria-live="polite">
    <p>Loading ClassAttendance…</p>
  </main>,
);

type PageModule = { default: React.ComponentType };

function mount({ default: Page }: PageModule) {
  root.render(
    <React.StrictMode>
      <Page />
    </React.StrictMode>,
  );
}

function showLoadError(error: unknown) {
  console.error("Application entry failed:", error);
  root.render(
    <main className="student-checkin">
      <section className="student-card">
        <h1>We couldn't load ClassAttendance</h1>
        <p>Check your internet connection and refresh the page. If the problem continues, try again shortly.</p>
        <button className="primary-button" onClick={() => window.location.reload()}>Refresh page</button>
      </section>
    </main>,
  );
}

// Each page is loaded by its own statement. Written as one conditional
// expression, the minifier merged the two imports and the student page lost its
// stylesheet while preloading the whole lecturer app.
if (isStudentCheckIn) {
  import("./components/StudentCheckIn").then(mount, showLoadError);
} else {
  import("./App").then(mount, showLoadError);
}
