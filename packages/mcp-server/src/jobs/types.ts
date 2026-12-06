export type JobType = "prepare" | "clean" | "split" | "fusion" | "monitoring";
export type JobStatus = "pending" | "queued" | "running" | "completed" | "failed" | "retrying" | "cancelled";

export interface Job {
    id: string;
    type: JobType;
    status: JobStatus;
    priority: number; // Higher is better (e.g. 10 for Pro, 0 for Free)
    progress: number;
    status_text: string;
    result_url?: string;
    error?: string;
    attempts: number;
    max_attempts: number;
    created_at: string;
    updated_at: string;
    metadata?: string; // Additional context as JSON
}
