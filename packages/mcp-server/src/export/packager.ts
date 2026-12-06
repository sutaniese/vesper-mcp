import fs from "fs";
import path from "path";
import crypto from "crypto";
import { PackageMetadata, PackageResult } from "./types.js";

/**
 * MetadataPackager bundles data files with metadata and quality reports.
 * Follows a simplified Frictionless Data Package standard.
 */
export class MetadataPackager {
    /**
     * Creates a data package in the target directory
     */
    async createPackage(
        targetDir: string,
        dataFiles: { path: string, format: string, name: string }[],
        metadata: PackageMetadata,
        extraArtifacts?: { qualityReport?: any, cleaningLog?: any, schema?: any }
    ): Promise<PackageResult> {
        try {
            if (!fs.existsSync(targetDir)) {
                fs.mkdirSync(targetDir, { recursive: true });
            }

            const resources: any[] = [];

            // 1. Process Data Files
            for (const file of dataFiles) {
                if (!fs.existsSync(file.path)) {
                    throw new Error(`Data file not found: ${file.path}`);
                }

                const fileName = path.basename(file.path);
                const destPath = path.join(targetDir, fileName);

                // Copy file to package dir
                fs.copyFileSync(file.path, destPath);

                // Compute hash and size
                const fileBuffer = fs.readFileSync(destPath);
                const hash = crypto.createHash("sha256").update(fileBuffer).digest("hex");
                const stats = fs.statSync(destPath);

                resources.push({
                    name: file.name,
                    path: fileName,
                    format: file.format,
                    mediatype: this.getMediaType(file.format),
                    bytes: stats.size,
                    hash: `sha256:${hash}`
                });
            }

            // 2. Add Extra Artifacts
            if (extraArtifacts?.qualityReport) {
                const qrPath = path.join(targetDir, "quality_report.json");
                fs.writeFileSync(qrPath, JSON.stringify(extraArtifacts.qualityReport, null, 2));
                resources.push({
                    name: "quality-report",
                    path: "quality_report.json",
                    format: "json"
                });
            }

            if (extraArtifacts?.cleaningLog) {
                const clPath = path.join(targetDir, "cleaning_log.json");
                fs.writeFileSync(clPath, JSON.stringify(extraArtifacts.cleaningLog, null, 2));
                resources.push({
                    name: "cleaning-log",
                    path: "cleaning_log.json",
                    format: "json"
                });
            }

            // 3. Generate Manifest (datapackage.json)
            const manifest = {
                profile: "tabular-data-package",
                name: metadata.name.toLowerCase().replace(/\s+/g, "-"),
                title: metadata.name,
                description: metadata.description,
                version: metadata.version,
                homepage: "https://github.com/vesper-data",
                license: metadata.license,
                author: metadata.author,
                keywords: metadata.tags,
                created: new Date().toISOString(),
                resources: resources
            };

            const manifestPath = path.join(targetDir, "datapackage.json");
            fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

            return {
                success: true,
                packagePath: targetDir,
                manifest: manifest
            };

        } catch (e) {
            return {
                success: false,
                packagePath: targetDir,
                manifest: null,
                error: (e as Error).message
            };
        }
    }

    private getMediaType(format: string): string {
        switch (format.toLowerCase()) {
            case "csv": return "text/csv";
            case "parquet": return "application/x-parquet";
            case "jsonl": return "application/x-jsonlines";
            case "arrow": return "application/x-apache-arrow-file";
            case "json": return "application/json";
            default: return "application/octet-stream";
        }
    }
}
