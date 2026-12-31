import { createHash, timingSafeEqual } from "node:crypto";

type UpgradeAuthorization = { ok: true; since: number; replayJsonl?: true } | { ok: false; status: 400 | 401 | 403; reason: string };
const digest = (token: string) => createHash("sha256").update(token).digest();

export function authorizeUpgrade({ url, headers }: { url?: string; headers: { host?: string | string[]; origin?: string | string[] } },
  { token, port, allowedOrigins = [] }: { token: string; port: number; allowedOrigins?: readonly string[] }): UpgradeAuthorization {
  let params: URLSearchParams;
  try { params = new URL(url ?? "/", "http://127.0.0.1").searchParams; }
  catch { return { ok: false, status: 400, reason: "Invalid connection URL." }; }
  const supplied = params.get("token");
  if (supplied === null || !timingSafeEqual(digest(supplied), digest(token))) {
    return { ok: false, status: 401, reason: "Missing or invalid token." };
  }
  const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  if (!hosts.some(host => host === headers.host)) return { ok: false, status: 403, reason: "Host header not allowed." };
  if (headers.origin !== undefined && ![...hosts.map(host => `http://${host}`), ...allowedOrigins].some(origin => origin === headers.origin)) {
    return { ok: false, status: 403, reason: "Origin not allowed." };
  }
  const cursor = params.get("since"), since = Number(cursor);
  if (cursor !== null && (!/^\d+$/.test(cursor) || !Number.isSafeInteger(since))) {
    return { ok: false, status: 400, reason: "Invalid since parameter." };
  }
  return params.get("replay") === "jsonl" ? { ok: true, since, replayJsonl: true } : { ok: true, since };
}
