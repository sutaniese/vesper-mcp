import { ensurePythonPackages, resolvePythonCommand } from "../utils/python-runtime.js";
import { jobSignal } from "../jobs/context.js";
import { spawn } from "child_process";
import path from "path";
import fs from "fs";
import os from "os";
import { DatasetMetadata } from "./types.js";

export class KaggleSource {
    private pythonPath = "python";
    private scriptPath: string;

    constructor(buildDir: string = process.cwd()) {
        const homeDir = os.homedir() || process.env.HOME || process.env.USERPROFILE || buildDir;
        const dataRoot = process.env.VESPER_DATA_ROOT || path.join(homeDir, ".vesper");

        const scriptPath0 = path.resolve(dataRoot, "python", "kaggle_engine.py");
        const scriptPath1 = path.resolve(buildDir, "python", "kaggle_engine.py");
        const scriptPath2 = path.resolve(buildDir, "..", "src", "python", "kaggle_engine.py");

        if (fs.existsSync(scriptPath0)) {
            this.scriptPath = scriptPath0;
        } else if (fs.existsSync(scriptPath1)) {
            this.scriptPath = scriptPath1;
        } else if (fs.existsSync(scriptPath2)) {
            this.scriptPath = scriptPath2;
        } else {
            this.scriptPath = scriptPath0;
        }

        if (process.platform === "win32") this.pythonPath = "py";
    }

    async discover(query: string, limit: number = 20): Promise<DatasetMetadata[]> {
        const result = await this.run(["discover", query, String(limit)]);
        if (!result.ok) {
            throw new Error(result.error || "Kaggle discover failed");
        }
        return (result.results || []) as DatasetMetadata[];
    }

    async download(datasetRef: string, targetDir?: string): Promise<{ local_path: string; target_dir: string }> {
        const args = ["download", datasetRef];
        if (targetDir) args.push(targetDir);
        const result = await this.run(args);
        if (!result.ok) {
            throw new Error(result.error || "Kaggle download failed");
        }
        return {
            local_path: result.local_path,
            target_dir: result.target_dir,
        };
    }

    private async run(args: string[]): Promise<any> {
        this.pythonPath = await ensurePythonPackages(path.dirname(this.scriptPath), [{ module: "kaggle", packageName: "kaggle>=1.6.17" }]);
        return new Promise((resolve, reject) => {
            const processRef = spawn(resolvePythonCommand(), [this.scriptPath, ...args], { signal: jobSignal(), timeout: 600_000 });
            let stdout = "";
            let stderr = "";

            processRef.stdout.on("data", (d) => (stdout += d.toString()));
            processRef.stderr.on("data", (d) => (stderr += d.toString()));

            processRef.on("error", reject);
            processRef.on("close", (code) => {
                if (code !== 0) {
                    reject(new Error(stderr || stdout || `kaggle_engine exited with code ${code}`));
                    return;
                }
                try {
                    resolve(JSON.parse(stdout));
                } catch {
                    reject(new Error(`Failed to parse kaggle_engine output: ${stdout}`));
                }
            });
        });
    }
}
