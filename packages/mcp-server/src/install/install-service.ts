import fs from "fs";
import path from "path";
import { MetadataStore } from "../metadata/store.js";

export class InstallService {
    private projectRoot: string;
    private metadataStore: MetadataStore;

    constructor(projectRoot: string, metadataStore: MetadataStore) {
        this.projectRoot = projectRoot;
        this.metadataStore = metadataStore;
    }

    /**
     * Installs a prepared dataset file into the ./datasets directory
     * @param datasetId The ID of the dataset
     * @param sourcePath The current location of the processed file
     * @returns The absolute path to the installed file
     */
    public async install(datasetId: string, sourcePath: string, targetDir?: string): Promise<string> {
        if (!fs.existsSync(sourcePath)) {
            throw new Error(`Source file not found for installation: ${sourcePath}`);
        }

        const dataset = this.metadataStore.getDataset(datasetId);

        // Create target directory
        const installLabel = dataset?.name || datasetId;
        const sanitizedName = installLabel.replace(/[^a-z0-9]/gi, "_").toLowerCase();
        // If caller specified a target dir, use it directly
        // Otherwise use the current working directory
        const installDir = targetDir
            ? path.resolve(targetDir)
            : path.resolve(process.cwd(), sanitizedName);
        console.error(`[InstallService] Resolved install directory: ${installDir}`);

        if (!fs.existsSync(installDir)) {
            fs.mkdirSync(installDir, { recursive: true });
        }

        const extension = path.extname(sourcePath);
        const targetFilename = `${sanitizedName}${extension}`;
        const targetPath = path.join(installDir, targetFilename);

        // Copy file
        fs.copyFileSync(sourcePath, targetPath);

        // Update metadata
        const absolutePath = path.resolve(targetPath);
        if (dataset) {
            this.metadataStore.updateInstallPath(datasetId, absolutePath);
        }

        console.error(`[InstallService] Dataset ${datasetId} installed to ${absolutePath}`);
        return absolutePath;
    }
}
