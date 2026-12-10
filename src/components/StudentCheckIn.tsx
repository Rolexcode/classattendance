import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Check, MapPin, QrCode, ShieldCheck } from "lucide-react";
import "../signal.css";
import { checkProximity, submitStudentCheckIn, type ProximityResult } from "../lib/attendance";
import { getDeviceKey } from "../lib/deviceKey";
import { getBestLocation } from "../lib/location";
import { useLiveLocation } from "../lib/useLiveLocation";

function gpsStrength(accuracyM: number | null): string {
  if (accuracyM === null) return "";
  const rounded = Math.round(accuracyM);
  if (accuracyM <= 15) return `GPS signal: strong (±${rounded}m)`;
  if (accuracyM <= 35) return `GPS signal: good (±${rounded}m)`;
  if (accuracyM <= 100) return `GPS signal: weak (±${rounded}m)`;
  return `GPS signal: very weak (±${rounded}m)`;
}

export default function StudentCheckIn() {
  const [name, setName] = useState("");
  const [matric, setMatric] = useState("");
  const [status, setStatus] = useState<"idle" | "locating" | "success" | "already" | "error">("idle");
  const [message, setMessage] = useState("");
  const [signalOn, setSignalOn] = useState(false);
  const [proximity, setProximity] = useState<ProximityResult | null>(null);
  const [signalError, setSignalError] = useState("");
  const [signalPaused, setSignalPaused] = useState(false);
  const submitting = useRef(false);
  const token = window.location.pathname.split("/").filter(Boolean).at(-1) ?? "";
  const validToken = /^[a-f0-9]{64}$/i.test(token);
  const live = useLiveLocation(signalOn && status !== "success" && status !== "already");

  // Returning visitors who already allowed location see their signal straight away.
  useEffect(() => {
    let cancelled = false;
    try {
      void navigator.permissions?.query({ name: "geolocation" as PermissionName })
        .then((permission) => { if (!cancelled && permission.state === "granted") setSignalOn(true); })
        .catch(() => undefined);
    } catch {
      // The permissions API is not available in every browser.
    }
    return () => { cancelled = true; };
  }, []);

  // While the signal is on, ask the server how close the latest reading is.
  useEffect(() => {
    if (!signalOn || !live.hasFix || !validToken || status === "success" || status === "already") return;
    let stopped = false;
    const run = async () => {
      const fix = live.latestRef.current;
      if (!fix || stopped) return;
      try {
        const result = await checkProximity({
          token,
          latitude: fix.coords.latitude,
          longitude: fix.coords.longitude,
          accuracyM: fix.coords.accuracy,
          deviceKey: getDeviceKey(),
        });
        if (!stopped) {
          setProximity(result);
          setSignalError("");
        }
      } catch {
        if (!stopped) setSignalError("Can't update your signal right now. Check your internet connection.");
      }
    };
    void run();
    // Check every few seconds, and pause after five minutes to save battery and
    // data. The student can tap to resume, and can still submit while paused.
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      if (Date.now() - startedAt > 5 * 60_000) {
        setSignalPaused(true);
        setSignalOn(false);
        return;
      }
      if (document.visibilityState === "visible") void run();
    }, 6000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [signalOn, live.hasFix, validToken, token, status, live.latestRef]);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    setMessage("");

    if (!validToken) {
      setStatus("error");
      setMessage("This QR link is invalid. Scan the latest code shared by your lecturer.");
      return;
    }
    if (!name.trim() || !matric.trim()) {
      setStatus("error");
      setMessage("Enter your full name and matric number to continue.");
      return;
    }
    if (!navigator.geolocation) {
      setStatus("error");
      setMessage("Location services aren't available in this browser. Open the link in Chrome or Safari and try again.");
      return;
    }

    submitting.current = true;
    setStatus("locating");
    try {
      // If the live signal has been running, reuse its best recent reading so the
      // student does not have to wait for a fresh one.
      const position = (signalOn ? live.bestRecent() : null)
        ?? await getBestLocation({ durationMs: 20000, targetAccuracyM: 25 });

      const result = await submitStudentCheckIn({
        token,
        name: name.trim().replace(/\s+/g, " "),
        matric: matric.trim().toUpperCase().replace(/\s+/g, ""),
        latitude: position.coords.latitude,
        longitude: position.coords.longitude,
        accuracyM: position.coords.accuracy,
        deviceKey: getDeviceKey(),
      });
      if (result.alreadyCheckedIn) {
        const when = new Date(result.attendance.submittedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
        setStatus("already");
        setMessage(`You already checked in for this session at ${when}. You don't need to do it again.`);
      } else {
        setStatus("success");
        setMessage("Your attendance has been recorded successfully.");
      }
    } catch (error) {
      const geoCode = typeof error === "object" && error !== null && "code" in error
        ? Number((error as { code: unknown }).code)
        : null;
      const errorMessage = geoCode === 1
        ? "Location permission is required. Allow location access in your browser settings, then try again."
        : geoCode === 2
          ? "We couldn't determine your location. Turn on device location and try again."
          : geoCode === 3
            ? "Getting your location took too long. Keep location enabled and try again."
            : error instanceof TypeError
              ? "Connection problem. Check your internet and try submitting again."
              : error instanceof Error
                ? error.message
                : "Check-in could not be completed. Please try again.";
      setStatus("error");
      setMessage(errorMessage);
    } finally {
      submitting.current = false;
    }
  }

  // What the signal card shows right now.
  let bars = 0;
  let level: "good" | "ok" | "bad" = "bad";
  let searching = false;
  let title = signalPaused ? "Signal paused" : "Check your signal";
  let detail = signalPaused
    ? "It pauses after a few minutes to save battery and data. Tap below to check again."
    : "See how close you are to the lecture area before you submit.";
  if (signalOn) {
    if (live.errorCode === 1) {
      title = "Location is blocked";
      detail = "Allow location access for this site in your browser settings, then reload the page.";
    } else if (live.errorCode === 2 || live.errorCode === 0) {
      title = "Can't find your location";
      detail = "Turn on your phone's location and keep this page open.";
    } else if (!live.hasFix) {
      searching = true;
      title = "Looking for your location...";
      detail = "Keep location turned on. This can take a few seconds.";
    } else if (!proximity) {
      searching = true;
      title = "Checking your position...";
      detail = "Hold on a moment.";
    } else {
      bars = proximity.bars;
      level = proximity.bars >= 3 ? "good" : proximity.bars === 2 ? "ok" : "bad";
      title = proximity.label || (proximity.state === "waiting" ? "Waiting for your lecturer" : proximity.state === "ended" ? "Session ended" : "Can't check yet");
      detail = proximity.message;
    }
  }
  const gps = signalOn && live.hasFix ? gpsStrength(live.accuracyM) : "";

  return (
    <main className="student-checkin">
      <header className="student-brand">
        <span className="brand-symbol"><QrCode size={20} /></span>
        <strong>class<span>attendance</span></strong>
      </header>
      <section className="student-card">
        <div className="student-check-icon"><QrCode size={24} /></div>
        <div className="section-kicker">STUDENT CHECK-IN</div>
        <h1>Mark your attendance</h1>
        <p className="student-intro">Enter your details and check in. The server checks the active session and permitted attendance area.</p>
        <div className="student-session">
          <span>SESSION CODE</span>
          <strong>{validToken ? token.slice(-8).toUpperCase() : "INVALID QR"}</strong>
        </div>
        {status === "success" || status === "already" ? (
          <div className="checkin-success">
            <span><Check size={22} /></span>
            <h2>{status === "already" ? "Already checked in" : "Attendance recorded"}</h2>
            <p>{message}</p>
            <small><strong>{name.trim()}</strong></small>
            <small>{matric.trim().toUpperCase()}</small>
          </div>
        ) : (
          <>
            <div className="signal-card" aria-live="polite">
              <div className={`signal-bars level-${level}${searching ? " searching" : ""}`} aria-hidden="true">
                {[1, 2, 3, 4].map((step) => <i key={step} className={step <= bars ? "on" : ""} />)}
              </div>
              <div className="signal-copy">
                <strong>{title}</strong>
                <small>{detail}</small>
                {gps && <small className="signal-gps">{gps}</small>}
                {signalError && <small>{signalError}</small>}
              </div>
            </div>
            {!signalOn && (
              <button type="button" className="outline-button signal-start" onClick={() => { setSignalPaused(false); setSignalOn(true); }}>
                <MapPin size={15} /> Check my signal
              </button>
            )}
            <form onSubmit={submit} className="student-form">
              <label>Full name<input required minLength={2} maxLength={120} value={name} onChange={(event) => setName(event.target.value)} placeholder="Enter your full name" /></label>
              <label>Matric number<input required minLength={3} maxLength={40} value={matric} onChange={(event) => setMatric(event.target.value)} placeholder="e.g. 2021/CSC/014" /></label>
              <div className="student-location-note"><MapPin size={17} /><span><strong>Your location, briefly</strong><small>Your location is read while this page is open so you can see your signal and so check-in is quick. Nothing is saved until you submit, and you are not tracked after you check in.</small></span></div>
              {status === "error" && <p className="student-error" role="alert">{message}</p>}
              <button className="primary-button student-submit" disabled={status === "locating" || !validToken}>
                {status === "locating" ? (signalOn && live.hasFix ? "Submitting..." : "Finding your best location...") : "Submit attendance"} <ArrowUpRight size={16} />
              </button>
            </form>
          </>
        )}
        <p className="student-footnote"><ShieldCheck size={14} /> GPS checks reduce proxy attendance but cannot guarantee physical presence or prevent location spoofing.</p>
      </section>
      <footer className="student-footer">© 2026 ClassAttendance · Built for better classrooms</footer>
    </main>
  );
}
