import { ensurePythonPackages, resolvePythonCommand } from "../utils/python-runtime.js";
import { jobSignal } from "../jobs/context.js";
import { spawn } from "child_process";
import path from "path";
import fs from "fs";
import os from "os";
import { DatasetMetadata } from "./types.js";

export class DataWorldSource {
    private pythonPath = "python";
    private scriptPath: string;

    constructor(buildDir: string = process.cwd()) {
        const homeDir = os.homedir() || process.env.HOME || process.env.USERPROFILE || buildDir;
        const dataRoot = process.env.VESPER_DATA_ROOT || path.join(homeDir, ".vesper");

        const scriptPath0 = path.resolve(dataRoot, "python", "dataworld_engine.py");
        const scriptPath1 = path.resolve(buildDir, "python", "dataworld_engine.py");
        const scriptPath2 = path.resolve(buildDir, "..", "src", "python", "dataworld_engine.py");

        if (fs.existsSync(scriptPath0)) {
            this.scriptPath = scriptPath0;
        } else if (fs.existsSync(scriptPath1)) {
            this.scriptPath = scriptPath1;
        } else if (fs.existsSync(scriptPath2)) {
            this.scriptPath = scriptPath2;
        } else {
            this.scriptPath = scriptPath0;
        }

        if (process.platform === "win32") {
            const venvPy = path.resolve(buildDir, ".venv", "Scripts", "python.exe");
            if (fs.existsSync(venvPy)) {
                this.pythonPath = venvPy;
            } else {
                this.pythonPath = "py";
            }
        } else {
            const venvPy = path.resolve(buildDir, ".venv", "bin", "python");
            if (fs.existsSync(venvPy)) {
                this.pythonPath = venvPy;
            }
        }
    }

    async discover(query: string, limit: number = 20): Promise<DatasetMetadata[]> {
        const result = await this.run(["discover", query, String(limit)]);
        if (!result.ok) {
            throw new Error(result.error || "data.world discover failed");
        }
        return (result.results || []) as DatasetMetadata[];
    }

    async download(datasetRef: string, targetDir?: string): Promise<{ local_path: string; target_dir: string }> {
        const args = ["download", datasetRef];
        if (targetDir) args.push(targetDir);
        const result = await this.run(args);
        if (!result.ok) {
            throw new Error(result.error || "data.world download failed");
        }
        return {
            local_path: result.local_path,
            target_dir: result.target_dir,
        };
    }

    private async run(args: string[]): Promise<any> {
        this.pythonPath = resolvePythonCommand(path.dirname(this.scriptPath));
        return new Promise((resolve, reject) => {
            const proc = spawn(resolvePythonCommand(), [this.scriptPath, ...args], {
                signal: jobSignal(), timeout: 600_000,
                env: process.env
            });
            let stdout = "";
            let stderr = "";

            proc.stdout.on("data", (data) => {
                stdout += data.toString();
            });

            proc.stderr.on("data", (data) => {
                stderr += data.toString();
            });

            proc.on("error", reject);
            proc.on("close", (code) => {
                if (code !== 0) {
                    return reject(new Error(`data.world engine exited with code ${code}: ${stderr}`));
                }
                try {
                    const parsed = JSON.parse(stdout.trim());
                    resolve(parsed);
                } catch (e) {
                    reject(new Error(`Failed to parse data.world engine output: ${stdout}`));
                }
            });
        });
    }
}
