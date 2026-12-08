// A random identifier kept in this browser. It is used (hashed on the server)
// to stop one browser checking in several students for the same session.
let memoryKey = "";

export function getDeviceKey(): string {
  let key = memoryKey;
  try {
    key = localStorage.getItem("classattendance:device-key") ?? key;
  } catch {
    // Continue with the in-memory identifier when browser storage is blocked.
  }
  if (!key) {
    if (!globalThis.crypto?.getRandomValues) {
      throw new Error("This browser can't create a secure check-in identifier. Update your browser and try again.");
    }
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    key = Array.from(bytes).map((byte) => byte.toString(16).padStart(2, "0")).join("");
    try {
      localStorage.setItem("classattendance:device-key", key);
    } catch {
      // The in-memory key stays stable for retries on this page.
    }
  }
  memoryKey = key;
  return key;
}
