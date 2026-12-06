import { resolvePythonCommand } from "../utils/python-runtime.js";
import { ensurePythonPackages } from "../utils/python-runtime.js";
import { jobSignal } from "../jobs/context.js";
import { spawn } from "child_process";
import path from "path";
import fs from "fs";
import { QualityReport } from "./types.js";
import { CacheService } from "../cache/service.js";

export class QualityAnalyzer {
    private pythonPath = "python"; // Assumes python is in PATH
    private scriptPath: string;

    constructor(private cache?: CacheService, buildDir: string = process.cwd()) {
        // buildDir is the directory containing the compiled JS (e.g., build/)
        // Priority: 
        // 1. ~/.vesper/python (stable synced location)
        // 2. build/python (production)
        // 3. src/python (development)

        const homeDir = process.env.HOME || process.env.USERPROFILE || buildDir;
        const dataRoot = path.join(homeDir, ".vesper");

        const scriptPath0 = path.resolve(dataRoot, "python", "quality_engine.py");
        const scriptPath1 = path.resolve(buildDir, "python", "quality_engine.py");
        const scriptPath2 = path.resolve(buildDir, "..", "src", "python", "quality_engine.py");
        const scriptPath3 = path.resolve(buildDir, "..", "python", "quality_engine.py");

        if (fs.existsSync(scriptPath0)) {
            this.scriptPath = scriptPath0;
        } else if (fs.existsSync(scriptPath1)) {
            this.scriptPath = scriptPath1;
        } else if (fs.existsSync(scriptPath2)) {
            this.scriptPath = scriptPath2;
        } else if (fs.existsSync(scriptPath3)) {
            this.scriptPath = scriptPath3;
        } else {
            // Fallback to stable data path, error will be caught during execution
            this.scriptPath = scriptPath0;
            console.error(`[QualityAnalyzer] WARNING: Python script not found!`);
        }

        // Detect Python command (Windows may use 'py' instead of 'python')
        if (process.platform === "win32") {
            this.pythonPath = "py";
        }
    }

    /**
     * Run quality analysis on a local file (CSV/Parquet/JSON)
     * @param datasetId Used for caching
     */
    async analyze(filePath: string, datasetId?: string): Promise<QualityReport> {
        if (this.cache && datasetId) {
            const cached = await this.cache.getReport(datasetId);
            if (cached) {
                console.error(`[QualityAnalyzer] Cache hit for ${datasetId}`);
                return cached;
            }
        }

        this.pythonPath = await ensurePythonPackages(path.dirname(this.scriptPath), [{ module: "polars", packageName: "polars==1.2.1" }, { module: "numpy", packageName: "numpy" }]);
        const report = await new Promise<QualityReport>((resolve, reject) => {
            const process = spawn(resolvePythonCommand(), [this.scriptPath, filePath], { signal: jobSignal(), timeout: 300_000 });

            let stdout = "";
            let stderr = "";

            process.stdout.on("data", (data) => {
                stdout += data.toString();
            });

            process.stderr.on("data", (data) => {
                stderr += data.toString();
            });

            process.on("error", reject);
            process.on("close", (code) => {
                if (code !== 0) {
                    const errorDetails = `Quality Analyzer failed (code ${code})
Command: ${this.pythonPath} ${this.scriptPath} ${filePath}
Script path exists: ${fs.existsSync(this.scriptPath)}
Error output: ${stderr}`;
                    reject(new Error(errorDetails));
                    return;
                }

                try {
                    const report = JSON.parse(stdout);
                    if (report.error) {
                        reject(new Error(report.error));
                    } else {
                        resolve(report as QualityReport);
                    }
                } catch (e) {
                    reject(new Error(`Failed to parse analyzer output: ${stdout}`));
                }
            });
        });

        if (this.cache && datasetId) {
            await this.cache.saveReport(datasetId, report);
        }

        return report;
    }
}
