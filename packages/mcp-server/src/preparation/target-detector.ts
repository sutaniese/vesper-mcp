import { resolvePythonCommand } from "../utils/python-runtime.js";
import { spawn } from "child_process";
import path from "path";
import fs from "fs";

export interface TargetCandidate {
    column: string;
    confidence: number;
    reason: string[];
}

export interface TargetDetectionResult {
    target_column: string | null;
    confidence: number;
    candidates: TargetCandidate[];
    is_unified: boolean;
    original_name?: string;
}

export interface TargetValidation {
    valid: boolean;
    problem_type: "regression" | "classification" | "unknown";
    missing_count: number;
    total_rows: number;
    warnings: string[];
}

export class TargetDetector {
    private pythonPath = "python";
    private scriptPath: string;

    constructor(buildDir: string = process.cwd()) {
        const homeDir = process.env.HOME || process.env.USERPROFILE || buildDir;
        const dataRoot = path.join(homeDir, ".vesper");

        // Use same robust path resolution as other services
        const scriptPath0 = path.resolve(dataRoot, "python", "target_engine.py");
        const scriptPath1 = path.resolve(buildDir, "python", "target_engine.py");
        const scriptPath2 = path.resolve(buildDir, "..", "src", "python", "target_engine.py");
        const scriptPath3 = path.resolve(buildDir, "..", "python", "target_engine.py");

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

        if (process.platform === "win32") {
            this.pythonPath = "py";
        }
    }

    /**
     * Detect probable target columns in a dataset
     */
    async detectTarget(filePath: string): Promise<TargetDetectionResult> {
        return this.runPython("detect", [filePath]);
    }

    /**
     * Validate a specific column as a target
     */
    async validateTarget(filePath: string, targetColumn: string): Promise<TargetValidation> {
        return this.runPython("validate", [filePath, targetColumn]);
    }

    private async runPython(action: string, args: string[]): Promise<any> {
        return new Promise((resolve, reject) => {
            const childProcess = spawn(resolvePythonCommand(), [this.scriptPath, action, ...args], {
                env: { ...process.env, PYTHONIOENCODING: 'utf-8' }
            });

            let stdout = "";
            let stderr = "";

            childProcess.stdout.on("data", (data) => stdout += data.toString());
            childProcess.stderr.on("data", (data) => stderr += data.toString());

            childProcess.on("close", (code) => {
                if (code !== 0) {
                    reject(new Error(`Target Detector (${action}) failed: ${stderr}`));
                    return;
                }

                try {
                    const result = JSON.parse(stdout);
                    if (result.error) {
                        reject(new Error(result.error));
                    } else {
                        resolve(result);
                    }
                } catch (e) {
                    reject(new Error(`Failed to parse target detector output: ${stdout}\nError: ${e}`));
                }
            });
        });
    }
}
