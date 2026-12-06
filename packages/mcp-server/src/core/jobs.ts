import { partialProblem } from "../sources/errors.js";
import { redact } from "../config/keys.js";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { withDeadline } from "../jobs/context.js";
import { dataRoot, readJson, writeJson } from "./storage.js";
import { result, type Result } from "./contracts.js";
export interface Job {
  id: string;
  tool: string;
  state: string;
  pid: number;
  created_at: string;
  updated_at: string;
  result?: Result;
  error?: string;
}
const terminal = new Set(["succeeded", "partial", "failed", "cancelled"]);
export class Jobs {
  private queue: Array<{ job: Job; task: () => Promise<Result> }> = [];
  private controllers = new Map<string, AbortController>();
  private active = 0;
  private closing = false;
  private directory: string;
  constructor(
    root = dataRoot(),
    private timeout = Number(process.env.VESPER_JOB_TIMEOUT_MS) || 900_000
  ) {
    this.directory = path.join(root, "jobs");
    fs.mkdirSync(this.directory, { recursive: true });
    for (const job of this.list(Number.MAX_SAFE_INTEGER)) {
      if (terminal.has(job.state)) continue;
      try {
        process.kill(job.pid, 0);
      } catch {
        job.state = "failed";
        job.error = "interrupted";
        job.result = { ...result(), status: "failed", error: "interrupted" };
        this.save(job);
      }
    }
  }
  private file(id: string) {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error(`Invalid job_id: ${id}`);
    return path.join(this.directory, id + ".json");
  }
  private save(job: Job) {
    job.updated_at = new Date().toISOString();
    writeJson(this.file(job.id), job);
  }
  get(id: string): Job {
    const job = readJson<Job | null>(this.file(id), null);
    if (!job) throw new Error(`Job not found: ${id}`);
    return job;
  }
  list(limit = 20): Job[] {
    return fs
      .readdirSync(this.directory)
      .filter((f) => f.endsWith(".json"))
      .map((f) => readJson<Job>(path.join(this.directory, f), null as any))
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .slice(0, limit);
  }
  create(tool: string, task: () => Promise<Result>): Result {
    const job: Job = {
      id: randomUUID(),
      tool,
      state: "queued",
      pid: process.pid,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    this.save(job);
    this.queue.push({ job, task });
    setImmediate(() => this.drain());
    return {
      ...result({}, [], [], "vesper_job"),
      status: "queued",
      job_id: job.id,
      state: "queued",
    };
  }
  cancel(id: string): Job {
    const job = this.get(id);
    if (terminal.has(job.state)) return job;
    job.state = "cancelled";
    job.error = "Cancelled by caller";
    job.result = { ...result(), status: "failed", error: job.error };
    this.save(job);
    this.queue = this.queue.filter((x) => x.job.id !== id);
    this.controllers.get(id)?.abort(new Error(job.error));
    return job;
  }
  async shutdown() {
    this.closing = true;
    this.queue = [];
    for (const job of this.list(Number.MAX_SAFE_INTEGER)) {
      if (job.pid !== process.pid || terminal.has(job.state)) continue;
      job.state = "failed";
      job.error = "interrupted";
      job.result = { ...result(), status: "failed", error: "interrupted" };
      this.save(job);
      this.controllers.get(job.id)?.abort(new Error("interrupted"));
    }
    for (let i = 0; i < 100 && this.active; i++)
      await new Promise((r) => setTimeout(r, 10));
  }
  private drain() {
    if (this.closing) return;
    while (this.active < 2 && this.queue.length) {
      const { job, task } = this.queue.shift()!;
      if (terminal.has(this.get(job.id).state)) continue;
      this.active++;
      const controller = new AbortController();
      this.controllers.set(job.id, controller);
      job.state = "running";
      this.save(job);
      const poll = setInterval(() => {
        if (this.get(job.id).state === "cancelled")
          controller.abort(new Error("Cancelled by caller"));
      }, 250);
      void withDeadline(task, this.timeout, controller)
        .then((value) => {
          if (terminal.has(this.get(job.id).state)) return;
          job.state = value.status;
          job.result = value;
          this.save(job);
        })
        .catch((error) => {
          if (terminal.has(this.get(job.id).state)) return;
          const partial = partialProblem(error);
          job.state = partial ? "partial" : "failed";
          job.error = redact(error.message);
          job.result = partial || {
            ...result(),
            status: "failed",
            error: job.error,
          };
          this.save(job);
        })
        .finally(() => {
          clearInterval(poll);
          this.controllers.delete(job.id);
          this.active--;
          this.drain();
        });
    }
  }
  status(id: string): Result {
    const job = this.get(id);
    return {
      ...(job.result || result({}, [], [], "vesper_job")),
      job_id: id,
      state: job.state,
      data: { ...(job.result?.data || {}), job },
    };
  }
}
