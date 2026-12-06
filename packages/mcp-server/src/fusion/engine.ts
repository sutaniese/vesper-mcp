import { resolvePythonCommand } from "../utils/python-runtime.js";
import { spawn } from "child_process";
import path from "path";
import fs from "fs";

export interface FuseOptions {
    strategy?: "concat" | "join";
    join_on?: string | string[];
    how?: "inner" | "left" | "outer";
    dedup?: boolean;
    run_quality_after?: boolean;
    leakage_check?: boolean;
    output_format?: "feather" | "parquet" | "csv" | "jsonl" | "arrow";
    compression?: "lz4" | "zstd" | "snappy" | "gzip" | "uncompressed";
    preview?: boolean;
    preview_rows?: number;
    id_column?: string;
}

export interface FuseResult {
    success: boolean;
    output_path: string;
    preview_path?: string;
    stats: {
        sources_count: number;
        rows_before: number;
        rows_after: number;
        columns_after: number;
        duplicates_removed: number;
        null_ratio_before: number;
        null_ratio_after: number;
        null_delta: number;
        conflict_renames: Array<{ source: string; from: string; to: string }>;
    };
    quality_report?: any;
    leakage_report?: any;
    error?: string;
}

export class DataFusionEngine {
    private pythonPath = "python";
    private scriptPath: string;

    constructor(buildDir: string = process.cwd()) {
        const homeDir = process.env.HOME || process.env.USERPROFILE || buildDir;
        const dataRoot = path.join(homeDir, ".vesper");

        const scriptPath0 = path.resolve(dataRoot, "python", "fusion_engine.py");
        const scriptPath1 = path.resolve(buildDir, "python", "fusion_engine.py");
        const scriptPath2 = path.resolve(buildDir, "..", "src", "python", "fusion_engine.py");
        const scriptPath3 = path.resolve(buildDir, "..", "python", "fusion_engine.py");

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

    async fuse(sourcePaths: string[], outputPath: string, options: FuseOptions = {}): Promise<FuseResult> {
        return new Promise((resolve, reject) => {
            if (!Array.isArray(sourcePaths) || sourcePaths.length < 2) {
                reject(new Error("At least 2 source paths are required for fusion"));
                return;
            }

            const args = [
                this.scriptPath,
                JSON.stringify(sourcePaths),
                outputPath,
                JSON.stringify(options),
            ];

            const processRef = spawn(resolvePythonCommand(), args);

            let stdout = "";
            let stderr = "";

            processRef.stdout.on("data", (data) => (stdout += data.toString()));
            processRef.stderr.on("data", (data) => (stderr += data.toString()));

            processRef.on("close", (code) => {
                if (code !== 0) {
                    reject(new Error(`Fusion failed: ${stderr || stdout}`));
                    return;
                }

                try {
                    const result = JSON.parse(stdout);
                    if (result.error) {
                        reject(new Error(result.error));
                        return;
                    }
                    resolve(result as FuseResult);
                } catch (e) {
                    reject(new Error(`Failed to parse fusion output: ${stdout}`));
                }
            });
        });
    }
}
