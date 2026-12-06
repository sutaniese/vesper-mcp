export type ExportFormat = "feather" | "parquet" | "csv" | "jsonl" | "arrow" | "tfrecord";

export interface ExportOptions {
    compression?: "snappy" | "gzip" | "brotli" | "zstd" | "lz4" | "uncompressed";
    batchSize?: number; // mainly for streaming exports in future
    random_seed?: number;
    /** Only export these columns (faster for wide datasets) */
    columns?: string[];
    /** Random-sample this many rows before writing (faster for huge datasets) */
    sample_rows?: number;
    /** Generate a small CSV preview alongside binary exports */
    preview?: boolean;
    /** Skip quality analysis + cleaning – just export raw data */
    fast?: boolean;
}

export interface PackageMetadata {
    name: string;
    version: string;
    description?: string;
    license?: string;
    author?: string;
    tags?: string[];
}

export interface PackageResult {
    success: boolean;
    packagePath: string;
    manifest: any;
    error?: string;
}

export interface ExportResult {
    success: boolean;
    output_path: string;
    rows?: number;
    columns?: number;
    format: string;
    compression?: string;
    file_size_mb?: number;
    elapsed_seconds?: number;
    preview_path?: string;
    error?: string;
}
