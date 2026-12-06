import fs from "fs";
import path from "path";
import AdmZip from "adm-zip";
import { RobustDownloader } from "../utils/downloader.js";

export class KaggleDownloader {
    private username: string;
    private key: string;
    private downloader: RobustDownloader;

    constructor(username?: string, key?: string) {
        this.username = username || process.env.KAGGLE_USERNAME || "";
        this.key = key || process.env.KAGGLE_KEY || "";
        this.downloader = new RobustDownloader();
    }

    /**
     * Check if Kaggle credentials are available
     */
    hasCredentials(): boolean {
        return !!(this.username && this.key);
    }

    /**
     * Get a helpful error message if credentials are missing
     */
    getCredentialError(): string {
        if (!this.username && !this.key) {
            return "Kaggle credentials missing. Please set KAGGLE_USERNAME and KAGGLE_KEY environment variables.\n" +
                   "Tip: Get your API token from https://www.kaggle.com/settings -> API -> Create New Token\n" +
                   "Alternative: Download the dataset manually and use analyze_quality() on local files.";
        }
        if (!this.username) {
            return "KAGGLE_USERNAME is missing. Please set it in your MCP config or environment variables.";
        }
        if (!this.key) {
            return "KAGGLE_KEY is missing. Please set it in your MCP config or environment variables.";
        }
        return "";
    }

    /**
     * Downloads and extracts a Kaggle dataset
     * returns the path to the primary data file
     */
    async download(repoId: string, targetDir: string, onProgress?: (progress: number) => void): Promise<string> {
        if (!this.hasCredentials()) {
            throw new Error(this.getCredentialError());
        }

        const auth = Buffer.from(`${this.username}:${this.key}`).toString('base64');
        const url = `https://www.kaggle.com/api/v1/datasets/download/${repoId}`;

        // Ensure target directory exists
        if (!fs.existsSync(targetDir)) {
            fs.mkdirSync(targetDir, { recursive: true });
        }

        const zipPath = path.join(targetDir, "data.zip");

        await this.downloader.download(url, zipPath, {
            headers: {
                'Authorization': `Basic ${auth}`
            },
            resume: true,
            onProgress: (bytes, total) => {
                if (total > 0 && onProgress) {
                    onProgress(Math.round((bytes / total) * 100));
                }
            }
        });

        // Unzip
        const zip = new AdmZip(zipPath);
        zip.extractAllTo(targetDir, true);

        // Find best file
        const extractedFiles = this.getAllFiles(targetDir);

        const priorities = [
            /.*\.parquet$/i,
            /.*\.csv$/i,
            /.*\.jsonl$/i,
            /.*\.json$/i
        ];

        let bestFile: string | null = null;
        for (const pattern of priorities) {
            const match = extractedFiles.find(f => pattern.test(f) && !f.endsWith(".zip"));
            if (match) {
                bestFile = match;
                break;
            }
        }

        // Cleanup ZIP
        fs.unlinkSync(zipPath);

        if (!bestFile) {
            throw new Error("No suitable data files found in Kaggle archive");
        }

        return bestFile;
    }

    private getAllFiles(dir: string, allFiles: string[] = []): string[] {
        const files = fs.readdirSync(dir);
        files.forEach(file => {
            const name = path.join(dir, file);
            if (fs.statSync(name).isDirectory()) {
                this.getAllFiles(name, allFiles);
            } else {
                allFiles.push(name);
            }
        });
        return allFiles;
    }
}
