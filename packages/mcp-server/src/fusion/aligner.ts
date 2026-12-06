import { DatasetColumn, DatasetMetadata } from "../metadata/types.js";
import { FusionConfig, SchemaAlignmentMap, DataType } from "./types.js";

export class SchemaAligner {
    constructor(private config: FusionConfig) { }

    /**
     * Finds common columns across datasets and creates a mapping to canonical names.
     */
    align(datasets: DatasetMetadata[]): SchemaAlignmentMap {
        const alignment: SchemaAlignmentMap = {};

        for (const ds of datasets) {
            alignment[ds.id] = {};
            if (!ds.columns) continue;

            for (const col of ds.columns) {
                const canonicalName = this.getCanonicalName(col.name);
                if (canonicalName) {
                    alignment[ds.id][col.name] = canonicalName;
                }
            }
        }

        return alignment;
    }

    /**
     * Resolves the most specific common type for a canonical column.
     */
    resolveType(canonicalName: string, types: string[]): DataType {
        if (this.config.type_overrides[canonicalName]) {
            return this.config.type_overrides[canonicalName];
        }

        const uniqueTypes = new Set(types.map(t => t.toLowerCase()));
        if (uniqueTypes.size === 1) {
            return Array.from(uniqueTypes)[0] as DataType;
        }

        if (uniqueTypes.has("float") || uniqueTypes.has("number")) {
            return "number";
        }

        return "string"; // Default to string for mixed types
    }

    private getCanonicalName(colName: string): string | null {
        // Direct match with any canonical name
        for (const canonical in this.config.column_aliases) {
            if (canonical.toLowerCase() === colName.toLowerCase()) {
                return canonical;
            }
            // Match with aliases
            const aliases = this.config.column_aliases[canonical];
            if (aliases.some((a: string) => a.toLowerCase() === colName.toLowerCase())) {
                return canonical;
            }
        }

        // If no alias, use the name itself if it's already one of the canonical names we expect
        // This is a bit recursive, let's simplify.
        return null;
    }
}
