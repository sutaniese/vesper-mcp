import { resolvePythonCommand } from "../utils/python-runtime.js";
import { spawnSync } from "child_process";
import path from "path";
import fs from "fs";

export interface ExternalKeys {
    hf_token?: string | null;
    kaggle_username?: string | null;
    kaggle_key?: string | null;
    dataworld_token?: string | null;
}

export class SecureKeysManager {
    private pythonPath = "python";
    private scriptPath: string;

    constructor(buildDir: string = process.cwd()) {
        const homeDir = process.env.HOME || process.env.USERPROFILE || buildDir;
        const dataRoot = process.env.VESPER_DATA_ROOT || path.join(homeDir, ".vesper");

        const scriptPath0 = path.resolve(dataRoot, "python", "config.py");
        const scriptPath1 = path.resolve(buildDir, "python", "config.py");
        const scriptPath2 = path.resolve(buildDir, "..", "src", "python", "config.py");

        if (fs.existsSync(scriptPath0)) this.scriptPath = scriptPath0;
        else if (fs.existsSync(scriptPath1)) this.scriptPath = scriptPath1;
        else if (fs.existsSync(scriptPath2)) this.scriptPath = scriptPath2;
        else this.scriptPath = scriptPath0;

        this.pythonPath = resolvePythonCommand(buildDir);
    }

    getAll(): ExternalKeys {
        const result = spawnSync(resolvePythonCommand(), [this.scriptPath, "all"], { encoding: "utf-8", timeout: 10_000 });
        if (result.status !== 0) return {};

        try {
            const parsed = JSON.parse(result.stdout || "{}");
            if (!parsed.ok) return {};
            return (parsed.data || {}) as ExternalKeys;
        } catch {
            return {};
        }
    }

    set(name: "hf_token" | "kaggle_username" | "kaggle_key" | "dataworld_token", value: string): { ok: boolean; method?: string; error?: string } {
        const result = spawnSync(resolvePythonCommand(), [this.scriptPath, "set", name, value], { encoding: "utf-8", timeout: 10_000 });
        if (result.status !== 0) {
            return { ok: false, error: result.stderr || "Failed to store key" };
        }

        try {
            const parsed = JSON.parse(result.stdout || "{}");
            return { ok: !!parsed.ok, method: parsed.method, error: parsed.error };
        } catch {
            return { ok: false, error: "Invalid response from config helper" };
        }
    }
}
