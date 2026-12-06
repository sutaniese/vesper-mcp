import { DatasetColumn } from "../metadata/types.js";

export type DataType = "string" | "number" | "boolean" | "date" | "object";

export interface FusionConfig {
    target_column?: string; // Canonical name for the label/target
    column_aliases: Record<string, string[]>; // Canonical -> Aliases
    type_overrides: Record<string, DataType>;
    dedupe_config: {
        exact: boolean;
        fuzzy: boolean;
        fuzzy_threshold: number;
        fuzzy_columns: string[];
    };
    label_map?: Record<string, any>; // Unified label mapping
    multi_to_binary?: {
        positive_classes: any[];
        negative_label: any;
        positive_label: any;
    };
}

export interface FusionStats {
    total_input_rows: number;
    total_output_rows: number;
    duplicates_removed: number;
    fuzzy_duplicates_removed: number;
    schema_overlaps: string[];
    label_distribution: Record<string, number>;
}

export interface FusionResult {
    success: boolean;
    output_path: string;
    stats: FusionStats;
    warnings: string[];
    error?: string;
}

export interface SchemaAlignmentMap {
    [datasetId: string]: {
        [sourceCol: string]: string; // Mapping source column to canonical column
    };
}
