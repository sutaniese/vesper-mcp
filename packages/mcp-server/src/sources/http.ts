import fs from "node:fs";
import { getKey, redact } from "../config/keys.js";
import { HttpError } from "./errors.js";
import { jobSignal, assertJobActive } from "../jobs/context.js";
const pkg = JSON.parse(
  fs.readFileSync(new URL("../../package.json", import.meta.url), "utf8")
);
const repository = (
  typeof pkg.repository === "string"
    ? pkg.repository
    : pkg.repository?.url || "https://github.com/vesper/mcp-server"
)
  .replace(/^git\+/, "")
  .replace(/\.git$/, "");
export const userAgent = `vesper/${pkg.version} (+${repository})`;
export function endpoint(source: string, fallback: string) {
  return (
    process.env[`VESPER_${source.replace(/-/g, "_").toUpperCase()}_API_URL`] ||
    fallback
  );
}
export const hfBase = () => endpoint("hf", "https://huggingface.co");
export const hfData = () =>
  process.env.VESPER_HF_DATASETS_URL ||
  "https://datasets-server.huggingface.co";
export const kaggleBase = () =>
  endpoint("kaggle", "https://www.kaggle.com/api/v1");
export function authHeaders(url: string): Record<string, string> {
  const u = new URL(url),
    headers: Record<string, string> = { "User-Agent": userAgent };
  if (
    u.origin === new URL(hfBase()).origin ||
    u.origin === new URL(hfData()).origin ||
    u.hostname.endsWith(".huggingface.co")
  ) {
    const key = getKey("hf");
    if (key) headers.Authorization = `Bearer ${key}`;
  }
  if (u.origin === new URL(kaggleBase()).origin) {
    const key = getKey("kaggle");
    if (key) {
      if (key.startsWith("{")) {
        const parsed = JSON.parse(key);
        headers.Authorization =
          "Basic " +
          Buffer.from(`${parsed.username}:${parsed.key}`).toString("base64");
      } else headers.Authorization = `Bearer ${key}`;
    }
  }
  return headers;
}
const buckets = new Map<string, { tokens: number; updated: number }>();
export async function pace(
  id: string,
  requests: number,
  perSeconds: number,
  signal?: AbortSignal
) {
  const key = id + ":" + requests + ":" + perSeconds;
  const now = Date.now();
  const bucket = buckets.get(key) || { tokens: requests, updated: now };
  bucket.tokens = Math.min(
    requests,
    bucket.tokens +
      (Math.max(0, now - bucket.updated) * requests) / (perSeconds * 1000)
  );
  bucket.updated = now;
  bucket.tokens -= 1;
  buckets.set(key, bucket);
  const delay = Math.max(0, (-bucket.tokens * perSeconds * 1000) / requests);
  if (delay <= 0) return;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, delay);
    const abort = () => {
      clearTimeout(timer);
      reject(signal?.reason || new Error("Cancelled"));
    };
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
  });
}
export async function request(
  url: string,
  init: RequestInit = {},
  timeout = 10000
): Promise<Response> {
  assertJobActive();
  const signals = [
    AbortSignal.timeout(timeout),
    ...(jobSignal() ? [jobSignal()!] : []),
    ...(init.signal ? [init.signal] : []),
  ];
  const headers = new Headers(authHeaders(url));
  new Headers(init.headers).forEach((v, k) => headers.set(k, v));
  headers.set("User-Agent", userAgent);
  try {
    const response = await fetch(url, {
      ...init,
      headers,
      signal: AbortSignal.any(signals),
    });
    if (!response.ok) {
      const body =
        response.status === 412
          ? await response.json().catch(() => undefined)
          : undefined;
      throw new HttpError(
        response.status,
        url,
        response.headers.get("retry-after") || undefined,
        body
      );
    }
    return response;
  } catch (error: any) {
    if (error instanceof HttpError) throw error;
    throw new Error(redact(`${new URL(url).hostname}: ${error.message}`));
  }
}
export async function getJson(
  url: string,
  init: RequestInit = {}
): Promise<any> {
  return (await request(url, init)).json();
}
export async function getText(
  url: string,
  init: RequestInit = {}
): Promise<string> {
  return (await request(url, init)).text();
}
