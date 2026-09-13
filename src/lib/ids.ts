/** Stable client identity for logged-out personalization (NOT a fingerprint). */
export function getClientId(): string {
  if (typeof window === "undefined") return "ssr";
  let id = localStorage.getItem("gd_client");
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem("gd_client", id);
  }
  return id;
}

/** Per-tab session id — powers same-session adaptation. */
export function getSessionId(): string {
  if (typeof window === "undefined") return "ssr";
  let id = sessionStorage.getItem("gd_session");
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem("gd_session_seen", id);
    sessionStorage.setItem("gd_session", id);
  }
  return id;
}
