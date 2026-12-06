import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { ensurePythonPackages } from "../utils/python-runtime.js";
import { assertJobActive, jobSignal } from "../jobs/context.js";
import path from "path";
import fs from "fs";
import { spawn } from "child_process";
import { MetadataStore } from "../metadata/store.js";
import { HFDownloader } from "./hf-downloader.js";
import { KaggleSource } from "../metadata/kaggle-source.js";
import { OpenMLSource } from "../metadata/openml-source.js";
import { DataWorldSource } from "../metadata/dataworld-source.js";
import { SecureKeysManager } from "../config/secure-keys.js";

export class DataIngestor {
    private rawDataDir: string;
    private hfDownloader: HFDownloader;
    private kaggleSource: KaggleSource;
    private openmlSource: OpenMLSource;
    private dataworldSource: DataWorldSource;
    private secureKeys: SecureKeysManager;

    constructor(
        private projectRoot: string,
        private store: MetadataStore
    ) {
        this.rawDataDir = path.join(this.projectRoot, "data", "raw");
        if (!fs.existsSync(this.rawDataDir)) {
            fs.mkdirSync(this.rawDataDir, { recursive: true });
        }
        this.hfDownloader = new HFDownloader();
        this.kaggleSource = new KaggleSource();
        this.openmlSource = new OpenMLSource();
        this.dataworldSource = new DataWorldSource();
        this.secureKeys = new SecureKeysManager();
    }

    /**
     * Check if Kaggle credentials are available
     */
    hasKaggleCredentials(): boolean {
        if (process.env.KAGGLE_USERNAME && process.env.KAGGLE_KEY) return true;
        const keys = this.secureKeys.getAll();
        if (keys.kaggle_username && keys.kaggle_key) return true;

        const kaggleJsonPath = path.join(process.env.HOME || process.env.USERPROFILE || "", ".kaggle", "kaggle.json");
        return !!(kaggleJsonPath && fs.existsSync(kaggleJsonPath));
    }

    /**
     * Get helpful error message if Kaggle credentials are missing
     */
    getKaggleCredentialError(): string {
        return "Kaggle support requires API key. Run 'vespermcp config keys' (30 seconds), or provide ~/.kaggle/kaggle.json.";
    }

    private toSafeDatasetPath(datasetId: string): string {
        return datasetId.replace(/[:\/]/g, "_");
    }

    /**
     * Ensures a dataset is available locally
     */
    async ensureData(datasetId: string, source: "huggingface" | "kaggle" | "openml" | "dataworld", onProgress?: (msg: string, progress?: number) => void, splits?: string[]): Promise<string> {
        assertJobActive();
        if (splits && source !== "huggingface") throw new Error("splits is supported only for Hugging Face downloads");
        // 1. Check database for existing download
        const status = this.store.getDownloadStatus(datasetId);

        if (source !== 'huggingface' && status && status.status === 'completed' && fs.existsSync(status.local_path)) {
            return status.local_path;
        }

        if (status && status.status === 'downloading') {
            console.error(`[Ingestor] Dataset ${datasetId} status is 'downloading'. Attempting to resume/concurrently monitor.`);
            // In a better system we'd use a lock, but for now we let it resume 
            // the RobustDownloader handles the actual file locking/range logic.
        }

        // 2. Trigger source-specific download
        if (source === "huggingface") {
            const suffix = splits ? `_${createHash("sha256").update(JSON.stringify([...splits].sort())).digest("hex").slice(0, 12)}` : "_all";
            const targetPath = this.getTargetPath(datasetId + suffix, "parquet");
            const manifestPath = targetPath + ".download.json";
            if (fs.existsSync(targetPath) && fs.existsSync(manifestPath)) {
                const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
                if (manifest.manifest_version === 2 && JSON.stringify(manifest.selection) === JSON.stringify(splits || null)) return targetPath;
            }
            this.store.registerDownload(datasetId, targetPath, "downloading");
            try {
                const result = await this.hfDatasetsFallback(datasetId, targetPath, onProgress, splits);
                assertJobActive();
                this.completeDownload(datasetId, result, fs.statSync(result).size);
                return result;
            } catch (error: any) {
                this.failDownload(datasetId, error.message);
                throw error;
            }
        } else if (source === "kaggle") {
            if (!this.hasKaggleCredentials()) {
                const errorMsg = this.getKaggleCredentialError();
                this.failDownload(datasetId, errorMsg);
                throw new Error(errorMsg);
            }

            const targetDir = path.join(this.rawDataDir, this.toSafeDatasetPath(datasetId));
            this.store.registerDownload(datasetId, targetDir, "downloading");

            try {
                onProgress?.("Downloading from Kaggle...");
                const result = await this.kaggleSource.download(datasetId, targetDir);
                const stats = fs.statSync(result.local_path);
                this.completeDownload(datasetId, result.local_path, stats.size);
                onProgress?.("Kaggle download complete", 100);
                return result.local_path;
            } catch (e: any) {
                this.failDownload(datasetId, e.message);
                throw e;
            }
        } else if (source === "openml") {
            const targetDir = path.join(this.rawDataDir, this.toSafeDatasetPath(datasetId));
            this.store.registerDownload(datasetId, targetDir, "downloading");

            try {
                onProgress?.("Downloading from OpenML...");
                const result = await this.openmlSource.download(datasetId, targetDir);
                const stats = fs.statSync(result.local_path);
                this.completeDownload(datasetId, result.local_path, stats.size);
                onProgress?.("OpenML download complete", 100);
                return result.local_path;
            } catch (e: any) {
                this.failDownload(datasetId, e.message);
                throw e;
            }
        } else if (source === "dataworld") {
            const targetDir = path.join(this.rawDataDir, this.toSafeDatasetPath(datasetId));
            this.store.registerDownload(datasetId, targetDir, "downloading");

            try {
                onProgress?.("Downloading from data.world...");
                const result = await this.dataworldSource.download(datasetId, targetDir);
                const stats = fs.statSync(result.local_path);
                this.completeDownload(datasetId, result.local_path, stats.size);
                onProgress?.("data.world download complete", 100);
                return result.local_path;
            } catch (e: any) {
                this.failDownload(datasetId, e.message);
                throw e;
            }
        }

        throw new Error(`Download logic for ${source} not yet implemented`);
    }

