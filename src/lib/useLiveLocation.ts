import { useEffect, useRef, useState } from "react";

const RECENT_MS = 30_000;

// Watches the phone's location while `enabled` is true. It keeps the last 30
// seconds of readings so a check-in can use the most accurate recent one
// without making the student wait again.
export function useLiveLocation(enabled: boolean) {
  const latestRef = useRef<GeolocationPosition | null>(null);
  const recentRef = useRef<GeolocationPosition[]>([]);
  const [hasFix, setHasFix] = useState(false);
  const [fixCount, setFixCount] = useState(0);
  const [accuracyM, setAccuracyM] = useState<number | null>(null);
  const [errorCode, setErrorCode] = useState<number | null>(null);

  useEffect(() => {
    if (!enabled) return;
    if (!navigator.geolocation) {
      setErrorCode(0);
      return;
    }
    setErrorCode(null);
    const watchId = navigator.geolocation.watchPosition(
      (position) => {
        latestRef.current = position;
        const now = Date.now();
        recentRef.current = [...recentRef.current.filter((item) => now - item.timestamp < RECENT_MS), position];
        setHasFix(true);
        setFixCount((count) => count + 1);
        setAccuracyM(position.coords.accuracy);
        setErrorCode(null);
      },
      (error) => {
        // A timeout only means the next reading is slow; keep waiting.
        if (error.code !== 3) setErrorCode(error.code);
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 30_000 },
    );
    return () => navigator.geolocation.clearWatch(watchId);
  }, [enabled]);

  function bestRecent(): GeolocationPosition | null {
    const now = Date.now();
    let best: GeolocationPosition | null = null;
    for (const item of recentRef.current) {
      if (now - item.timestamp < RECENT_MS && (!best || item.coords.accuracy < best.coords.accuracy)) best = item;
    }
    return best;
  }

  return { latestRef, hasFix, fixCount, accuracyM, errorCode, bestRecent };
}
