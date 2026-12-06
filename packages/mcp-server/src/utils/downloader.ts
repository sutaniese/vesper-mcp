import fs from "fs";
import path from "path";
import { Readable } from "stream";
import { finished } from "stream/promises";
import { retryWithBackoff } from "../metadata/rate-limiter.js";

export interface DownloadOptions {
    headers?: Record<string, string>;
    onProgress?: (bytes: number, total: number) => void;
    resume?: boolean;
}

export class RobustDownloader {
    /**
     * Downloads a file with automatic retries and resume support
     */
    async download(url: string, targetPath: string, options: DownloadOptions = {}): Promise<void> {
        await retryWithBackoff(async () => {
            let startByte = 0;
            const headers = { ...(options.headers || {}) };

            // Handle resume logic
            if (options.resume && fs.existsSync(targetPath)) {
                startByte = fs.statSync(targetPath).size;
                if (startByte > 0) {
                    headers["Range"] = `bytes=${startByte}-`;
                    console.error(`[Downloader] Resuming from byte ${startByte}`);
                }
            }

            const response = await fetch(url, { headers });

            if (response.status === 416) {
                // Requested range not satisfiable - likely already finished
                console.error("[Downloader] Range not satisfiable, file might be complete.");
                return;
            }

            if (!response.ok && response.status !== 206) {
                throw new Error(`Download failed: ${response.statusText} (${response.status})`);
            }

            const contentLength = response.headers.get("content-length");
            const totalSize = (contentLength ? parseInt(contentLength, 10) : 0) + startByte;

            const reader = response.body;
            if (!reader) throw new Error("Response body is empty");

            // Open stream in append mode if resuming
            const fileStream = fs.createWriteStream(targetPath, { flags: startByte > 0 ? "a" : "w" });
            const nodeReadable = Readable.fromWeb(reader as any);

            let downloadedBytes = startByte;
            let lastProgressTime = 0;

            nodeReadable.on("data", (chunk) => {
                downloadedBytes += chunk.length;

                // Throttle progress updates
                const now = Date.now();
                if (options.onProgress && (now - lastProgressTime > 500 || downloadedBytes === totalSize)) {
                    options.onProgress(downloadedBytes, totalSize);
                    lastProgressTime = now;
                }
            });

            await finished(nodeReadable.pipe(fileStream));
        }, { maxRetries: 5, initialDelay: 2000 });
    }
}
