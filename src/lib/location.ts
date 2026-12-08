export type BestLocationOptions = {
  durationMs?: number;
  targetAccuracyM?: number;
  onProgress?: (position: GeolocationPosition) => void;
};

export function getBestLocation({
  durationMs = 18000,
  targetAccuracyM = 25,
  onProgress,
}: BestLocationOptions = {}): Promise<GeolocationPosition> {
  if (!navigator.geolocation) {
    return Promise.reject(new Error("Location services aren't available in this browser."));
  }

  return new Promise((resolve, reject) => {
    let watchId: number | null = null;
    let best: GeolocationPosition | null = null;
    let settled = false;
    let timer: ReturnType<typeof setTimeout>;

    const finish = (error?: GeolocationPositionError) => {
      if (settled) return;
      settled = true;
      if (watchId !== null) navigator.geolocation.clearWatch(watchId);
      clearTimeout(timer);
      if (best) resolve(best);
      else reject(error ?? new Error("We couldn't determine your location. Turn on device location and try again."));
    };

    timer = setTimeout(() => finish(), durationMs);
    watchId = navigator.geolocation.watchPosition(
      (position) => {
        if (!best || position.coords.accuracy < best.coords.accuracy) best = position;
        onProgress?.(best);
        if (position.coords.accuracy <= targetAccuracyM) finish();
      },
      (error) => {
        if (error.code === 1) finish(error);
      },
      { enableHighAccuracy: true, timeout: durationMs + 5000, maximumAge: 0 },
    );
  });
}
