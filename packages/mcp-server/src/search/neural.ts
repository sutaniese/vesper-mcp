import * as modules from "node:module";
import { fileURLToPath } from "node:url";
import { getVesperDataRoot } from "../utils/python-runtime.js";
import { fork, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { jobSignal } from "../jobs/context.js";
import { readVector, validVector } from "./vector-cache.js";
export interface VectorStats {
  cache_hits: number;
  cache_misses: number;
  computed_vectors: number;
  query_cached: boolean;
}
export interface NeuralOptions {
  budgetMs?: number;
  signal?: AbortSignal;
  onStats?: (stats: VectorStats) => void;
}
export const neuralBudgetError = (ms: number) =>
  Object.assign(
    new Error(
      `Neural ranking timed out after ${ms}ms. Increase VESPER_EMBEDDING_BUDGET_MS (for example 40000) to allow more neural ranking time.`
    ),
    { code: "NEURAL_BUDGET_EXCEEDED" }
  );
let worker: ChildProcess | undefined;
let serial = 0;
const pending = new Map<
  number,
  {
    resolve: (v: number[][]) => void;
    reject: (e: Error) => void;
    cleanup: () => void;
    progress: (phase: string) => void;
  }
>();
function stop(reason: Error | string, synchronous = false) {
  const child = worker;
  worker = undefined;
  for (const p of pending.values()) {
    p.cleanup();
    p.reject(typeof reason === "string" ? new Error(reason) : reason);
  }
  pending.clear();
  if (!child?.pid) return;
  if (process.platform === "win32") {
    if (synchronous)
      spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
        timeout: 3000,
      });
    else {
      const killer = spawn(
        "taskkill",
        ["/pid", String(child.pid), "/T", "/F"],
        { stdio: "ignore", windowsHide: true }
      );
      killer.on("error", () => child.kill("SIGKILL"));
      killer.unref();
      const lastResort = setTimeout(() => child.kill("SIGKILL"), 1000);
      lastResort.unref();
    }
  } else {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
  }
}
process.once("exit", () => stop("Server stopped", true));
function start() {
  if (worker) return worker;
  const child = fork(new URL("./embedding-worker.js", import.meta.url), [], {
    stdio: ["ignore", "ignore", "inherit", "ipc"],
    ...(typeof modules.register === "function"
      ? {}
      : {
          execArgv: [
            ...process.execArgv,
            "--experimental-loader",
            fileURLToPath(new URL("./text-only-loader.js", import.meta.url)),
          ],
        }),
    detached: process.platform !== "win32",
  });
  worker = child;
  child.unref();
  child.channel?.unref();
  child.on("message", (message: any) => {
    const p = pending.get(message.id);
    if (!p) return;
    if (message.phase) {
      p.progress(message.phase);
      return;
    }
    pending.delete(message.id);
    p.cleanup();
    if (message.error) {
      stop("Embedding worker reset after failure");
      p.reject(new Error(message.error));
    } else p.resolve(message.vectors);
  });
  child.on("error", () => {
    if (worker === child) stop("Embedding worker unavailable");
  });
  child.on("exit", () => {
    if (worker === child) stop("Embedding worker exited");
  });
  return child;
}
export async function neuralVectors(
  texts: string[],
  options: NeuralOptions = {}
): Promise<number[][]> {
  const cached = texts.map(readVector),
    missing = [...new Set(texts.filter((_, i) => !cached[i]))];
  const stats: VectorStats = {
    cache_hits: cached.filter(Boolean).length,
    cache_misses: missing.length,
    computed_vectors: 0,
    query_cached: !!cached[0],
  };
  options.onStats?.(stats);
  if (!missing.length) return cached as number[][];
  const began = performance.now(),
    child = start(),
    id = ++serial;
  const signals = [
    ...(jobSignal() ? [jobSignal()!] : []),
    ...(options.signal ? [options.signal] : []),
  ];
  const signal = signals.length ? AbortSignal.any(signals) : undefined;
  const vectors = await new Promise<number[][]>((resolve, reject) => {
    let phase = "worker startup";
    let timer: ReturnType<typeof setTimeout>;
    const cancelled = () =>
      stop(
        signal?.reason instanceof Error
          ? signal.reason
          : new Error("Embedding request cancelled")
      );
    const deadline = () =>
      stop(
        options.budgetMs !== undefined
          ? neuralBudgetError(options.budgetMs)
          : new Error(
              phase === "extra-install"
                ? `Extra install timed out. Run npm install --prefix "${getVesperDataRoot()}/node-extras/text" @xenova/transformers@2.17.2 --ignore-scripts --include=optional, then retry.`
                : `Embedding ${phase} timed out; increase VESPER_EMBEDDING_TIMEOUT_MS and retry.`
            )
      );
    const progress = (value: string) => {
      phase = value;
      if (options.budgetMs !== undefined) return;
      clearTimeout(timer);
      timer = setTimeout(
        deadline,
        value === "extra-install"
          ? Number(process.env.VESPER_EXTRA_INSTALL_TIMEOUT_MS) || 120000
          : Number(process.env.VESPER_EMBEDDING_TIMEOUT_MS) || 30000
      );
    };
    pending.set(id, {
      resolve,
      reject,
      progress,
      cleanup: () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancelled);
      },
    });
    if (options.budgetMs !== undefined)
      timer = setTimeout(
        deadline,
        Math.max(1, options.budgetMs - (performance.now() - began))
      );
    else progress(phase);
    signal?.addEventListener("abort", cancelled, { once: true });
    if (signal?.aborted) {
      cancelled();
      return;
    }
    child.send({ id, texts: missing });
  });
  if (vectors.length !== missing.length || !vectors.every(validVector))
    throw new Error("Invalid neural vectors returned");
  stats.computed_vectors = missing.length;
  options.onStats?.(stats);
  const computed = new Map(missing.map((text, i) => [text, vectors[i]]));
  return texts.map((text, i) => cached[i] || computed.get(text)!);
}
