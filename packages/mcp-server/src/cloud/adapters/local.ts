import fs from "fs";
import path from "path";
import { StorageAdapter } from "../types.js";

/**
 * LocalAdapter mimics cloud storage by copying files to a local vault directory.
 */
export class LocalAdapter implements StorageAdapter {
    private vaultPath: string;

    constructor(vaultPath: string) {
        this.vaultPath = path.resolve(vaultPath);
        if (!fs.existsSync(this.vaultPath)) {
            fs.mkdirSync(this.vaultPath, { recursive: true });
        }
    }

    async upload(localPath: string, remotePath: string): Promise<string> {
        if (!fs.existsSync(localPath)) {
            throw new Error(`Local file not found: ${localPath}`);
        }

        const destPath = path.join(this.vaultPath, remotePath);
        const destDir = path.dirname(destPath);

        if (!fs.existsSync(destDir)) {
            fs.mkdirSync(destDir, { recursive: true });
        }

        fs.copyFileSync(localPath, destPath);
        // Returns a file URI as the "url"
        return `file://${destPath}`;
    }

    async delete(remotePath: string): Promise<void> {
        const destPath = path.join(this.vaultPath, remotePath);
        if (fs.existsSync(destPath)) {
            fs.unlinkSync(destPath);
        }
    }

    async getSignedUrl(remotePath: string, expiresValue?: number): Promise<string> {
        // For local, just return the file URI
        return `file://${path.join(this.vaultPath, remotePath)}`;
    }
}
