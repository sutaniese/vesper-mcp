import { resolvePythonCommand } from "../utils/python-runtime.js";
import { spawn } from "child_process";
import path from "path";
import { DatasetMetadata } from "./types.js";

const PYTHON_SCRIPT_PATH = path.resolve("src", "python", "uci_adapter.py");

export class UCIScraper {

    /**
     * Search UCI repository using the Python adapter
     */
    public async scrape(query: string, limit: number = 10): Promise<DatasetMetadata[]> {
        return new Promise((resolve, reject) => {
            const pythonProcess = spawn(resolvePythonCommand(), [
                PYTHON_SCRIPT_PATH,
                "--action", "search",
                "--query", query,
                "--limit", String(limit)
            ]);

            let output = "";
            let errorOutput = "";

            pythonProcess.stdout.on("data", (data) => {
                output += data.toString();
            });

            pythonProcess.stderr.on("data", (data) => {
                errorOutput += data.toString();
            });

            pythonProcess.on("close", (code) => {
                if (code !== 0) {
                    // It's possible for python to emit stderr warnings but still succeed
                    // But exit code != 0 is definitely an error
                    console.error(`[UCIScraper] Process exited with code ${code}: ${errorOutput}`);
                    resolve([]); // Fail gracefully by returning empty
                    return;
                }

                try {
                    const results = JSON.parse(output);
                    if (results.error) {
                        console.error(`[UCIScraper] Internal error: ${results.error}`);
                        resolve([]);
                    } else {
                        resolve(results as DatasetMetadata[]);
                    }
                } catch (e: any) {
                    console.error(`[UCIScraper] JSON parse error: ${e.message}. Output: ${output.substring(0, 100)}...`);
                    resolve([]);
                }
            });
        });
    }
}
