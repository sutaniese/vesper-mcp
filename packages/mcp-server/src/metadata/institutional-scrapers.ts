import { resolvePythonCommand } from "../utils/python-runtime.js";
import { spawn } from "child_process";
import path from "path";
import { DatasetMetadata } from "./types.js";

const WB_SCRIPT_PATH = path.resolve("src", "python", "worldbank_adapter.py");
const NASA_SCRIPT_PATH = path.resolve("src", "python", "nasa_adapter.py");

export class WorldBankScraper {
    public async scrape(query: string, limit: number = 10): Promise<DatasetMetadata[]> {
        return runAdapter(WB_SCRIPT_PATH, query, limit);
    }
}

export class NASAScraper {
    public async scrape(query: string, limit: number = 10): Promise<DatasetMetadata[]> {
        return runAdapter(NASA_SCRIPT_PATH, query, limit);
    }
}

async function runAdapter(scriptPath: string, query: string, limit: number): Promise<DatasetMetadata[]> {
    return new Promise((resolve) => {
        const pythonProcess = spawn(resolvePythonCommand(), [
            scriptPath,
            "--action", "search",
            "--query", query,
            "--limit", String(limit)
        ]);

        let output = "";
        let errorOutput = "";

        pythonProcess.stdout.on("data", (data) => { output += data.toString(); });
        pythonProcess.stderr.on("data", (data) => { errorOutput += data.toString(); });

        pythonProcess.on("close", (code) => {
            if (code !== 0) {
                console.error(`[Adapter] ${path.basename(scriptPath)} exited with code ${code}: ${errorOutput}`);
                resolve([]);
                return;
            }

            try {
                const results = JSON.parse(output);
                if (results.error) {
                    console.error(`[Adapter] ${path.basename(scriptPath)} error: ${results.error}`);
                    resolve([]);
                } else {
                    resolve(results as DatasetMetadata[]);
                }
            } catch (e: any) {
                console.error(`[Adapter] ${path.basename(scriptPath)} JSON error: ${e.message}`);
                resolve([]);
            }
        });
    });
}
