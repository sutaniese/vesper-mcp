export interface DistributionStat {
    min: number;
    max: number;
    mean: number;
    std: number;
    p25: number;
    p50: number;
    p75: number;
}

export interface ColumnStats {
    name: string;
    type: string;
    inferred_type: string; // What the data actually looks like (e.g., "Integer", "Date")
    missing_count: number;
    missing_percentage: number;
    unique_count: number;
    is_constant: boolean;
    is_mixed_type: boolean; // e.g. string column with numbers
    distribution?: DistributionStat; // Only for numeric
    top_values?: { [key: string]: number }; // For categorical
}

export interface QualityReport {
    row_count: number;
    column_count: number;
    duplicate_rows: number;
    duplicate_percentage: number;
    columns: ColumnStats[];
    warnings: string[];
    schema_warnings: string[];
    contamination_warning?: string; // Data leakage detected
    text_duplicates?: number; // Fuzzy/text duplicate count
    class_imbalance_warnings?: string[]; // Bias detection
    pii_warnings?: string[]; // Potential PII leakage
    overall_score: number; // 0-100 score based on quality metrics
}