    /**
     * Register a successful download
     */
    completeDownload(datasetId: string, actualPath: string, sizeBytes?: number) {
        this.store.registerDownload(datasetId, actualPath, 'completed', sizeBytes);
    }

    /**
     * Register a failed download
     */
    failDownload(datasetId: string, error: string) {
        const existing = this.store.getDownloadStatus(datasetId);
        this.store.registerDownload(datasetId, existing?.local_path || "", 'failed', 0, error);
    }

    /**
     * Generates a safe local filename for a dataset ID
     */
    getTargetPath(datasetId: string, extension: string = "parquet"): string {
        const safeId = this.toSafeDatasetPath(datasetId);
        return path.join(this.rawDataDir, `${safeId}.${extension}`);
    }

    /**
     * Fallback: Use Python `datasets` library to download a HuggingFace dataset
     * when no raw data files are found in the repo file listing.
     */
    private async hfDatasetsFallback(
        datasetId: string,
        targetPath: string,
        onProgress?: (msg: string, progress?: number) => void,
        splits?: string[]
    ): Promise<string> {
        const pyCmd = await ensurePythonPackages(this.projectRoot, [{ module: "datasets", packageName: "datasets>=2.20,<4" }]);

        // Resolve the fallback script path
        const homeDir = process.env.HOME || process.env.USERPROFILE || this.projectRoot;
        const dataRoot = path.join(homeDir, ".vesper");
        const scriptCandidates = [
            path.resolve(process.env.VESPER_DATA_ROOT || dataRoot, "python", "hf_fallback.py"),
            fileURLToPath(new URL("../python/hf_fallback.py", import.meta.url)),
            path.resolve(this.projectRoot, "python", "hf_fallback.py"),
            path.resolve(this.projectRoot, "..", "src", "python", "hf_fallback.py"),
            path.resolve(this.projectRoot, "..", "python", "hf_fallback.py"),
        ];

        let scriptPath = scriptCandidates.find(p => fs.existsSync(p));
        if (!scriptPath) {
            scriptPath = scriptCandidates[0]; // Will fail with a clear error
        }

        const token = process.env.HF_TOKEN || process.env.HUGGINGFACE_TOKEN || undefined;
        const payload = {
            repo_id: datasetId,
            output_path: targetPath,
            token: token || null,
            splits,
        };

        onProgress?.("Downloading via datasets library (this may take a moment)...", 30);

        return new Promise((resolve, reject) => {
            assertJobActive();
            const proc = spawn(pyCmd, [scriptPath!, JSON.stringify(payload)], {
                signal: jobSignal(),
                env: {
                    ...process.env,
                    PYTHONUTF8: "1",
                    PIP_DISABLE_PIP_VERSION_CHECK: "1",
                },
            });

            let stdout = "";
            let stderr = "";

            proc.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
            proc.stderr.on("data", (d: Buffer) => {
                const msg = d.toString();
                stderr += msg;
                // Forward progress info
                if (msg.includes("Downloading") || msg.includes("Loading")) {
                    onProgress?.(msg.trim().split("\n").pop() || "Downloading...", 50);
                }
            });

            const timer = setTimeout(() => {
                try { proc.kill(); } catch { /* no-op */ }
                reject(new Error(`HuggingFace datasets download timed out after 10 minutes for ${datasetId}`));
            }, 600000); // 10 min timeout

            proc.on("error", error => { clearTimeout(timer); reject(error); });
            proc.on("close", (code: number | null) => {
                clearTimeout(timer);
                if (code !== 0) {
                    let errorMsg = stderr || stdout || `Python exited with code ${code}`;
                    try {
                        const parsed = JSON.parse(stdout);
                        if (parsed.error) errorMsg = parsed.error;
                    } catch { /* use stderr */ }
                    reject(new Error(`HuggingFace datasets fallback failed: ${errorMsg}`));
                    return;
                }

                try {
                    const result = JSON.parse(stdout);
                    if (!result.ok) {
                        reject(new Error(result.error || "Unknown error from HF fallback"));
                        return;
                    }
                    onProgress?.(`Downloaded ${result.rows} rows from splits: ${result.splits.join(", ")}`, 90);
                    resolve(result.path);
                } catch {
                    reject(new Error(`Failed to parse HF fallback output: ${stdout}`));
                }
            });
        });
    }
}
