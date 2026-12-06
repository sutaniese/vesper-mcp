import { resolvePythonCommand } from "../utils/python-runtime.js";
import { ensurePythonPackages } from "../utils/python-runtime.js";
import { assertJobActive, jobSignal } from "../jobs/context.js";
import { spawn } from "child_process";
import path from "path";
import fs from "fs";
import { CleaningOperation, CleaningResult, CleaningFormat } from "./types.js";

export class DataCleaner {
    private pythonPath = "python";
    private scriptPath: string;

    constructor(buildDir: string = process.cwd()) {
        const homeDir = process.env.HOME || process.env.USERPROFILE || buildDir;
        const dataRoot = path.join(homeDir, ".vesper");

        const scriptPath0 = path.resolve(dataRoot, "python", "cleaner.py");
        const scriptPath1 = path.resolve(buildDir, "python", "cleaner.py");
        const scriptPath2 = path.resolve(buildDir, "..", "src", "python", "cleaner.py");
        const scriptPath3 = path.resolve(buildDir, "..", "python", "cleaner.py");

        if (fs.existsSync(scriptPath1)) {
            this.scriptPath = scriptPath1;
        } else if (fs.existsSync(scriptPath2)) {
            this.scriptPath = scriptPath2;
        } else if (fs.existsSync(scriptPath3)) {
            this.scriptPath = scriptPath3;
        } else {
            this.scriptPath = scriptPath0; // Final fallback
        }

        // Detect Python command (Windows may use 'py' instead of 'python')
        if (process.platform === "win32") {
            this.pythonPath = "py";
        }
    }

    /**
     * Execute a list of cleaning operations on a file
     */
    async clean(filePath: string, operations: CleaningOperation[], format?: CleaningFormat): Promise<CleaningResult> {
        this.pythonPath = await ensurePythonPackages(path.dirname(this.scriptPath), [{ module: "polars", packageName: "polars==1.2.1" }]);
        assertJobActive();
        return new Promise((resolve, reject) => {
            const args = [
                this.scriptPath,
                filePath,
                JSON.stringify(operations)
            ];
            if (format) args.push(format);

            const process = spawn(resolvePythonCommand(), args, { signal: jobSignal(), timeout: 600_000 });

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
                    let detail = stderr || stdout;
                    try { detail = JSON.parse(stdout).error || detail; } catch { /* keep process output */ }
                    reject(new Error(`Data Cleaner failed (code ${code}): ${detail}`));
                    return;
                }

                try {
                    const result = JSON.parse(stdout);
                    if (!result.success) {
                        reject(new Error(result.error));
                    } else {
                        resolve({
                            success: true,
                            rows_affected: Number(result.rows_affected ?? 0),
                            columns_affected: Number(result.columns_affected ?? 0),
                            output_path: result.output_path,
                            report: result.report,
                            logs: Array.isArray(result.logs) ? result.logs : [],
                        });
                    }
                } catch (e) {
                    reject(new Error(`Failed to parse cleaner output: ${stdout}`));
                }
            });
        });
    }
}
