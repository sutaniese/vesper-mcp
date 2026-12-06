import { resolvePythonCommand } from "../utils/python-runtime.js";
import { spawn } from "child_process";
import path from "path";
import fs from "fs";
import { SplitConfig, SplitResult, ValidationReport } from "./types.js";

export class DataSplitter {
    private pythonPath = "python";
    private scriptPath: string;

    constructor(buildDir: string = process.cwd()) {
        const homeDir = process.env.HOME || process.env.USERPROFILE || buildDir;
        const dataRoot = path.join(homeDir, ".vesper");

        const scriptPath0 = path.resolve(dataRoot, "python", "splitter_engine.py");
        const scriptPath1 = path.resolve(buildDir, "python", "splitter_engine.py");
        const scriptPath2 = path.resolve(buildDir, "..", "src", "python", "splitter_engine.py");
        const scriptPath3 = path.resolve(buildDir, "..", "python", "splitter_engine.py");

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

        // Detect Python command
        if (process.platform === "win32") {
            this.pythonPath = "py";
        }
    }

    /**
     * Splits a dataset into Train/Val/Test sets based on config
     */
    async split(filePath: string, config: SplitConfig): Promise<SplitResult> {
        return this.runPython("split", [filePath, JSON.stringify(config)]) as Promise<SplitResult>;
    }

    /**
     * Validates a split for leakage and distribution
     */
    async validate(paths: { train: string, val: string, test: string, holdout?: string }, options?: { id_column?: string, target_column?: string }): Promise<ValidationReport> {
        const config = {
            paths,
            id_column: options?.id_column,
            target_column: options?.target_column
        };
        return this.runPython("validate", [JSON.stringify(config)]) as Promise<ValidationReport>;
    }

    private async runPython(action: string, args: string[]): Promise<any> {
        return new Promise((resolve, reject) => {
            const process = spawn(resolvePythonCommand(), [this.scriptPath, action, ...args]);

            let stdout = "";
            let stderr = "";

            process.stdout.on("data", (data) => {
                stdout += data.toString();
            });

            process.stderr.on("data", (data) => {
                stderr += data.toString();
            });

            process.on("close", (code) => {
                if (code !== 0) {
                    reject(new Error(`Data Splitter (${action}) failed: ${stderr}`));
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
                    reject(new Error(`Failed to parse output: ${stdout}`));
                }
            });
        });
    }
}
