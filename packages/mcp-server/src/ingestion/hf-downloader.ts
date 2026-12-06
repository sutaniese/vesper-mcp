import { optionalImport } from "../utils/node-extras.js";
const { downloadFile, listFiles } = await optionalImport<typeof import("@huggingface/hub")>("@huggingface/hub");
import fs from "fs";
import path from "path";
import { RobustDownloader } from "../utils/downloader.js";

export class HFDownloader {
    private hfToken?: string;
    private downloader: RobustDownloader;

    constructor(token?: string) {
        this.hfToken = token || process.env.HF_TOKEN || process.env.HUGGINGFACE_TOKEN;
        this.downloader = new RobustDownloader();
    }

    private getToken(): string | undefined {
        return this.hfToken || process.env.HF_TOKEN || process.env.HUGGINGFACE_TOKEN;
    }

    /**
     * Finds the most suitable data file in a repository
     * Returns the relative path within the repo
     */
    async findBestFile(repoId: string): Promise<string | null> {
        try {
            const token = this.getToken();
            const files: string[] = [];
            const metadataFiles: string[] = [];
            const blacklist = [
                ".gitattributes",
                ".gitignore",
                ".git",
                "README.md",
                "LICENSE",
                "package.json",
                "requirements.txt",
                "setup.py"
            ];
            const metadataNamePatterns = [
                /^dataset_infos?\.json$/i,
                /^dataset_dict\.json$/i,
                /^state\.json$/i,
                /^config\.json$/i,
                /^metadata\.json$/i,
                /^stats\.json$/i,
                /^index\.json$/i
            ];

            for await (const file of listFiles({
                repo: { type: "dataset", name: repoId },
                recursive: true,
                ...(token ? { accessToken: token } : {})
            })) {
                if (file.type === "file") {
                    const fileName = path.basename(file.path);
                    const isMetadataJson = metadataNamePatterns.some(p => p.test(fileName));
                    if (isMetadataJson) {
                        metadataFiles.push(file.path);
                    }
                    if (!blacklist.includes(fileName) && !fileName.startsWith(".") && !isMetadataJson) {
                        files.push(file.path);
                    }
                }
            }

            // Priority logic for data scientists
            const priorities = [
                /train.*\.parquet$/i,
                /data.*\.parquet$/i,
                /.*\.parquet$/i,
                /train.*\.csv$/i,
                /data.*\.csv$/i,
                /.*\.csv$/i,
                /train.*\.tsv$/i,
                /data.*\.tsv$/i,
                /.*\.tsv$/i,
                /train.*\.txt$/i,
                /data.*\.txt$/i,
                /.*\.txt$/i,
                /.*\.jsonl$/i,
                /.*\.ndjson$/i,
                // Keep plain JSON as lowest priority to avoid selecting metadata-like files.
                /.*\.json$/i
            ];

            for (const pattern of priorities) {
                const match = files.find(f => pattern.test(f));
                if (match) return match;
            }

            // Strict fallback: Only return the first file if it has a data-like extension
            const dataExtensions = [".csv", ".parquet", ".jsonl", ".ndjson", ".tsv", ".txt", ".json", ".avro", ".orc"];
            const fallback = files.find(f => {
                const ext = path.extname(f).toLowerCase();
                return dataExtensions.includes(ext);
            });
            if (fallback) return fallback;

            // Last-resort: allow dataset metadata file, then resolve external raw URLs later.
            const metadataFallback = metadataFiles.find(f => /dataset_infos?\.json$/i.test(path.basename(f)));
            return metadataFallback || null;
        } catch (error: any) {
            const msg = String(error?.message || error);
            if (msg.includes("401") || msg.toLowerCase().includes("unauthorized")) {
                throw new Error(
                    `Authentication required for dataset '${repoId}'. ` +
                    `This dataset may be gated or private. ` +
                    `Use the configure_keys tool to set your HF_TOKEN, then retry.`
                );
            }
            if (msg.includes("403") || msg.toLowerCase().includes("forbidden")) {
                throw new Error(
                    `Access denied for dataset '${repoId}'. ` +
                    `You may need to accept the dataset's usage agreement on huggingface.co, ` +
                    `then set HF_TOKEN via configure_keys tool.`
                );
            }
            if (msg.includes("404") || msg.toLowerCase().includes("not found")) {
                throw new Error(
                    `Dataset '${repoId}' not found on HuggingFace. Check the dataset ID.`
                );
            }
            console.error(`[HF] Failed to list files for ${repoId}:`, msg);
            return null;
        }
    }

    /**
     * Downloads a file from HF to local path
     */
    async download(repoId: string, filePath: string, targetPath: string, onProgress?: (progress: number) => void): Promise<void> {
        const token = this.getToken();
        const url = `https://huggingface.co/datasets/${repoId}/resolve/main/${filePath}`;

        await this.downloader.download(url, targetPath, {
            headers: token ? { 'Authorization': `Bearer ${token}` } : {},
            resume: true,
            onProgress: (bytes, total) => {
                if (total > 0 && onProgress) {
                    onProgress(Math.round((bytes / total) * 100));
                }
            }
        });
    }

    /**
     * If downloaded file is dataset metadata (dataset_infos.json), resolve and download a real data URL.
     * Returns the actual local data path to use.
     */
    async resolveExternalDataFromMetadata(localPath: string, onProgress?: (progress: number) => void): Promise<string> {
        const ext = path.extname(localPath).toLowerCase();
        if (ext !== ".json") {
            return localPath;
        }

        try {
            const raw = fs.readFileSync(localPath, "utf-8");
            const parsed = JSON.parse(raw);

            const firstConfig = parsed?.default || Object.values(parsed || {})[0] as any;
            const checksums = firstConfig?.download_checksums;
            if (!checksums || typeof checksums !== "object") {
                return localPath;
            }

            const candidateUrls = Object.keys(checksums).filter((u) => /^https?:\/\//i.test(u));
            if (candidateUrls.length === 0) {
                return localPath;
            }

            const preferred = candidateUrls.find(u => /train|data/i.test(path.basename(u))) || candidateUrls[0];
            const ext = path.extname(preferred).toLowerCase() || ".csv";
            const resolvedPath = localPath.replace(/\.json$/i, ext);

            await this.downloader.download(preferred, resolvedPath, {
                resume: true,
                onProgress: (bytes, total) => {
                    if (total > 0 && onProgress) {
                        onProgress(Math.round((bytes / total) * 100));
                    }
                }
            });

            if (fs.existsSync(resolvedPath) && fs.statSync(resolvedPath).size > 0) {
                return resolvedPath;
            }
            return localPath;
        } catch {
            return localPath;
        }
    }
}
