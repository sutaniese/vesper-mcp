import { resolvePythonCommand } from "../utils/python-runtime.js";
import { ensurePythonPackages } from "../utils/python-runtime.js";
import { jobSignal } from "../jobs/context.js";
import { spawn } from "child_process";
import path from "path";
import fs from "fs";
import { AudioQualityReport, VideoQualityReport } from "../metadata/types.js";

export class MediaAnalyzer {
    private pythonPath = "python";
    private scriptPath: string;


    constructor(buildDir: string = process.cwd()) {
        // buildDir is the directory containing the compiled JS (e.g., build/)
        const homeDir = process.env.HOME || process.env.USERPROFILE || buildDir;
        const dataRoot = path.join(homeDir, ".vesper");

        const scriptPath0 = path.resolve(dataRoot, "python", "media_engine.py");
        const scriptPath1 = path.resolve(buildDir, "python", "media_engine.py");
        const scriptPath2 = path.resolve(buildDir, "..", "src", "python", "media_engine.py");
        const scriptPath3 = path.resolve(buildDir, "..", "python", "media_engine.py");


        if (fs.existsSync(scriptPath0)) {
            this.scriptPath = scriptPath0;
        } else if (fs.existsSync(scriptPath1)) {
            this.scriptPath = scriptPath1;
        } else if (fs.existsSync(scriptPath2)) {
            this.scriptPath = scriptPath2;
        } else if (fs.existsSync(scriptPath3)) {
            this.scriptPath = scriptPath3;
        } else {
            this.scriptPath = scriptPath0;
        }

        // Detect Python command (Windows may use 'py' instead of 'python')
        if (process.platform === "win32") {
            this.pythonPath = "py";
        }
    }

    /**
     * Analyze audio/video quality for a single file or a directory
     */
    async analyze(inputPath: string): Promise<AudioQualityReport | VideoQualityReport> {
        this.pythonPath = await ensurePythonPackages(path.dirname(this.scriptPath), [{ module: "cv2", packageName: "opencv-python-headless" }, { module: "librosa", packageName: "librosa" }, { module: "soundfile", packageName: "soundfile" }]);
        return new Promise((resolve, reject) => {
            const process = spawn(resolvePythonCommand(), [
                this.scriptPath,
                inputPath
            ], { signal: jobSignal(), timeout: 300_000 });

            let stdout = "";
            let stderr = "";

            process.stdout.on("data", (data) => {
                stdout += data.toString();
            });

            process.stderr.on("data", (data) => {
                stderr += data.toString();
            });

            process.on("error", (err: any) => {
                if (err.code === "ENOENT") {
                    // Python not found - return a graceful failure report
                    resolve({
                        total_files: 1,
                        ok_files: 0,
                        failed_files: 1,
                        details: [{
                            status: "error",
                            error: "Python not installed or not in PATH. Please install Python to use media analysis features."
                        }]
                    } as any);
                } else {
                    reject(new Error(`Failed to start media analysis process: ${err.message}`));
                }
            });

            process.on("error", reject);
            process.on("close", (code) => {
                if (code !== 0) {
                    // Handle case where python exists but script fails
                    resolve({
                        total_files: 1,
                        ok_files: 0,
                        failed_files: 1,
                        details: [{
                            status: "error",
                            error: `Media Analyzer process failed (code ${code}): ${stderr || "Unknown error"}`
                        }]
                    } as any);
                    return;
                }

                try {
                    const result = JSON.parse(stdout);
                    if (result.error) {
                        // Return error as part of report instead of rejecting
                        resolve({
                            total_files: 1,
                            ok_files: 0,
                            failed_files: 1,
                            details: [{
                                status: "error",
                                error: result.error
                            }]
                        } as any);
                    } else {
                        resolve(result as AudioQualityReport | VideoQualityReport);
                    }
                } catch (e) {
                    resolve({
                        total_files: 1,
                        ok_files: 0,
                        failed_files: 1,
                        details: [{
                            status: "error",
                            error: `Failed to parse media analyzer output: ${stdout}`
                        }]
                    } as any);
                }
            });
        });
    }
}
