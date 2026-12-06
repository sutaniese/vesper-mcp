export type OperationType =
    | "RemoveDuplicates"
    | "DropColumns"
    | "FillMissing"
    | "FixTypes"
    | "RemoveOutliers"
    | "CleanText"
    | "EncodeCategories"
    | "NormalizeText"
    | "RenameTarget";

export type CleaningFormat = "csv" | "parquet";

export interface CleaningOperation {
    type: OperationType;
    params: Record<string, any>;
    reason: string; // "High null count (95%)"
}

export interface CleaningPlan {
    dataset_id: string;
    operations: CleaningOperation[];
    estimated_impact: {
        rows_saved?: number;
        columns_saved?: number;
        quality_score_improvement: number;
    };
}

export interface CleaningResult {
    success: boolean;
    rows_affected: number;
    columns_affected: number;
    output_path?: string;
    error?: string;
    report?: Record<string, unknown>;
    logs: string[];
}
