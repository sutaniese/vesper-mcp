/**
 * Rate limiting and retry utilities for API requests
 */

export interface RetryOptions {
    maxRetries?: number;
    initialDelay?: number;
    maxDelay?: number;
    exponentialBase?: number;
    jitter?: boolean;
}

const DEFAULT_OPTIONS: Required<RetryOptions> = {
    maxRetries: 5,
    initialDelay: 1000, // 1 second
    maxDelay: 60000, // 60 seconds
    exponentialBase: 2,
    jitter: true
};

/**
 * Calculate delay with exponential backoff and optional jitter
 */
function calculateDelay(attempt: number, options: Required<RetryOptions>): number {
    const exponentialDelay = options.initialDelay * Math.pow(options.exponentialBase, attempt);
    const delay = Math.min(exponentialDelay, options.maxDelay);
    
    if (options.jitter) {
        // Add random jitter (0-20% of delay) to avoid thundering herd
        const jitterAmount = delay * 0.2 * Math.random();
        return Math.floor(delay + jitterAmount);
    }
    
    return Math.floor(delay);
}

/**
 * Extract Retry-After header value from response or error
 */
function getRetryAfter(response: Response | null): number | null {
    if (!response) return null;
    
    const retryAfter = response.headers.get('Retry-After');
    if (!retryAfter) return null;
    
    // Retry-After can be a number of seconds or an HTTP date
    const seconds = parseInt(retryAfter, 10);
    if (!isNaN(seconds)) {
        return seconds * 1000; // Convert to milliseconds
    }
    
    // Try parsing as HTTP date
    const date = Date.parse(retryAfter);
    if (!isNaN(date)) {
        return Math.max(0, date - Date.now());
    }
    
    return null;
}

/**
 * Check if error is a rate limit error (429)
 */
function isRateLimitError(error: any): boolean {
    if (error?.status === 429) return true;
    if (error?.response?.status === 429) return true;
    if (error?.message?.includes('rate limit')) return true;
    if (error?.message?.includes('429')) return true;
    return false;
}

/**
 * Sleep for specified milliseconds
 */
function sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Retry a function with exponential backoff on rate limit errors
 */
export async function retryWithBackoff<T>(
    fn: () => Promise<T>,
    options: RetryOptions = {}
): Promise<T> {
    const opts = { ...DEFAULT_OPTIONS, ...options };
    let lastError: any;
    let response: Response | null = null;
    
    for (let attempt = 0; attempt <= opts.maxRetries; attempt++) {
        try {
            const result = await fn();
            return result;
        } catch (error: any) {
            lastError = error;
            
            // Extract response if available
            if (error?.response) {
                response = error.response;
            }
            
            // Only retry on rate limit errors
            if (!isRateLimitError(error)) {
                throw error;
            }
            
            // Don't retry on last attempt
            if (attempt >= opts.maxRetries) {
                break;
            }
            
            // Calculate delay
            let delay = getRetryAfter(response);
            if (!delay) {
                delay = calculateDelay(attempt, opts);
            }
            
            console.error(`[Rate Limiter] Rate limited (attempt ${attempt + 1}/${opts.maxRetries + 1}). Waiting ${delay}ms...`);
            await sleep(delay);
        }
    }
    
    throw lastError;
}

/**
 * Add a delay between requests to avoid hitting rate limits
 */
export async function delayBetweenRequests(ms: number = 500): Promise<void> {
    await sleep(ms);
}

/**
 * Rate-limited fetch wrapper with automatic retry
 */
export async function rateLimitedFetch(
    url: string,
    options: RequestInit = {},
    retryOptions: RetryOptions = {}
): Promise<Response> {
    return retryWithBackoff(async () => {
        const response = await fetch(url, options);
        
        if (response.status === 429) {
            const error: any = new Error(`Rate limit exceeded: ${response.status}`);
            error.status = 429;
            error.response = response;
            throw error;
        }
        
        if (!response.ok) {
            const error: any = new Error(`HTTP error: ${response.status}`);
            error.status = response.status;
            error.response = response;
            throw error;
        }
        
        return response;
    }, retryOptions);
}

