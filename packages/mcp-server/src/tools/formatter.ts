import { DatasetMetadata } from "../metadata/types.js";
import { Job } from "../jobs/types.js";

/**
 * Format job status for visual representation
 */
export function formatJobStatus(job: Job): string {
    const statusMap: Record<string, string> = {
        "pending": "PENDING",
        "queued": "QUEUED",
        "running": "RUNNING",
        "completed": "COMPLETED",
        "failed": "FAILED",
        "retrying": "RETRYING",
        "cancelled": "CANCELLED"
    };

    const statusText = statusMap[job.status] || "UNKNOWN";
    const barWidth = 20;
    const filledWidth = Math.round((job.progress / 100) * barWidth);
    const emptyWidth = barWidth - filledWidth;
    const bar = "█".repeat(filledWidth) + "░".repeat(emptyWidth);

    let output = `═ Job Status: ${job.type.toUpperCase()} ═\n`;
    output += `ID: ${job.id}\n`;
    output += `Status: ${statusText}\n`;
    output += `Progress: ${bar} ${job.progress}%\n`;
    output += `Activity: ${job.status_text}\n`;

    if (job.status === "running" || job.status === "retrying" || job.status === "queued" || job.status === "pending") {
        output += `Polling hint: check again in 5-10 seconds.\n`;
    } else {
        output += `Polling hint: no further polling required.\n`;
    }

    if (job.result_url) {
        output += `\nResult: ${job.result_url}\n`;
    }

    if (job.metadata) {
        const metadata = JSON.parse(job.metadata);
        if (metadata.result) output += `\nOutput files and report:\n${JSON.stringify(metadata.result, null, 2)}\n`;
    }
    if (job.error) {
        output += `\nERROR:\n`;
        // Format multi-line errors nicely
        const errorLines = job.error.split('\n');
        errorLines.forEach(line => {
            output += `   ${line}\n`;
        });
        output += `\n`;
    }

    output += `Updated: ${new Date(job.updated_at).toLocaleTimeString()}\n`;
    output += "═".repeat(25) + "\n";

    return output;
}

/**
 * Format dataset search results for human-readable display
 */
export function formatSearchResults(results: DatasetMetadata[]): string {
    if (results.length === 0) {
        return "No datasets found matching your query.";
    }

    let output = `Found ${results.length} dataset(s):\n\n`;
    output += "═".repeat(80) + "\n\n";

    results.forEach((ds, index) => {
        const relevanceScore = (ds as any).relevance_score || 0;

        // Source badge and access level
        const openSources = ["huggingface", "openml", "s3", "uci", "github", "worldbank", "nasa"];
        const isOpen = openSources.includes(ds.source);
        const sourceLabel = ds.source.charAt(0).toUpperCase() + ds.source.slice(1);
        const accessBadge = isOpen ? "Open Access" : "Requires API Key";

        // Safety indicator
        let safetyIndicator = "";
        if (ds.license.category === "safe") {
            safetyIndicator = "Safe";
        } else if (ds.license.category === "restricted") {
            safetyIndicator = "Restricted";
        } else {
            safetyIndicator = "Unknown License";
        }

        // Header
        output += `${index + 1}. ${ds.name}\n`;
        output += `   Source: ${sourceLabel} | ${accessBadge} | ${safetyIndicator}\n`;
        if (ds.vesper_jit_path) {
            const pathLabel =
                ds.vesper_jit_path === "web_jit"
                    ? "JIT web (find → extract → quality)"
                    : ds.vesper_jit_path === "catalog_jit"
                      ? "JIT catalog (live HF/UCI/GitHub/…)"
                      : "Indexed";
            output += `   Path: ${pathLabel}\n`;
        }
        output += `   Relevance: ${(relevanceScore * 100).toFixed(0)}% | ID: ${ds.id}\n\n`;

        // Description
        if (ds.description && ds.description.length > 0) {
            const shortDesc = ds.description.length > 200
                ? ds.description.substring(0, 200) + "..."
                : ds.description;
            output += `   ${shortDesc}\n\n`;
        }

        // Quality warnings
        if (ds.quality_warnings && ds.quality_warnings.length > 0) {
            output += `   Quality Warnings:\n`;
            ds.quality_warnings.forEach(warning => {
                output += `      • ${warning}\n`;
            });
            output += "\n";
        }

        // Key stats
        output += `   Stats:\n`;
        if (ds.downloads) output += `      Downloads: ${ds.downloads.toLocaleString()}\n`;
        if (ds.likes) output += `      Likes: ${ds.likes}\n`;
        if (ds.total_examples) output += `      Examples: ${ds.total_examples.toLocaleString()}\n`;
        if (ds.total_size_mb) output += `      Size: ${ds.total_size_mb} MB\n`;
        output += `      Domain: ${ds.domain || "unknown"}\n`;
        output += `      Task: ${ds.task || "unknown"}\n`;

        // Data splits
        if (ds.splits && ds.splits.length > 0) {
            const splitNames = ds.splits.map(s => s.name).join(", ");
            output += `      Splits: ${splitNames}\n`;
        }

        // License details
        output += `\n   License: ${ds.license.id || "unknown"}\n`;
        if (ds.license.warnings && ds.license.warnings.length > 0) {
            ds.license.warnings.forEach(warning => {
                output += `      WARNING: ${warning}\n`;
            });
        }
        if (ds.license.commercial_use !== undefined) {
            output += `      Commercial use: ${ds.license.commercial_use ? "Yes" : "No"}\n`;
        }

        // Download link
        output += `\n   ${ds.download_url}\n`;

        output += "\n" + "─".repeat(80) + "\n\n";
    });

    return output;
}

/**
 * Format detailed dataset info
 */
