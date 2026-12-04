import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";

const run = promisify(execFile);
const roles = new Set(["readiness-evidence", "delivery-app", "signed-in-cli"]);
const headerNames = ["x-ratelimit-limit", "x-ratelimit-remaining", "x-ratelimit-used", "x-ratelimit-reset", "x-ratelimit-resource", "retry-after", "x-github-request-id"];
// JSON escaping plus annotation/Markdown escaping: API data is never a command,
// HTML, a new log line or credential-bearing subprocess output.
const inert = value => String(value).slice(0, 900).replace(/[\u0000-\u001f\u007f<>&`*_[\]#!|%]/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);

export function sanitizedPath(path) {
  const [pathname, query = ""] = String(path).split("?", 2);
  const route = pathname.replace(/(\/labels\/)[^/]+/g, "$1REDACTED");
  const values = new URLSearchParams(query), kept = [];
  for (const [key, value] of values) {
    const safe = ["page", "per_page"].includes(key) && /^\d{1,5}$/.test(value)
      || key === "filter" && ["all", "latest"].includes(value)
      || key === "recursive" && value === "1"
      || ["ref", "head_sha"].includes(key) && /^[a-f0-9]{40}$/.test(value)
      || key === "state" && ["open", "closed", "all"].includes(value)
      || key === "status" && ["queued", "in_progress", "completed", "waiting", "pending"].includes(value)
      || key === "exclude_pull_requests" && ["true", "false"].includes(value);
    kept.push(safe ? `${key}=${value}` : "REDACTED");
  }
  return inert(`${route}${kept.length ? `?${kept.join("&")}` : ""}`);
}

export function sanitizedHeaders(input = {}) {
  const source = Object.fromEntries(Object.entries(input).map(([key, value]) => [key.toLowerCase(), String(value)]));
  return Object.fromEntries(headerNames.filter(key => source[key] != null).map(key => {
    const value = source[key];
    const safe = key === "retry-after" ? /^\d{1,10}$/.test(value) || /^[A-Za-z]{3}, \d\d [A-Za-z]{3} \d{4} \d\d:\d\d:\d\d GMT$/.test(value)
      : key === "x-ratelimit-resource" ? /^[a-z_]{1,40}$/.test(value)
      : key === "x-github-request-id" ? /^[a-zA-Z0-9:-]{1,120}$/.test(value) : /^\d{1,16}$/.test(value);
    return [key, safe ? value : "REDACTED"];
  }));
}

/** Parse gh --include on both success and failure, without retaining its stderr. */
export function parseIncludedResponse(stdout = "", fallbackStatus) {
  let rest = String(stdout), status = fallbackStatus, headers = {};
  while (/^HTTP\/[\d.]+ \d{3}\b/.test(rest)) {
    const end = /\r?\n\r?\n/.exec(rest);
    if (!end) break;
    const lines = rest.slice(0, end.index).split(/\r?\n/);
    status = Number(/^HTTP\/[\d.]+ (\d{3})/.exec(lines.shift())[1]);
    headers = Object.fromEntries(lines.flatMap(line => {
      const colon = line.indexOf(":");
      return colon > 0 ? [[line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim()]] : [];
    }));
    rest = rest.slice(end.index + end[0].length);
  }
  return { status, headers, body: rest };
}

export async function ghLabelRequest({ method, path, body, token }) {
  const child = run("gh", ["api", "--include", "-X", method, "-H", "X-GitHub-Api-Version: 2022-11-28", path,
    ...(body === undefined ? [] : ["--input", "-"])], { windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeout: 30_000,
    ...(token ? { env: { ...process.env, GH_TOKEN: token } } : {}) });
  if (body !== undefined) child.child.stdin.end(JSON.stringify(body));
  try { return parseIncludedResponse((await child).stdout); }
  catch (error) {
    const status = Number(error.stderr?.match(/\(HTTP (\d{3})\)/)?.[1]) || undefined;
    return parseIncludedResponse(error.stdout, status);
  }
}

export function formatApiError(error) {
  const info = error?.request;
  if (!info) return "";
  // Re-sanitize at every output boundary; callers may wrap/inject errors.
  const role = roles.has(info.credentialRole) ? info.credentialRole : "unknown";
  const headers = sanitizedHeaders(info.headers);
  const method = ["GET", "HEAD", "POST", "PATCH", "PUT", "DELETE"].includes(info.method) ? info.method : "UNKNOWN";
  // The stored path is already sanitized; never double-escape it on normal errors.
  const path = /^[a-zA-Z0-9/?.=,\\&:_-]+$/.test(info.path ?? "") ? info.path : "REDACTED";
  return `${method} ${path} [credential=${role}${Number.isInteger(error.status) ? `; HTTP ${error.status}` : ""}${Object.entries(headers).map(([key, value]) => `; ${key}=${value}`).join("")}; attempts=${Number.isInteger(info.attempts) ? info.attempts : 1}]`.slice(0, 1800);
}

function safeToRetry(method, path, body, guarded) {
  if (["GET", "HEAD"].includes(method)) return true;
  if (method === "POST" && path === "graphql" && /^query(?:\s|\()/.test(body?.query ?? "")) return true;
  if (guarded && method === "POST" && /^repos\/[^/]+\/[^/]+\/issues\/\d+\/comments$/.test(path)) return typeof body?.body === "string";
  if (guarded && method === "POST" && /^repos\/[^/]+\/[^/]+\/issues\/\d+\/labels$/.test(path)) {
    return body && Object.keys(body).join(",") === "labels" && Array.isArray(body.labels) && body.labels.length > 0 && body.labels.every(name => typeof name === "string");
  }
  // The assignment callers still confirm access/absence after a DELETE 404.
  return guarded && method === "DELETE" && /^repos\/[^/]+\/[^/]+\/issues\/\d+\/labels\/[^/]+$/.test(path);
}

export function createLabelApi({ token, credentialRole = "signed-in-cli", request = ghLabelRequest, report = console.log,
  sleep: wait = sleep, now = Date.now, random = Math.random, maxRetries = 2, maxWaitMs = 300_000, maxElapsedMs = 240_000 } = {}) {
  if (!roles.has(credentialRole)) throw new Error("invalid label credential role");
  return async (method, path, body, { beforeRetry } = {}) => {
    // These are trusted relative routes, not URLs or gh options. Never accept a
    // credential-bearing host or control character from an accidental caller.
    if (!["GET", "HEAD", "POST", "PATCH", "PUT", "DELETE"].includes(method) || typeof path !== "string"
      || !/^(?:repos\/|graphql$)/.test(path) || /[\r\n\0]/.test(path)) throw new Error("invalid label API request");
    const started = now(); let waited = 0;
    for (let attempt = 0; ; attempt++) {
      let response;
      try { response = await request({ method, path, body, token }); }
      catch { response = {}; } // Never retain raw transport exceptions or credentials.
      const { status, headers = {}, body: content } = response ?? {};
      if (Number.isInteger(status) && status >= 200 && status < 300) {
        if (typeof content !== "string") return content ?? null;
        try { return content.trim() ? JSON.parse(content) : null; }
        catch { throw new Error("GitHub label API returned invalid JSON"); }
      }
      const safeHeaders = sanitizedHeaders(headers);
      let message = "";
      try { message = typeof content === "string" ? JSON.parse(content)?.message : content?.message; } catch { /* classifier only */ }
      const primary = safeHeaders["x-ratelimit-remaining"] === "0";
      const secondary = !primary && (status === 429 || status === 403 && (safeHeaders["retry-after"] != null && safeHeaders["retry-after"] !== "REDACTED" || /secondary rate limit|abuse detection/i.test(message ?? "")));
      const error = Object.assign(new Error(status ? `GitHub label API returned HTTP ${status}` : "GitHub label API request failed"), {
        ...(Number.isInteger(status) ? { status } : {}), secondaryRateLimit: secondary, primaryRateLimit: primary,
        request: { method, path: sanitizedPath(path), credentialRole, headers: safeHeaders, attempts: attempt + 1 },
      });
      if ([401, 403, 429].includes(status)) report(`::notice::GitHub label API request refused: ${formatApiError(error)}.`);
      if (!secondary || !safeToRetry(method, path, body, typeof beforeRetry === "function") || attempt >= maxRetries) throw error;
      const retryAfter = safeHeaders["retry-after"];
      const instructed = /^\d+$/.test(retryAfter ?? "") ? Number(retryAfter) * 1000 : Date.parse(retryAfter ?? "") - now();
      const minimum = Number.isFinite(instructed) && instructed > 0 ? instructed : 60_000;
      const delay = Math.ceil(Math.max(minimum, 60_000 * 2 ** attempt) + 6000 * Math.max(0, Math.min(1, random())));
      // Respect the server's lower bound; a budget never licenses retrying early.
      if (waited + delay > maxWaitMs || Math.max(now() - started, waited) + delay + 30_000 > maxElapsedMs) {
        report(`::notice::Secondary rate-limit retry budget exhausted; no early retry: ${formatApiError(error)}.`);
        throw error;
      }
      report(`::notice::Secondary rate limit; backoff ${delay}ms before attempt ${attempt + 2}: ${formatApiError(error)}.`);
      await wait(delay); waited += delay;
      if (beforeRetry) {
        const guard = await beforeRetry();
        if (guard?.done === true) return guard.value;
        if (guard !== true) {
          report(`::notice::Secondary-limit write retry declined by fresh-state guard: ${formatApiError(error)}.`);
          throw error;
        }
      }
      if (now() - started >= maxElapsedMs) throw error;
    }
  };
}
