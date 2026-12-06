import fs from "fs";
import path from "path";

export class CDNService {
    private baseDir: string;
    private baseUrl: string;

    constructor(baseDir: string = "data/cdn_mock", baseUrl: string = "https://cdn.vesper.ai") {
        this.baseDir = path.resolve(baseDir);
        this.baseUrl = baseUrl;

        if (!fs.existsSync(this.baseDir)) {
            fs.mkdirSync(this.baseDir, { recursive: true });
        }
    }

    /**
     * Uploads a file to the CDN.
     * @param fileName Name of the file (including extension)
     * @param content String or Buffer content
     * @returns The public URL of the file
     */
    async upload(fileName: string, content: string | Buffer): Promise<string> {
        const filePath = path.join(this.baseDir, fileName);
        fs.writeFileSync(filePath, content);

        // Return a simulated cloud URL
        return `${this.baseUrl}/${fileName}`;
    }

    /**
     * Deletes a file from the CDN.
     */
    async delete(fileName: string): Promise<void> {
        const filePath = path.join(this.baseDir, fileName);
        if (fs.existsSync(filePath)) {
            fs.unlinkSync(filePath);
        }
    }
}
