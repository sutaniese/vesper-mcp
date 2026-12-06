import { Job, JobStatus } from "./types.js";

export class QueueService {
    private queue: Job[] = [];
    private running: Map<string, Job> = new Map();

    /**
     * Adds a job to the queue, sorted by priority.
     */
    public enqueue(job: Job) {
        job.status = "queued";
        this.queue.push(job);
        this.sortQueue();
    }

    /**
     * Gets the next job from the queue.
     */
    public dequeue(): Job | undefined {
        const job = this.queue.shift();
        if (job) {
            job.status = "running";
            this.running.set(job.id, job);
        }
        return job;
    }

    /**
     * Mark a job as finished (completed or failed permanently).
     */
    public remove(id: string) { this.queue = this.queue.filter(job => job.id !== id); }

    public finalize(id: string) {
        this.running.delete(id);
    }

    /**
     * Handles retry logic with exponential backoff (simulated).
     */
    public shouldRetry(job: Job): boolean {
        if (job.attempts < job.max_attempts) {
            job.attempts++;
            job.status = "retrying";
            // In a real system, we'd schedule this for later.
            // For now, we'll re-enqueue it immediately.
            this.enqueue(job);
            return true;
        }
        return false;
    }

    public getStats() {
        return {
            pending: this.queue.length,
            running: this.running.size,
            total: this.queue.length + this.running.size
        };
    }

    private sortQueue() {
        // Priority high to low, then created_at old to new
        this.queue.sort((a, b) => {
            if (b.priority !== a.priority) {
                return b.priority - a.priority;
            }
            return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
        });
    }
}
