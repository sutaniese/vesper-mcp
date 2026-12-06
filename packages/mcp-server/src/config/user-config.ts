import fs from "fs";
import path from "path";
import os from "os";

export interface UserConfig {
    kaggle?: {
        username?: string;
        key?: string;
    };
}

export class UserConfigStore {
    private configPath: string;

    constructor(dataRoot?: string) {
        const homeDir = os.homedir() || process.env.HOME || process.env.USERPROFILE || process.cwd();
        const root = dataRoot || path.join(homeDir, ".vesper");
        if (!fs.existsSync(root)) {
            fs.mkdirSync(root, { recursive: true });
        }
        this.configPath = path.join(root, "config.json");
    }

    getPath(): string {
        return this.configPath;
    }

    load(): UserConfig {
        if (!fs.existsSync(this.configPath)) return {};
        try {
            const raw = fs.readFileSync(this.configPath, "utf8");
            const parsed = JSON.parse(raw);
            return parsed || {};
        } catch {
            return {};
        }
    }

    save(config: UserConfig): void {
        const parent = path.dirname(this.configPath);
        if (!fs.existsSync(parent)) fs.mkdirSync(parent, { recursive: true });
        fs.writeFileSync(this.configPath, JSON.stringify(config, null, 2), "utf8");
    }

    setKaggleCredentials(username: string, key: string): void {
        const cfg = this.load();
        cfg.kaggle = { username, key };
        this.save(cfg);
    }

    getKaggleCredentials(): { username?: string; key?: string } {
        const cfg = this.load();
        return cfg.kaggle || {};
    }

    hasKaggleCredentials(): boolean {
        const creds = this.getKaggleCredentials();
        return !!(creds.username && creds.key);
    }
}
