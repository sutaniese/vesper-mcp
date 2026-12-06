export type SplitType = "random" | "stratified" | "time" | "group";

export interface SplitConfig {
    type: SplitType;
    ratios: {
        train: number;
        val: number;
        test: number;
        holdout: number;
    }; // Must sum to 1.0
    target_column?: string; // For Stratified split
    time_column?: string;   // For Time-based split
    group_column?: string; // For Group-based split (prevent leakage)
    shuffle?: boolean;
    random_seed?: number;
}

export interface SplitResult {
    success: boolean;
    paths: {
        train: string;
        val: string;
        test: string;
        holdout: string;
    };
    stats: {
        train_rows: number;
        val_rows: number;
        test_rows: number;
        holdout_rows: number;
        class_distribution?: Record<string, any>; // For validating stratified splits
    };
    error?: string;
}

export interface ValidationReport {
    leakage_detected: boolean;
    leakage_count: number;
    distribution_mismatch: boolean;
    warnings: string[];
}
