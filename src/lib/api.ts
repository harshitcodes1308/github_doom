import { getClientId, getSessionId } from "./ids";

/** API client: every request carries the anonymous identity headers. */
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    ...(init.headers as Record<string, string>),
    "X-Client-Id": getClientId(),
    "X-Session-Id": getSessionId(),
  };
  if (init.body) headers["Content-Type"] = "application/json";
  const res = await fetch(path, { ...init, headers });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    const err = new Error(body.error || `http_${res.status}`) as Error & { status: number };
    err.status = res.status;
    throw err;
  }
  return (res.status === 204 ? (undefined as T) : ((await res.json()) as T));
}
