export type CircuitBreakerState = "closed" | "open" | "half_open";

export class CircuitBreaker {
    private state: CircuitBreakerState = "closed";
    private consecutiveFailures = 0;
    private openUntilMs = 0;

    constructor(
        private readonly name: string,
        private readonly options: {
            failureThreshold: number; // consecutive failures to open
            openDurationMs: number; // how long to stay open
            halfOpenSuccessesToClose: number; // successes needed to close after half-open
        }
    ) { }

    private halfOpenSuccesses = 0;

    canAttempt(): boolean {
        if (this.state === "closed") return true;
        if (this.state === "open") {
            if (Date.now() >= this.openUntilMs) {
                this.state = "half_open";
                this.halfOpenSuccesses = 0;
                return true;
            }
            return false;
        }
        return true; // half_open
    }

    onSuccess(): void {
        if (this.state === "half_open") {
            this.halfOpenSuccesses++;
            if (this.halfOpenSuccesses >= this.options.halfOpenSuccessesToClose) {
                this.state = "closed";
                this.consecutiveFailures = 0;
                this.openUntilMs = 0;
            }
            return;
        }

        this.consecutiveFailures = 0;
        this.state = "closed";
    }

    onFailure(): void {
        if (this.state === "half_open") {
            this.trip();
            return;
        }

        this.consecutiveFailures++;
        if (this.consecutiveFailures >= this.options.failureThreshold) {
            this.trip();
        }
    }

    private trip(): void {
        this.state = "open";
        this.openUntilMs = Date.now() + this.options.openDurationMs;
        this.consecutiveFailures = 0;
        this.halfOpenSuccesses = 0;
        console.error(`[CircuitBreaker] Opened: ${this.name} (until ${new Date(this.openUntilMs).toISOString()})`);
    }

    getStatus(): { name: string; state: CircuitBreakerState; open_until?: string } {
        return {
            name: this.name,
            state: this.state,
            ...(this.state === "open" ? { open_until: new Date(this.openUntilMs).toISOString() } : {}),
        };
    }
}

