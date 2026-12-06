import { spawn } from "child_process";
import path from "path";
import { ExportFormat, ExportOptions, ExportResult } from "./types.js";
import fs from "fs";
import { ensurePythonPackages, resolvePythonCommand } from "../utils/python-runtime.js";

export class DataExporter {
    private buildDir: string;
    private scriptPath: string;

    constructor(buildDir: string = process.cwd()) {
        this.buildDir = buildDir;
        const homeDir = process.env.HOME || process.env.USERPROFILE || buildDir;
        const dataRoot = path.join(homeDir, ".vesper");

        const scriptPath0 = path.resolve(dataRoot, "python", "export_engine.py");
        const scriptPath1 = path.resolve(buildDir, "python", "export_engine.py");
        const scriptPath2 = path.resolve(buildDir, "..", "src", "python", "export_engine.py");
        const scriptPath3 = path.resolve(buildDir, "..", "python", "export_engine.py");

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
    }

    /**
     * Exports a dataset file to a specified format
     */
    async export(inputFile: string, outputFile: string, format: ExportFormat, options: ExportOptions = {}): Promise<ExportResult> {
        const pythonRequirements = [
            { module: "polars", packageName: "polars" },
        ];

        if (format === "feather") {
            pythonRequirements.push({ module: "pyarrow", packageName: "pyarrow" });
        }

        if (format === "tfrecord") {
            pythonRequirements.push({ module: "tensorflow", packageName: "tensorflow" });
        }

        const pythonPath = await ensurePythonPackages(this.buildDir, pythonRequirements).catch(() => resolvePythonCommand(this.buildDir));

        return new Promise((resolve, reject) => {
            if (!fs.existsSync(inputFile)) {
                reject(new Error(`Input file not found: ${inputFile}`));
                return;
            }

            const args = [this.scriptPath, inputFile, outputFile, format, JSON.stringify(options)];
            const childProcess = spawn(pythonPath, args, {
                env: {
                    ...process.env,
                    PYTHONIOENCODING: "utf-8",
                },
            });

            let stdout = "";
            let stderr = "";

            childProcess.stdout.on("data", (data: Buffer) => stdout += data.toString());
            childProcess.stderr.on("data", (data: Buffer) => stderr += data.toString());

            childProcess.on("close", (code: number | null) => {
                if (code !== 0) {
                    reject(new Error(`Export failed: ${stderr || stdout}`));
                    return;
                }

                try {
                    const result = JSON.parse(stdout);
                    if (result.error) {
                        reject(new Error(result.error));
                    } else {
                        resolve(result as ExportResult);
                    }
                } catch (e) {
                    reject(new Error(`Failed to parse export output: ${stdout}`));
                }
            });
        });
    }
}
