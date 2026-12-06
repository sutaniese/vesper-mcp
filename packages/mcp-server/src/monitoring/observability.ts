export interface MetricRecord {
    count: number;
    sum: number; // For average calculation
    min: number;
    max: number;
}

export interface ErrorTracker {
    captureException(error: Error, context?: any): void;
    captureMessage(message: string, level?: "info" | "warning" | "error"): void;
}

export class MockErrorTracker implements ErrorTracker {
    public exceptions: { error: Error; context?: any }[] = [];
    public messages: { message: string; level: string }[] = [];

    captureException(error: Error, context?: any) {
        console.error(`[ErrorTracker] Exception captured: ${error.message}`);
        this.exceptions.push({ error, context });
    }

    captureMessage(message: string, level: "info" | "warning" | "error" = "info") {
        console.error(`[ErrorTracker] Message captured (${level}): ${message}`);
        this.messages.push({ message, level });
    }
}

export class ObservabilityService {
    private jobSuccessCounter: Map<string, number> = new Map();
    private jobFailureCounter: Map<string, number> = new Map();
    private jobDurationHistogram: Map<string, MetricRecord> = new Map();

    constructor(private errorTracker: ErrorTracker = new MockErrorTracker()) { }

    public recordJobSuccess(type: string, durationMs: number) {
        // Increment success counter
        this.jobSuccessCounter.set(type, (this.jobSuccessCounter.get(type) || 0) + 1);

        // Record duration
        this.updateMetricRecord(type, durationMs);
    }

    public recordJobFailure(type: string, error: Error) {
        // Increment failure counter
        this.jobFailureCounter.set(type, (this.jobFailureCounter.get(type) || 0) + 1);

        // Track error
        this.errorTracker.captureException(error, { jobType: type });
    }

    public getPrometheusMetrics(): string {
        let out = "# HELP jobs_processed_total Total number of jobs successfully processed\n";
        out += "# TYPE jobs_processed_total counter\n";
        for (const [type, count] of this.jobSuccessCounter) {
            out += `jobs_processed_total{type="${type}"} ${count}\n`;
        }

        out += "\n# HELP jobs_failed_total Total number of failed jobs\n";
        out += "# TYPE jobs_failed_total counter\n";
        for (const [type, count] of this.jobFailureCounter) {
            out += `jobs_failed_total{type="${type}"} ${count}\n`;
        }

        out += "\n# HELP job_duration_seconds_sum Latency of job processing in seconds\n";
        out += "# TYPE job_duration_seconds_sum counter\n";
        for (const [type, record] of this.jobDurationHistogram) {
            out += `job_duration_seconds_sum{type="${type}"} ${record.sum / 1000}\n`;
            out += `job_duration_seconds_count{type="${type}"} ${record.count}\n`;
            out += `job_duration_seconds_max{type="${type}"} ${record.max / 1000}\n`;
        }

        return out;
    }

    public getStats() {
        const stats: any = {};
        for (const [type, record] of this.jobDurationHistogram) {
            stats[type] = {
                successCount: this.jobSuccessCounter.get(type) || 0,
                failureCount: this.jobFailureCounter.get(type) || 0,
                avgDuration: (record.sum / record.count).toFixed(2) + "ms",
                maxDuration: record.max + "ms"
            };
        }
        return stats;
    }

    private updateMetricRecord(type: string, value: number) {
        let record = this.jobDurationHistogram.get(type);
        if (!record) {
            record = { count: 0, sum: 0, min: value, max: value };
            this.jobDurationHistogram.set(type, record);
        }

        record.count++;
        record.sum += value;
        record.min = Math.min(record.min, value);
        record.max = Math.max(record.max, value);
    }
}