export function formatDatasetInfo(ds: DatasetMetadata): string {
    let output = "";

    // Header
    output += "═".repeat(80) + "\n";
    output += `${ds.name}\n`;
    output += "═".repeat(80) + "\n\n";

    // Source and safety
    const openSources = ["huggingface", "openml", "s3", "uci", "github", "worldbank", "nasa"];
    const isOpen = openSources.includes(ds.source);
    const sourceLabel = ds.source.charAt(0).toUpperCase() + ds.source.slice(1);
    const accessBadge = isOpen ? "Open Access" : "Requires API Key";
    let safetyIndicator = "";
    if (ds.license.category === "safe") {
        safetyIndicator = "Safe for use";
    } else if (ds.license.category === "restricted") {
        safetyIndicator = "Restricted - Review license carefully";
    } else {
        safetyIndicator = "Unknown license - Use with caution";
    }

    output += `Source: ${sourceLabel} (${accessBadge})\n`;
    output += `Safety: ${safetyIndicator}\n`;
    output += `ID: ${ds.id}\n\n`;

    if (!isOpen && ds.source === "kaggle") {
        output += `NOTE: This dataset uses the Kaggle connector. Vesper can access it through server-managed credentials when configured, otherwise a Kaggle key is still required.\n\n`;
    }

    if (!isOpen && ds.source === "dataworld") {
        output += `NOTE: This dataset uses the data.world connector. Vesper can access it through a server-managed token when configured.\n\n`;
    }

    // Description
    if (ds.description) {
        output += "Description:\n";
        output += `${ds.description}\n\n`;
    }

    // Quality warnings
    if (ds.quality_warnings && ds.quality_warnings.length > 0) {
        output += "Quality Warnings:\n";
        ds.quality_warnings.forEach(warning => {
            output += `   • ${warning}\n`;
        });
        output += "\n";
    }

    // Metadata
    output += "Metadata:\n";
    output += `   Downloads: ${ds.downloads?.toLocaleString() || "N/A"}\n`;
    output += `   Likes: ${ds.likes || 0}\n`;
    output += `   Quality Score: ${ds.quality_score}/100\n`;
    output += `   Domain: ${ds.domain || "unknown"}\n`;
    output += `   Task: ${ds.task || "unknown"}\n`;
    output += `   Languages: ${ds.languages?.join(", ") || "N/A"}\n`;
    output += `   Last Updated: ${new Date(ds.last_updated).toLocaleDateString()}\n\n`;

    // Data characteristics
    output += "Data Characteristics:\n";
    output += `   Total Examples: ${ds.total_examples?.toLocaleString() || "N/A"}\n`;
    output += `   Total Size: ${ds.total_size_mb ? ds.total_size_mb + " MB" : "N/A"}\n`;
    output += `   Structured: ${ds.is_structured ? "Yes" : "No"}\n`;
    output += `   Has Target Column: ${ds.has_target_column ? "Yes" : "No"}\n`;
    output += `   Format: ${ds.format || "N/A"}\n\n`;

    // Splits
    if (ds.splits && ds.splits.length > 0) {
        output += "Data Splits:\n";
        ds.splits.forEach(split => {
            output += `   • ${split.name}: ${split.num_examples?.toLocaleString() || "?"} examples`;
            if (split.size_bytes) {
                output += ` (${(split.size_bytes / (1024 * 1024)).toFixed(2)} MB)`;
            }
            output += "\n";
        });
        output += "\n";
    }

    // Columns
    if (ds.columns && ds.columns.length > 0) {
        output += "Columns:\n";
        ds.columns.slice(0, 10).forEach(col => {
            const targetMarker = col.is_target ? " [TARGET]" : "";
            output += `   • ${col.name}${targetMarker}`;
            if (col.type) output += ` (${col.type})`;
            output += "\n";
        });
        if (ds.columns.length > 10) {
            output += `   ... and ${ds.columns.length - 10} more columns\n`;
        }
        output += "\n";
    }

    // License
    output += "License Information:\n";
    output += `   License: ${ds.license.id || "unknown"}\n`;
    output += `   Category: ${ds.license.category}\n`;
    output += `   Commercial Use: ${ds.license.commercial_use ? "Allowed" : "Not allowed"}\n`;
    if (ds.license.warnings && ds.license.warnings.length > 0) {
        output += `   Warnings:\n`;
        ds.license.warnings.forEach(warning => {
            output += `      WARNING: ${warning}\n`;
        });
    }
    if (ds.license.usage_restrictions && ds.license.usage_restrictions.length > 0) {
        output += `   Restrictions:\n`;
        ds.license.usage_restrictions.forEach(restriction => {
            output += `      • ${restriction}\n`;
        });
    }
    output += "\n";

    // Safety flags
    output += "Safety Flags:\n";
    output += `   Safe Source: ${ds.is_safe_source ? "Yes" : "No"}\n`;
    output += `   Has Personal Data: ${ds.has_personal_data ? "Yes" : "No"}\n`;
    output += `   Paywalled: ${ds.is_paywalled ? "Yes" : "No"}\n`;
    output += `   Scraped Web Data: ${ds.is_scraped_web_data ? "Yes" : "No"}\n\n`;

    // Tags
    if (ds.tags && ds.tags.length > 0) {
        output += "Tags:\n";
        output += `   ${ds.tags.slice(0, 15).join(", ")}`;
        if (ds.tags.length > 15) {
            output += ` ... and ${ds.tags.length - 15} more`;
        }
        output += "\n\n";
    }

    // Download link
    output += "Download:\n";
    output += `   ${ds.download_url}\n\n`;

    output += "═".repeat(80) + "\n";

    return output;
}
