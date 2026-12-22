import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpRight, CalendarCheck, Check, CloudUpload, MapPin, QrCode, ShieldCheck } from "lucide-react";
import "../signal.css";
import { ApiError, NetworkError, checkProximity, type ProximityResult, type SessionCourse } from "../lib/studentApi";
import { getDeviceKey } from "../lib/deviceKey";
import { getBestLocation } from "../lib/location";
import { useLiveLocation } from "../lib/useLiveLocation";
import { readCheckIn, readStudentDetails, saveCheckIn, saveStudentDetails, type RememberedCheckIn } from "../lib/studentMemory";
import {
  MAX_AUTOMATIC_SENDS,
  OfflineError,
  RetryLimitError,
  clearPending,
  isRetryable,
  readPending,
  savePending,
  sendPending,
  type PendingCheckIn,
} from "../lib/pendingCheckIn";

const MIN_GAP_MS = 3000;
const IDLE_GAP_MS = 8000;
const MAX_BACKOFF_MS = 20_000;
const MOVE_TRIGGER_M = 5;
const SIGNAL_BUDGET_MS = 4 * 60_000;
const QUEUED_RETRY_MS = 30_000;

function metresBetween(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const toRadians = (degrees: number) => degrees * Math.PI / 180;
  const dLat = toRadians(b.lat - a.lat);
  const dLon = toRadians(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRadians(a.lat)) * Math.cos(toRadians(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * 6_371_000 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function gpsStrength(accuracyM: number | null): string {
  if (accuracyM === null) return "";
  const rounded = Math.round(accuracyM);
  if (accuracyM <= 15) return `Your GPS: strong (accurate to about ${rounded} m)`;
  if (accuracyM <= 35) return `Your GPS: good (accurate to about ${rounded} m)`;
  if (accuracyM <= 100) return `Your GPS: weak (accurate to about ${rounded} m)`;
  return `Your GPS: very weak (accurate to about ${rounded} m)`;
}

const stepsFor = (metres: number) => Math.max(1, Math.round(metres / 0.75));

function distancePhrase(metres: number): string {
  if (metres < 5) return "Less than 5 m from your lecturer";
  return `About ${metres} m from your lecturer`;
}

function stepsPhrase(metres: number): string {
  if (metres < 5) return "just a few steps";
  const steps = stepsFor(metres);
  return `about ${steps} step${steps === 1 ? "" : "s"}`;
}

const timeOf = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

function readToken(): string {
  return window.location.pathname.split("/").filter(Boolean).at(-1) ?? "";
}

const QUEUED_NOTE = "Your network is too slow right now. Your attendance is saved on this phone and will be sent automatically when the connection improves. Keep this page open.";

type Status = "idle" | "locating" | "sending" | "queued" | "success" | "already" | "error";

export default function StudentCheckIn() {
  const [token] = useState(readToken);
  const validToken = /^[a-f0-9]{64}$/i.test(token);
  const [remembered, setRemembered] = useState<RememberedCheckIn | null>(() => validToken ? readCheckIn(token) : null);
  const [initialPending] = useState<PendingCheckIn | null>(() => validToken && !remembered ? readPending(token) : null);
  const [name, setName] = useState(() => initialPending?.name ?? readStudentDetails().name);
  const [matric, setMatric] = useState(() => initialPending?.matric ?? readStudentDetails().matric);
  const [status, setStatus] = useState<Status>(() => remembered ? "already" : "idle");
  const [message, setMessage] = useState("");
  const [sendNote, setSendNote] = useState("");
  const [course, setCourse] = useState<SessionCourse>(() => remembered?.course ?? null);
  const [signalOn, setSignalOn] = useState(false);
  const [proximity, setProximity] = useState<ProximityResult | null>(null);
  const [signalError, setSignalError] = useState("");
  const [signalPaused, setSignalPaused] = useState(false);
  const [trend, setTrend] = useState<"closer" | "away" | null>(null);
  const inFlight = useRef(false);
  const lastCheckAt = useRef(0);
  const lastCheckedFix = useRef<{ lat: number; lon: number } | null>(null);
  const signalStartedAt = useRef(0);
  const failures = useRef(0);
  const barHistory = useRef<number[]>([]);
  const checkRef = useRef<() => void>(() => undefined);
  const deliverRef = useRef<(pending: PendingCheckIn) => Promise<void>>(async () => undefined);
  const submitting = useRef(false);
  const done = status === "success" || status === "already";
  const busy = status === "locating" || status === "sending";
  const live = useLiveLocation(signalOn && !done);

  useEffect(() => {
    if (done || !validToken || initialPending) return;
    let cancelled = false;
    try {
      void navigator.permissions?.query({ name: "geolocation" as PermissionName })
        .then((permission) => { if (!cancelled && permission.state === "granted") setSignalOn(true); })
        .catch(() => undefined);
    } catch {
      return;
    }
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (initialPending) void deliverRef.current(initialPending);
  }, []);

  useEffect(() => {
    if (status !== "queued") return;
    const retry = () => {
      const pending = readPending(token);
      if (!pending || pending.sends >= MAX_AUTOMATIC_SENDS || !navigator.onLine || submitting.current) return;
      void deliverRef.current(pending);
    };
    window.addEventListener("online", retry);
    const timer = window.setInterval(retry, QUEUED_RETRY_MS);
    return () => {
      window.removeEventListener("online", retry);
      window.clearInterval(timer);
    };
  }, [status, token]);

  useEffect(() => {
    if (!signalOn) return;
    signalStartedAt.current = Date.now();
    lastCheckAt.current = 0;
    lastCheckedFix.current = null;
    failures.current = 0;
    barHistory.current = [];
    setTrend(null);
    setProximity(null);
    setSignalError("");
  }, [signalOn]);

  checkRef.current = () => {
    if (!signalOn || !validToken || done || submitting.current) return;
    if (inFlight.current || document.visibilityState !== "visible") return;
    const fix = live.latestRef.current;
    if (!fix) return;

    const now = Date.now();
    if (now - signalStartedAt.current > SIGNAL_BUDGET_MS) {
      setSignalPaused(true);
      setSignalOn(false);
      return;
    }
    const since = now - lastCheckAt.current;
    if (failures.current > 0) {
      if (since < Math.min(MAX_BACKOFF_MS, MIN_GAP_MS * 2 ** failures.current)) return;
    } else {
      if (since < MIN_GAP_MS) return;
      const here = { lat: fix.coords.latitude, lon: fix.coords.longitude };
      const moved = lastCheckedFix.current ? metresBetween(lastCheckedFix.current, here) : Infinity;
      const moveNeeded = Math.max(MOVE_TRIGGER_M, fix.coords.accuracy * 0.5);
      if (moved < moveNeeded && since < IDLE_GAP_MS) return;
    }

    inFlight.current = true;
    lastCheckAt.current = now;
    lastCheckedFix.current = { lat: fix.coords.latitude, lon: fix.coords.longitude };
    checkProximity({
      token,
      latitude: fix.coords.latitude,
      longitude: fix.coords.longitude,
      accuracyM: fix.coords.accuracy,
      deviceKey: getDeviceKey(),
    })
      .then((result) => {
        failures.current = 0;
        setProximity(result);
        if (result.course) setCourse(result.course);
        setSignalError("");
        if (result.state === "measured") {
          barHistory.current = [...barHistory.current, result.bars].slice(-3);
          const [first, middle, last] = barHistory.current;
          if (barHistory.current.length === 3 && last > first && last >= middle) setTrend("closer");
          else if (barHistory.current.length === 3 && last < first && last <= middle) setTrend("away");
          else setTrend(null);
        } else {
          barHistory.current = [];
          setTrend(null);
        }
      })
      .catch((error) => {
        failures.current += 1;
        setSignalError(
          !navigator.onLine
            ? "You're offline. Turn on mobile data or Wi-Fi."
            : error instanceof ApiError && error.status === 429
              ? "Checking too often. The signal will update again shortly."
              : error instanceof ApiError && error.status >= 500
                ? "The server had a problem checking your signal. Trying again shortly."
                : error instanceof NetworkError
                  ? "Your network is slow. The signal will update when it catches up. You can still submit."
                  : "Can't update your signal right now.",
        );
      })
      .finally(() => { inFlight.current = false; });
  };

  useEffect(() => { checkRef.current(); }, [live.fixCount]);
  useEffect(() => {
    if (!signalOn) return;
    const timer = window.setInterval(() => checkRef.current(), 1500);
    return () => window.clearInterval(timer);
  }, [signalOn]);

  deliverRef.current = async (pending: PendingCheckIn) => {
    if (submitting.current) return;
    submitting.current = true;
    const controller = new AbortController();
    setStatus("sending");
    setMessage("");
    setSendNote("");
    try {
      const { result, earlierSendMayHaveLanded } = await sendPending(token, pending, {
        signal: controller.signal,
        onAttempt: (attempt, of) => setSendNote(attempt > 1
          ? `Slow network. Still trying (attempt ${attempt} of ${of}). Keep this page open.`
          : ""),
      });
      clearPending(token);
      saveStudentDetails(pending.name, pending.matric);
      const resultCourse = result.course ?? course;
      const repeatVisit = result.alreadyCheckedIn === true && !earlierSendMayHaveLanded;
      const record: RememberedCheckIn = {
        name: pending.name,
        matric: pending.matric,
        submittedAt: result.attendance.submittedAt,
        distanceM: typeof result.attendance.distanceMetres === "number" ? result.attendance.distanceMetres : null,
        accuracyM: repeatVisit ? null : pending.accuracyM,
        course: resultCourse,
      };
      saveCheckIn(token, record);
      setRemembered(record);
      setCourse(resultCourse);
      setSignalOn(false);
      setSendNote("");
      setStatus(repeatVisit ? "already" : "success");
    } catch (error) {
      if (error instanceof OfflineError || error instanceof RetryLimitError) {
        setStatus("queued");
        setSendNote(error.message);
      } else if (isRetryable(error)) {
        setStatus("queued");
        setSendNote(QUEUED_NOTE);
      } else {
        const rateLimited = error instanceof ApiError && error.status === 429;
        if (!rateLimited) clearPending(token);
        setStatus("error");
        setSendNote("");
        setMessage(error instanceof Error ? error.message : "Check-in could not be completed. Please try again.");
        if (error instanceof ApiError && (error.code === "OUTSIDE_ATTENDANCE_RADIUS" || error.code === "LOCATION_ACCURACY_TOO_LOW")) {
          setSignalPaused(false);
          setSignalOn(true);
        }
      }
    } finally {
      submitting.current = false;
    }
  };

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    setMessage("");

    const cleanName = name.trim().replace(/\s+/g, " ");
    const cleanMatric = matric.trim().toUpperCase().replace(/\s+/g, "");
    if (!validToken) {
      setStatus("error");
      setMessage("This QR link is invalid. Scan the latest code shared by your lecturer.");
      return;
    }
    if (cleanName.length < 2 || cleanMatric.length < 3) {
      setStatus("error");
      setMessage("Enter your full name and matric number to continue.");
      return;
    }

    const existing = readPending(token);
    if (existing && existing.name === cleanName && existing.matric === cleanMatric) {
      existing.sends = 0;
      savePending(token, existing);
      await deliverRef.current(existing);
      return;
    }

    if (!navigator.geolocation) {
      setStatus("error");
      setMessage("Location services aren't available in this browser. Open the link in Chrome or Safari and try again.");
      return;
    }

    submitting.current = true;
    setStatus("locating");
    let position: GeolocationPosition;
    try {
      position = (signalOn ? live.bestRecent() : null)
        ?? await getBestLocation({ durationMs: 20000, targetAccuracyM: 25 });
    } catch (error) {
      const geoCode = typeof error === "object" && error !== null && "code" in error
        ? Number((error as { code: unknown }).code)
        : null;
      setStatus("error");
      setMessage(geoCode === 1
        ? "Location permission is required. Allow location access in your browser settings, then try again."
        : geoCode === 3
          ? "Getting your location took too long. Keep location enabled and try again."
          : "We couldn't determine your location. Turn on device location and try again.");
      submitting.current = false;
      return;
    }
    submitting.current = false;

    const pending: PendingCheckIn = {
      name: cleanName,
      matric: cleanMatric,
      latitude: position.coords.latitude,
      longitude: position.coords.longitude,
      accuracyM: position.coords.accuracy,
      capturedAt: Date.now(),
      sends: 0,
      everSent: existing?.matric === cleanMatric ? existing.everSent : false,
    };
    savePending(token, pending);
    setSignalOn(false);
    await deliverRef.current(pending);
  }

  let bars = 0;
  let level: "good" | "ok" | "bad" = "bad";
  let searching = false;
  let distanceLine = "";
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
      title = "Measuring your distance from the lecturer...";
      detail = signalError ? "This needs the internet. It will keep trying." : "Hold on a moment.";
    } else {
      bars = proximity.bars;
      level = proximity.bars >= 3 ? "good" : proximity.bars === 2 ? "ok" : "bad";
      title = proximity.label || (proximity.state === "waiting" ? "Waiting for your lecturer" : proximity.state === "ended" ? "Session ended" : "Can't check yet");
      detail = proximity.message;
      if (proximity.state === "measured" && typeof proximity.distanceM === "number") {
        distanceLine = `${distancePhrase(proximity.distanceM)} (${stepsPhrase(proximity.distanceM)})`;
        if (proximity.moveCloserM && proximity.moveCloserM > 0) {
          detail = `Move about ${proximity.moveCloserM} m closer (${stepsPhrase(proximity.moveCloserM)}), then check in.`;
        }
      }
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
        {!done && (
          <>
            <div className="student-check-icon"><QrCode size={24} /></div>
            <div className="section-kicker">STUDENT CHECK-IN</div>
            <h1>Mark your attendance</h1>
            <p className="student-intro">Enter your details and check in. The server checks the active session and permitted attendance area.</p>
          </>
        )}
        <div className="student-session">
          <span>{course ? "COURSE" : "SESSION CODE"}</span>
          <strong>{course ? `${course.code}${course.title ? ` · ${course.title}` : ""}` : validToken ? token.slice(-8).toUpperCase() : "INVALID QR"}</strong>
        </div>

        {done && remembered ? (
          <div className={`checkin-result ${status === "already" ? "is-already" : "is-success"}`} role="status">
            <span className="checkin-result-icon">{status === "already" ? <CalendarCheck size={26} /> : <Check size={28} strokeWidth={3} />}</span>
            <h2>{status === "already" ? "You're already checked in" : "Attendance recorded"}</h2>
            <p>
              {status === "already"
                ? `Your check-in was recorded at ${timeOf(remembered.submittedAt)}. Nothing else to do, and no second entry was made.`
                : `You checked in at ${timeOf(remembered.submittedAt)}. You can close this page.`}
            </p>
            <dl className="checkin-facts">
              <div><dt>Name</dt><dd>{remembered.name}</dd></div>
              <div><dt>Matric number</dt><dd>{remembered.matric}</dd></div>
              {remembered.distanceM !== null && (
                <div>
                  <dt>Distance from lecturer</dt>
                  <dd>
                    {remembered.distanceM < 5 ? "Less than 5 m" : `About ${Math.round(remembered.distanceM)} m`} ({stepsPhrase(remembered.distanceM)})
                    {remembered.accuracyM !== null && <small>GPS accuracy ±{Math.round(remembered.accuracyM)} m, so treat this as a rough guide.</small>}
                  </dd>
                </div>
              )}
            </dl>
          </div>
        ) : (
          <>
            {status !== "sending" && status !== "queued" && (
              <>
                <div className="signal-card" aria-live="polite">
                  <div className={`signal-bars level-${level}${searching ? " searching" : ""}`} aria-hidden="true">
                    {[1, 2, 3, 4].map((step) => <i key={step} className={step <= bars ? "on" : ""} />)}
                  </div>
                  <div className="signal-copy">
                    <strong>{title}</strong>
                    {distanceLine && <span className="signal-distance">{distanceLine}</span>}
                    <small>{detail}</small>
                    {trend === "closer" && <small className="signal-trend closer"><ArrowUp size={13} /> Getting closer</small>}
                    {trend === "away" && <small className="signal-trend away"><ArrowDown size={13} /> Moving away</small>}
                    {gps && <small className="signal-gps">{gps}</small>}
                    {signalError && <small className="signal-problem">{signalError}</small>}
                  </div>
                </div>
                {!signalOn && validToken && (
                  <button type="button" className="outline-button signal-start" onClick={() => { setSignalPaused(false); setSignalOn(true); }}>
                    <MapPin size={15} /> Check my signal
                  </button>
                )}
              </>
            )}
            {(status === "sending" || status === "queued") && (
              <div className={`checkin-pending ${status === "queued" ? "is-queued" : ""}`} role="status" aria-live="polite">
                <CloudUpload size={20} />
                <span>
                  <strong>{status === "queued" ? "Saved on this phone, not sent yet" : "Sending your attendance..."}</strong>
                  <small>{sendNote || "This can take a little while on a busy network. Keep this page open."}</small>
                </span>
              </div>
            )}
            <form onSubmit={submit} className="student-form">
              <label>Full name<input required minLength={2} maxLength={120} autoComplete="name" value={name} disabled={busy} onChange={(event) => setName(event.target.value)} placeholder="Enter your full name" /></label>
              <label>Matric number<input required minLength={3} maxLength={40} autoCapitalize="characters" value={matric} disabled={busy} onChange={(event) => setMatric(event.target.value)} placeholder="e.g. 2021/CSC/014" /></label>
              <div className="student-location-note"><MapPin size={17} /><span><strong>Your location, briefly</strong><small>Your location is read while this page is open so you can see your signal and so check-in is quick. Nothing is saved until you submit, and you are not tracked after you check in.</small></span></div>
              {status === "error" && <p className="student-error" role="alert">{message}</p>}
              <button className="primary-button student-submit" disabled={busy || !validToken}>
                {status === "locating"
                  ? (signalOn && live.hasFix ? "Submitting..." : "Finding your best location...")
                  : status === "sending"
                    ? "Sending..."
                    : status === "queued"
                      ? "Send now"
                      : "Submit attendance"} <ArrowUpRight size={16} />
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
