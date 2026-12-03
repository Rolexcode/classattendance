import { useRef, useState } from "react";
import { ArrowUpRight, Check, MapPin, QrCode, ShieldCheck } from "lucide-react";
import { submitStudentCheckIn } from "../lib/attendance";

export default function StudentCheckIn() {
  const [name, setName] = useState("");
  const [matric, setMatric] = useState("");
  const [status, setStatus] = useState<"idle" | "locating" | "success" | "error">("idle");
  const [message, setMessage] = useState("");
  const [distanceMetres, setDistanceMetres] = useState<number | null>(null);
  const submitting = useRef(false);
  const fallbackDeviceKey = useRef("");
  const token = window.location.pathname.split("/").filter(Boolean).at(-1) ?? "";
  const validToken = /^[a-f0-9]{64}$/i.test(token);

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
      const position = await new Promise<GeolocationPosition>((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(resolve, reject, {
          enableHighAccuracy: true, timeout: 20000, maximumAge: 0,
        });
      });

      let deviceKey = fallbackDeviceKey.current;
      try {
        deviceKey = localStorage.getItem("classattendance:device-key") ?? "";
      } catch {
        // Continue with the in-memory identifier when browser storage is blocked.
      }
      if (!deviceKey) {
        if (!globalThis.crypto?.getRandomValues) {
          throw new Error("This browser can't create a secure check-in identifier. Update your browser and try again.");
        }
        const bytes = crypto.getRandomValues(new Uint8Array(32));
        deviceKey = Array.from(bytes).map((byte) => byte.toString(16).padStart(2, "0")).join("");
        fallbackDeviceKey.current = deviceKey;
        try {
          localStorage.setItem("classattendance:device-key", deviceKey);
        } catch {
          // The in-memory key remains stable for retries on this page.
        }
      }

      const result = await submitStudentCheckIn({
        token,
        name: name.trim().replace(/\s+/g, " "),
        matric: matric.trim().toUpperCase().replace(/\s+/g, ""),
        latitude: position.coords.latitude,
        longitude: position.coords.longitude,
        accuracyM: position.coords.accuracy,
        deviceKey,
      });
      setDistanceMetres(result.attendance.distanceMetres);
      setStatus("success");
      setMessage("Your attendance has been recorded successfully.");
    } catch (error) {
      const geoCode = typeof error === "object" && error !== null && "code" in error
        ? Number((error as { code: unknown }).code)
        : null;
      const errorMessage = geoCode === 1
        ? "Location permission is required. Allow location access in your browser settings, then try again."
        : geoCode === 2
          ? "We couldn't determine your location. Turn on device location and try again."
          : geoCode === 3
            ? "Getting your location took too long. Move to an open area and try again."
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
        <p className="student-intro">Enter your details and share your location once. The server checks the active session and permitted attendance area.</p>
        <div className="student-session">
          <span>SESSION CODE</span>
          <strong>{validToken ? token.slice(-8).toUpperCase() : "INVALID QR"}</strong>
          <span className="status-tag scheduled">Location checked at submission</span>
        </div>
        {status === "success" ? (
          <div className="checkin-success">
            <span><Check size={22} /></span>
            <h2>Attendance recorded</h2>
            <p>{message}</p>
            <small>{name} · {matric}</small>
            {distanceMetres !== null && <small>Verified distance: {Math.round(distanceMetres)}m from lecturer</small>}
          </div>
        ) : (
          <form onSubmit={submit} className="student-form">
            <label>Full name<input required minLength={2} maxLength={120} value={name} onChange={(event) => setName(event.target.value)} placeholder="Enter your full name" /></label>
            <label>Matric number<input required minLength={3} maxLength={40} value={matric} onChange={(event) => setMatric(event.target.value)} placeholder="e.g. 2021/CSC/014" /></label>
            <div className="student-location-note"><MapPin size={17} /><span><strong>One-time location check</strong><small>Your location is requested only when you submit. It is not continuously tracked.</small></span></div>
            {status === "error" && <p className="student-error" role="alert">{message}</p>}
            <button className="primary-button student-submit" disabled={status === "locating" || !validToken}>
              {status === "locating" ? "Verifying attendance..." : "Submit attendance"} <ArrowUpRight size={16} />
            </button>
          </form>
        )}
        <p className="student-footnote"><ShieldCheck size={14} /> GPS checks reduce proxy attendance but cannot guarantee physical presence or prevent location spoofing.</p>
      </section>
      <footer className="student-footer">© 2026 ClassAttendance · Built for better classrooms</footer>
    </main>
  );
}

