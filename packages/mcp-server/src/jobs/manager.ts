import { withDeadline } from "./context.js";
import { v4 as uuidv4 } from "uuid";
import { EventEmitter } from "events";
import { Job, JobStatus, JobType } from "./types.js";
import { MetadataStore } from "../metadata/store.js";
import { QueueService } from "./queue.js";
import { ObservabilityService } from "../monitoring/observability.js";

export class JobManager extends EventEmitter {
    private static instance: JobManager;
    private queue: QueueService;
    private stats: ObservabilityService;
    private maxConcurrency: number = 2;
    private activeWorkers: number = 0;
    private controllers = new Map<string, AbortController>();
    private readonly timeoutMs = Number(process.env.VESPER_JOB_TIMEOUT_MS) || 900_000;

    public getJob(id: string): Job | null {
        const job = this.store.getJob(id);
        if (job && !["completed", "failed", "cancelled"].includes(job.status) && Date.now() - Date.parse(job.created_at) > this.timeoutMs) {
            this.updateJob(id, { status: "failed", status_text: "Job timed out", error: `Job timed out after ${this.timeoutMs}ms` });
            this.controllers.get(id)?.abort(new Error("Job timed out"));
            this.queue.remove(id);
            return this.store.getJob(id);
        }
        return job;
    }

    public cancelJob(id: string): Job {
        const job = this.store.getJob(id);
        if (!job) throw new Error(`Job not found: ${id}`);
        if (["completed", "failed", "cancelled"].includes(job.status)) return job;
        this.updateJob(id, { status: "cancelled", status_text: "Cancelled by caller", error: "Job cancelled" });
        this.controllers.get(id)?.abort(new Error("Job cancelled"));
        this.queue.remove(id);
        return this.store.getJob(id)!;
    }

    private constructor(private store: MetadataStore, stats?: ObservabilityService) {
        super();
        this.queue = new QueueService();
        this.stats = stats || new ObservabilityService();
    }

    public static getInstance(store: MetadataStore, stats?: ObservabilityService): JobManager {
        if (!JobManager.instance) {
            JobManager.instance = new JobManager(store, stats);
        }
        return JobManager.instance;
    }

    /**
     * Set max parallel workers
     */
    public setConcurrency(count: number) {
        this.maxConcurrency = count;
    }

    /**
     * Create a new job and add it to the priority queue
     */
    public createJob(type: JobType, priority: number = 0, metadata?: any, maxAttempts: number = 3): Job {
        const now = new Date().toISOString();
        const job: Job = {
            id: uuidv4(),
            type,
            status: "pending",
            priority,
            progress: 0,
            status_text: "Job created",
            attempts: 0,
            max_attempts: maxAttempts,
            created_at: now,
            updated_at: now,
            metadata: metadata ? JSON.stringify(metadata) : undefined
        };

        this.store.saveJob(job);
        this.queue.enqueue(job);
        this.emit("jobCreated", job);

        // Start processing background queue
        this.processQueue();

        return job;
    }

    /**
     * Background loop to process queued jobs
     */
    private async processQueue() {
        if (this.activeWorkers >= this.maxConcurrency) return;

        const job = this.queue.dequeue();
        if (!job) return;

        if (this.store.getJob(job.id)?.status === "cancelled") { this.processQueue(); return; }
        const controller = new AbortController();
        this.controllers.set(job.id, controller);
        this.activeWorkers++;
        this.updateJob(job.id, { status: "running", status_text: "Picked up by worker" });

        const startTime = Date.now();

        const listeners = this.listenerCount("processJob");
        console.error(`[JobManager] Emitting processJob for ${job.id}. Active listeners: ${listeners}`);

        // In a real system, we'd have a registry of handlers for each JobType.
        // For now, we emit an event so the orchestrator can run it.
        if (!listeners) {
            this.updateJob(job.id, { status: "failed", error: "No job handler registered", status_text: "No job handler registered" });
            this.controllers.delete(job.id);
            this.queue.finalize(job.id);
            this.activeWorkers--;
            this.processQueue();
            return;
        }
        this.emit("processJob", job, async (jobExecutionTask: () => Promise<string | void>) => {
            console.error(`[JobManager] Wrapper received jobExecutionTask: ${typeof jobExecutionTask}`);
            if (typeof jobExecutionTask !== 'function') {
                console.error(`[JobManager] Error: jobExecutionTask is NOT a function! It is: ${typeof jobExecutionTask}`);
                this.updateJob(job.id, {
                    status: "failed",
                    status_text: "Internal error: jobExecutionTask is not a function"
                });
                this.controllers.delete(job.id);
                this.queue.finalize(job.id);
                this.activeWorkers--;
                this.processQueue();
                return;
            }

            try {
                const resultUrl = await withDeadline(jobExecutionTask, this.timeoutMs, controller);
                const duration = Date.now() - startTime;

                this.updateJob(job.id, {
                    status: "completed",
                    progress: 100,
                    status_text: "Completed successfully",
                    result_url: resultUrl || undefined
                });

                this.stats.recordJobSuccess(job.type, duration);
            } catch (error: any) {
                if (controller.signal.aborted) {
                    if (this.store.getJob(job.id)?.status !== "cancelled") {
                        this.updateJob(job.id, { status: "failed", status_text: error.message, error: error.message });
                    }
                } else if (this.queue.shouldRetry(job)) {
                    this.updateJob(job.id, {
                        status: "retrying",
                        status_text: `Failed: ${error.message}. Retrying...`
                    });
                } else {
                    this.updateJob(job.id, {
                        status: "failed",
                        status_text: "Max retries exceeded",
                        error: error.message || String(error)
                    });
                    this.stats.recordJobFailure(job.type, error);
                }
            } finally {
                this.controllers.delete(job.id);
                this.queue.finalize(job.id);
                this.activeWorkers--;
                this.processQueue(); // Look for next job
            }
        });

        // Try to start another worker if capacity allows
        this.processQueue();
    }


    /**
     * Update job status and progress
     */
    public updateJob(id: string, updates: Partial<Job>) {
        const job = this.store.getJob(id);
        if (!job) return;
        // Late progress/results from an aborted worker must never resurrect a terminal job.
        if (["completed", "failed", "cancelled"].includes(job.status)) return;

        // Correctly handle metadata update if it's an object
        if (updates.metadata && typeof updates.metadata !== 'string') {
            updates.metadata = JSON.stringify(updates.metadata);
        }

        const updatedJob: Job = {
            ...job,
            ...updates,
            updated_at: new Date().toISOString()
        };

        this.store.saveJob(updatedJob);
        this.emit("jobUpdated", updatedJob);
    }
}
