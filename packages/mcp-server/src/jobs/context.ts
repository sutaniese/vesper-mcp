import { AsyncLocalStorage } from "node:async_hooks";
const context = new AsyncLocalStorage<AbortSignal>();
export const jobSignal = () => context.getStore();
export function assertJobActive() { jobSignal()?.throwIfAborted(); }
export function runInJob<T>(signal: AbortSignal, task: () => Promise<T>): Promise<T> {
    return context.run(signal, task);
}
export async function withDeadline<T>(task: () => Promise<T>, timeoutMs: number, controller = new AbortController()): Promise<T> {
    const parent = jobSignal();
    const abortParent = () => controller.abort(parent?.reason);
    parent?.addEventListener("abort", abortParent, { once: true });
    if (parent?.aborted) abortParent();
    let onAbort: () => void;
    const aborted = new Promise<never>((_, reject) => {
        onAbort = () => reject(controller.signal.reason || new Error("Job cancelled"));
        controller.signal.addEventListener("abort", onAbort, { once: true });
        if (controller.signal.aborted) onAbort();
    });
    const timer = setTimeout(() => controller.abort(new Error(`Job timed out after ${timeoutMs}ms`)), timeoutMs);
    try { return await Promise.race([runInJob(controller.signal, task), aborted]); }
    finally {
        clearTimeout(timer);
        controller.signal.removeEventListener("abort", onAbort!);
        parent?.removeEventListener("abort", abortParent);
    }
}
