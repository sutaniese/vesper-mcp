export type LicenseCategory = "safe" | "restricted" | "unknown";

export type UsageRestriction = "commercial" | "non-commercial" | "academic-only" | "no-derivatives" | "none";

export interface DatasetLicense {
    id: string;
    name?: string;
    category: LicenseCategory;
    url?: string;
    commercial_use?: boolean;
    usage_restrictions: UsageRestriction[];
    warnings: string[];
    requires_consent?: boolean; // For GDPR-sensitive, Kaggle competitions, etc.
}

export interface DatasetSplit {
    name: string;
    num_examples: number;
    size_bytes?: number;
}

export interface DatasetColumn {
    name: string;
    type?: string; // e.g., "string", "int", "float", "bool"
    is_target?: boolean; // Is this the label/target column?
}

export interface DatasetMetadata {
    id: string;
    source:
        | "huggingface"
        | "kaggle"
        | "openml"
        | "dataworld"
        | "s3"
        | "bigquery"
        | "uci"
        | "github"
        | "worldbank"
        | "nasa"
        | "arxiv"
        | "semantic_scholar"
        | "hackernews";
    name: string;
    description: string;
    downloads: number;
    likes: number;
    stars?: number;
    tags: string[];
    last_updated: string;

    task: string;
    languages: string[];
    domain?: string; // Domain classification (medicine, healthcare, security, etc.)

    splits: DatasetSplit[];
    license: DatasetLicense;

    quality_score: number;
    quality_warnings: string[]; // Reasons why this dataset might be "low quality"

    // Optional metadata fields used by Web Core document adapters.
    // (These are not required for dataset export flows.)
    authors?: string[];

    download_url: string;
    format?: string; // CSV, JSON, Parquet, etc.

    // Technical metadata
    total_examples: number;
    row_count_version?: number;
    row_count_source?: string;
    total_size_bytes?: number;
    total_size_mb?: number;
    columns?: DatasetColumn[];
    is_structured: boolean; // Ready-to-use structured data
    has_target_column: boolean;

    // Data safety flags
    is_safe_source: boolean; // Not from unsafe sources
    has_personal_data: boolean;
    is_paywalled: boolean;
    is_scraped_web_data: boolean;
    uses_https: boolean;

    // Custom flags
    has_train_split: boolean;
    has_test_split: boolean;
    has_validation_split: boolean;

    // Documentation
    description_length: number;
    has_readme: boolean;

    // Search metadata (added dynamically during search)
    relevance_score?: number;

    /** How this row entered the index (vesper_search transparency: index vs catalog JIT vs web JIT) */
    vesper_jit_path?: "index" | "catalog_jit" | "web_jit";

    // Optional fields used by Phase 1 Web Core outputs.
    // When present, Web Core normalizers should prefer these over `description` for the document `content` field.
    webcore_content?: string;
    webcore_content_kind?: "pdf_text" | "readme_text";

    // Hydration status
    is_incomplete?: boolean; // True if only bulk metadata is available (needs hydration)
    metadata_url?: string; // Original URL for the dataset metadata
    install_path?: string; // Local installation path
    image_report?: ImageQualityReport; // Image quality metrics
    audio_report?: AudioQualityReport; // Audio quality metrics
    video_report?: VideoQualityReport; // Video quality metrics
    unified_quality_report?: UnifiedQualityReport; // Consolidated quality report
}

export interface ImageQualityReport {
    total_images: number;
    corrupted_count: number;
    failed_count: number;
    average_width: number;
    average_height: number;
    blurry_count: number;
    individual_results: {
        filename: string;
        path: string;
        status: string;
        width?: number;
        height?: number;
        format?: string;
        mode?: string;
        blur_score?: number;
        is_blurry?: boolean;
        brightness?: number;
        aspect_ratio?: number;
        error?: string;
    }[];
}

export interface AudioQualityReport {
    total_files: number;
    ok_files: number;
    failed_files: number;
    avg_audio_duration?: number;
    details: {
        status: string;
        type?: string;
        filename?: string;
        sample_rate?: number;
        duration?: number;
        avg_volume_rms?: number;
        is_silent?: boolean;
        error?: string;
    }[];
}

export interface VideoQualityReport {
    total_files: number;
    ok_files: number;
    failed_files: number;
    avg_video_duration?: number;
    avg_fps?: number;
    details: {
        status: string;
        type?: string;
        filename?: string;
        width?: number;
        height?: number;
        fps?: number;
        duration?: number;
        frame_count?: number;
        corruption_risk?: string;
        error?: string;
    }[];
}

export interface UnifiedQualityReport {
    dataset_id: string;
    modalities: string[]; // e.g., ["text", "image", "audio"]
    overall_quality_score: number; // 0-100
    text_quality?: {
        row_count: number;
        column_count: number;
        missing_percentage: number;
        duplicate_percentage: number;
    };
    image_quality?: {
        total_images: number;
        corrupted_count: number;
        avg_resolution: string;
        blurry_percentage: number;
    };
    audio_quality?: {
        total_files: number;
        avg_duration: number;
        avg_sample_rate: number;
        silent_percentage: number;
    };
    video_quality?: {
        total_files: number;
        avg_duration: number;
        avg_fps: number;
        corruption_risk_high: number;
    };
    recommendations: string[];
    generated_at: string;
}
