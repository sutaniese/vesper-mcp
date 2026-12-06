import { cleaningOptionsSchema, splitConfigSchema, operationsSchema, splitsSchema } from "./options.js";
export function listTools() {
    return {
        tools: [
            {
                name: "vesper_search",
                description: "Search for datasets using natural language. Supports negative keywords (e.g., 'finance -crypto'). Returns formatted results with safety indicators, quality warnings, and source badges.",
                inputSchema: {
                    type: "object",
                    properties: {
                        query: {
                            type: "string",
                            description: "The search query. Use -term to exclude keywords.",
                        },
                        enable_jit: {
                            type: "boolean",
                            description: "JIT when the index is weak: catalog live fetch (HF/UCI/GitHub/…) then web (find→extract→quality) if HuggingFace/Kaggle have no hits. Default: true; set false to disable.",
                        },
                    },
                    required: ["query"],
                },
            },
            {
                name: "unified_dataset_api",
                description: "Single facade over multiple external dataset providers. Supports provider discovery, dataset search, dataset download, and dataset info through one MCP tool using public access and server-managed credentials when available.",
                inputSchema: {
                    type: "object",
                    properties: {
                        splits: splitsSchema,
                        operation: {
                            type: "string",
                            enum: ["providers", "discover", "download", "info"],
                            description: "Gateway operation to execute.",
                        },
                        source: {
                            type: "string",
                            enum: ["auto", "huggingface", "kaggle", "openml", "dataworld", "arxiv", "github", "s3", "bigquery"],
                            description: "Optional provider selector. Use 'auto' to let Vesper choose a compatible backend.",
                        },
                        query: {
                            type: "string",
                            description: "Dataset discovery query. Required for operation='discover'.",
                        },
                        dataset_id: {
                            type: "string",
                            description: "Dataset identifier or object reference. Required for operation='download' and operation='info'. Supports prefixed ids like 'huggingface:user/dataset' and public S3 URIs like 's3://bucket/key'.",
                        },
                        limit: {
                            type: "number",
                            description: "Max results for operation='discover' (default: 10).",
                        },
                        target_dir: {
                            type: "string",
                            description: "Optional output directory for operation='download'. Defaults to the current working directory when omitted.",
                        },
                        output_dir: {
                            type: "string",
                            description: "Alias for target_dir. Defaults to the current working directory when omitted.",
                        },
                        public_only: {
                            type: "boolean",
                            description: "When true, discover/info stay on public providers only unless a specific source is requested.",
                        },
                        include_unavailable: {
                            type: "boolean",
                            description: "When true, operation='providers' includes connectors that are scaffolded but not currently configured.",
                        },
                        agent_id: {
                            type: "string",
                            description: "Strongly recommended: caller agent identity for lineage/audit.",
                        },
                        pipeline_id: {
                            type: "string",
                            description: "Strongly recommended: workflow/pipeline identifier for lineage/audit.",
                        },
                    },
                    required: ["operation"],
                },
            },
            {
                name: "vesper_web_find",
                description: "Phase 1 Web Core: search web-native sources (ArXiv, GitHub) and return structured, validated documents using a unified schema (source_type, source_url, content, metadata_json, quality_score, collected_at, content_type).",
                inputSchema: {
                    type: "object",
                    properties: {
                        query: { type: "string", description: "Natural language query, e.g. 'agentic RAG evaluation'" },
                        sources: {
                            type: "array",
                            items: { type: "string", enum: ["arxiv", "github", "semantic_scholar", "hackernews"] },
                            description: "Optional subset of sources. Defaults to ['arxiv','github'] when omitted.",
                        },
                        limit: { type: "number", description: "Max documents to return (default 10, max 50)." },
                        arxiv_full_text: { type: "boolean", description: "When true, fetch and parse ArXiv PDFs and return full text as document content (slower)." },
                        github_include_readme: { type: "boolean", description: "When true, fetch and include GitHub README.md text as document content (slower)." },
                        agent_id: { type: "string", description: "Strongly recommended: caller agent identity for lineage/audit." },
                        pipeline_id: { type: "string", description: "Strongly recommended: workflow/pipeline identifier for lineage/audit." },
                    },
                    required: ["query"],
                },
            },
            {
                name: "vesper_extract_web",
                description: "Phase 3 Structured Web extraction. Whitelist-only domains, deterministic extraction (tables/lists/infobox), schema validation, and cache fallback on live extraction failure.",
                inputSchema: {
                    type: "object",
                    properties: {
                        url: { type: "string", description: "Target URL from approved whitelist domains." },
                        mode: { type: "string", enum: ["auto", "table", "list", "infobox"], description: "Extraction mode (default auto)." },
                        strict_schema: { type: "boolean", description: "When true (default), enforce domain-specific required fields." },
                        schema: {
                            type: "object",
                            properties: {
                                required_fields: {
                                    type: "array",
                                    items: { type: "string" },
                                    description: "Optional required top-level fields in extracted data payload."
                                }
                            }
                        }
                    },
                    required: ["url"],
                },
            },
            {
                name: "discover_datasets",
                description: "Discover datasets from a specific source. Public providers work keylessly; Kaggle and data.world can also be exposed through server-managed credentials.",
                inputSchema: {
                    type: "object",
                    properties: {
                        query: {
                            type: "string",
                            description: "Search query, e.g. 'credit risk'.",
                        },
                        source: {
                            type: "string",
                            enum: ["huggingface", "kaggle", "openml", "dataworld", "arxiv", "github"],
                            description: "Data source to discover from.",
                        },
                        limit: {
                            type: "number",
                            description: "Max results to return (default: 10).",
                        },
                    },
                    required: ["query"],
                },
            },
            {
                name: "download_dataset",
                description: "Download a dataset by source and ID/slug into a local directory. Defaults to HuggingFace and fetches ALL source splits/shards; pass splits to select explicitly. Returns paths, per-split row counts and fetched split names. Public providers work keylessly, while Kaggle and data.world can use server-managed credentials when configured.",
                inputSchema: {
                    type: "object",
                    properties: {
                        splits: splitsSchema,
                        source: {
                            type: "string",
                            enum: ["huggingface", "kaggle", "openml", "dataworld"],
                            description: "Dataset source (default: huggingface). HuggingFace and OpenML work without credentials.",
                        },
                        dataset_id: {
                            type: "string",
                            description: "Dataset ID/slug (e.g. user/dataset for Kaggle or HF).",
                        },
                        target_dir: {
                            type: "string",
                            description: "Optional target directory for downloaded files. Defaults to the current working directory when omitted.",
                        },
                        output_dir: {
                            type: "string",
                            description: "Alias for target_dir. Defaults to the current working directory when omitted.",
                        }
                    },
                    required: ["dataset_id"],
                },
            },
            {
                name: "vesper_download_assets",
                description: "Download real image/media assets using smart source-aware recipes (HuggingFace, Kaggle, direct URL). Auto-detects image columns from HF feature types, column names, and value patterns. Supports PIL Images, URL-based images, and binary image data.",
                inputSchema: {
                    type: "object",
                    properties: {
                        dataset_id: { type: "string", description: "Unique dataset identifier (e.g. 'user/dataset')." },
                        source: { type: "string", enum: ["huggingface", "kaggle", "url"], description: "Asset source type." },
                        repo_id: { type: "string", description: "Repo ID for HuggingFace (e.g. 'user/dataset'). Auto-inferred from dataset_id if omitted." },
                        kaggle_ref: { type: "string", description: "Kaggle dataset ref (owner/dataset)." },
                        urls: { type: "array", items: { type: "string" }, description: "Direct asset URLs." },
                        output_format: { type: "string", enum: ["webdataset", "imagefolder", "parquet"], description: "Output asset format." },
                        target_dir: { type: "string", description: "Optional local directory where downloaded assets should be written. If provided, Vesper writes directly to this directory instead of managed asset storage." },
                        output_dir: { type: "string", description: "Alias for target_dir. When provided, downloaded assets are written directly to this local directory." },
                        max_items: { type: "number", description: "Optional cap on number of assets to fetch." },
                        workers: { type: "number", description: "Parallel worker count (default 8)." },
                        image_column: { type: "string", description: "Explicit image column name. If omitted, auto-detected from HF features, column names, and sample values." },
                    },
                    required: ["dataset_id", "source"],
                },
            },
            {
                name: "configure_keys",
                description: "One-time optional key setup for external sources (Kaggle, data.world, gated HF). Core tools do not require keys.",
                inputSchema: {
                    type: "object",
                    properties: {
                        hf_token: { type: "string", description: "Optional Hugging Face token for gated/private datasets" },
                        kaggle_username: { type: "string", description: "Optional Kaggle username" },
                        kaggle_key: { type: "string", description: "Optional Kaggle API key" },
                        dataworld_token: { type: "string", description: "Optional data.world API token" }
                    },
                },
            },
            {
                name: "get_dataset_info",
                description: "Get detailed metadata for a specific dataset by its ID. Returns comprehensive information including license, safety flags, and data characteristics.",
                inputSchema: {
                    type: "object",
                    properties: {
                        dataset_id: {
                            type: "string",
                            description: "The unique dataset ID (e.g., 'user/dataset_name' for HuggingFace, 'kaggle:username/dataset' for Kaggle, 'openml:1234' for OpenML, or 'dataworld:owner/id' for data.world)",
                        },
                    },
                    required: ["dataset_id"],
                },
            },
            {
                name: "quality_analyze",
                description: "Unified quality tool. operation='dataset' (tabular quality), 'image', 'media', or 'report' (multimodal report).",
                inputSchema: {
                    type: "object",
                    properties: {
                        operation: {
                            type: "string",
                            enum: ["dataset", "image", "media", "report"],
                            description: "Quality analysis mode. Defaults to 'dataset'.",
                        },
                        dataset_id: {
                            type: "string",
                            description: "Dataset ID for operation='dataset' or operation='report'.",
                        },
                        dataset_path: {
                            type: "string",
                            description: "Absolute dataset directory path for operation='report'.",
                        },
                        path: {
                            type: "string",
                            description: "Absolute file/folder path for operation='image' or operation='media'.",
                        },
                    },
                },
            },
            {
                name: "preview_cleaning",
                description: "Dry-run of the cleaning plan. Shows what WOULD be cleaned without modifying data.",
                inputSchema: {
                    type: "object",
                    properties: {
                        dataset_id: {
                            type: "string",
                            description: "The dataset ID to preview cleaning for.",
                        },
                    },
                    required: ["dataset_id"],
                },
            },
            {
                name: "custom_clean",
                description: "Prefer this tool over writing Python to clean local datasets. Use cleaning_options (NFC, whitespace, HTML entities, normalized dedup, conflicting labels, script/language filters) or operations (CleanText, NormalizeText, RemoveDuplicates, DropColumns, FillMissing, FixTypes, RemoveOutliers, EncodeCategories, RenameTarget). Returns a job ID; check_job_status returns output path, row counts and a report of removed rows by reason. Requires a local file or downloaded dataset.",
                inputSchema: {
                    type: "object",
                    properties: {
                        dataset_id: {
                            type: "string",
                            description: "The dataset ID to clean.",
                        },
                        operations: operationsSchema,
                        cleaning_options: cleaningOptionsSchema,
                    },
                    required: ["dataset_id"],
                },
            },
            {
                name: "prepare_dataset",
                description: "Prefer Vesper preparation over writing custom Python. Search/download a dataset (all HF splits by default), apply cleaning_options, and write train/val/test Parquet files when split_config is supplied. Supports seeded label stratification and normalized-text cleaning. Returns a job ID; check_job_status returns every output path and row count, fetched source splits, cleaning report and manifest path. Omitted cleaning/split options preserve all downloaded rows in one Parquet file. Jobs can be cancelled with cancel_job.",
                inputSchema: {
                    type: "object",
                    properties: {
                        query: { type: "string" },
                        requirements: { type: "string" },
                        target_dir: { type: "string", description: "Optional local directory for the prepared dataset. Defaults to the current working directory when omitted." },
                        output_dir: { type: "string", description: "Alias for target_dir. Defaults to the current working directory when omitted." },
                        splits: splitsSchema,
                        cleaning_options: cleaningOptionsSchema,
                        split_config: splitConfigSchema,
                        agent_id: { type: "string", description: "Strongly recommended: caller agent identity for lineage/audit." },
                        pipeline_id: { type: "string", description: "Strongly recommended: workflow/pipeline identifier for lineage/audit." },
                    },
                    required: ["query"],
                },
            },
            {
                name: "compare_datasets",
                description: "Compare 2-3 datasets side-by-side.",
                inputSchema: {
                    type: "object",
                    properties: {
                        dataset_ids: {
                            type: "array",
                            items: { type: "string" },
                        },
                    },
                    required: ["dataset_ids"],
                },
            },
            {
                name: "cancel_job",
                description: "Cancel a queued or running preparation/cleaning job. Aborts active downloads/Python work, stops retries and returns terminal status. Completed jobs are returned unchanged.",
                inputSchema: { type: "object", properties: { job_id: { type: "string", minLength: 1 } }, required: ["job_id"] },
            },
            {
                name: "check_job_status",
                description: "Check the status of an asynchronous job.",
                inputSchema: {
                    type: "object",
                    properties: {
                        job_id: { type: "string" },
                    },
                    required: ["job_id"],
                },
            },
            {
                name: "export_dataset",
                description: "Export a dataset to a local directory. Use format='parquet' (default) for efficient analytics and broad interoperability. Add fast=true to skip quality/cleaning steps.",
                inputSchema: {
                    type: "object",
                    properties: {
                        dataset_id: {
                            type: "string",
                            description: "The unique dataset ID.",
                        },
                        target_dir: {
                            type: "string",
                            description: "Optional custom local directory for export. Defaults to the current working directory when omitted.",
                        },
                        output_dir: {
                            type: "string",
                            description: "Alias for target_dir. Defaults to the current working directory when omitted.",
                        },
                        format: {
                            type: "string",
                            enum: ["feather", "parquet", "csv", "jsonl", "arrow"],
                            description: "Output format. parquet (default, analytics-friendly), feather (fast local IO), csv (human-readable).",
                        },
                        compression: {
                            type: "string",
                            enum: ["lz4", "zstd", "snappy", "gzip", "uncompressed"],
                            description: "Compression algorithm. Default: lz4 for feather, snappy for parquet, none for csv.",
                        },
                        fast: {
                            type: "boolean",
                            description: "Skip quality analysis and cleaning – raw export only. Much faster. Default: false.",
                        },
                        preview: {
                            type: "boolean",
                            description: "Generate a small 500-row CSV preview alongside binary exports. Default: false.",
                        },
                        sample_rows: {
                            type: "number",
                            description: "Export only this many random rows (faster for huge datasets).",
                        },
                        columns: {
                            type: "array",
                            items: { type: "string" },
                            description: "Export only these columns (faster for wide datasets).",
                        },
                        agent_id: {
                            type: "string",
                            description: "Strongly recommended: caller agent identity for lineage/audit.",
                        },
                        pipeline_id: {
                            type: "string",
                            description: "Strongly recommended: workflow/pipeline identifier for lineage/audit.",
                        },
                    },
                    required: ["dataset_id"],
                },
            },
            {
                name: "vesper_list_datasets",
                description: "List local prepared datasets from the Vesper registry (dataset_id and local_path).",
                inputSchema: {
                    type: "object",
                    properties: {},
                },
            },
            {
                name: "lineage",
                description: "Unified lineage tool. operation='get' returns lineage/provenance history, operation='diff' compares two versions.",
                inputSchema: {
                    type: "object",
                    properties: {
                        operation: {
                            type: "string",
                            enum: ["get", "diff"],
                            description: "Lineage operation. Defaults to 'get'.",
                        },
                        dataset_id: {
                            type: "string",
                            description: "Dataset ID (base or versioned).",
                        },
                        from_version: {
                            type: "number",
                            description: "Source lineage version number (required for operation='diff').",
                        },
                        to_version: {
                            type: "number",
                            description: "Target lineage version number (required for operation='diff').",
                        },
                    },
                    required: ["dataset_id"],
                },
            },
            {
                name: "vesper_convert_format",
                description: "Convert a dataset file between formats (CSV, Parquet, JSON, JSONL). Auto-detects input format from extension. Saves output in the same directory with the new extension and registers it in the Vesper registry.",
                inputSchema: {
                    type: "object",
                    properties: {
                        file_path: {
                            type: "string",
                            description: "Absolute path to the input dataset file.",
                        },
                        target_format: {
                            type: "string",
                            enum: ["csv", "parquet", "json", "jsonl"],
                            description: "The desired output format.",
                        },
                        agent_id: {
                            type: "string",
                            description: "Strongly recommended: caller agent identity for lineage/audit.",
                        },
                        pipeline_id: {
                            type: "string",
                            description: "Strongly recommended: workflow/pipeline identifier for lineage/audit.",
                        },
                    },
                    required: ["file_path", "target_format"],
                },
            },
            {
                name: "vesper_normalize_schema",
                description: "Normalize ragged JSON/JSONL rows into a schema-uniform JSONL (or JSON) by flattening metadata_json into stable columns (fills missing values with null). Useful before converting fused WebCore JSON to Parquet.",
                inputSchema: {
                    type: "object",
                    properties: {
                        file_path: {
                            type: "string",
                            description: "Absolute path to the input file (.json or .jsonl). If it's a fused Vesper output JSON, tool will extract results[].",
                        },
                        output_format: {
                            type: "string",
                            enum: ["jsonl", "json"],
                            description: "Output format for normalized rows. Default: jsonl.",
                        },
                        output_dir: {
                            type: "string",
                            description: "Directory to write normalized output. Default: ~/.vesper/data/normalized_schema",
                        },
                        flatten_metadata_json: {
                            type: "boolean",
                            description: "Flatten metadata_json into metadata__* columns. Default: true.",
                        },
                        max_keys: {
                            type: "number",
                            description: "Max number of metadata_json keys to materialize as columns. Extra keys go into metadata_json_blob (if extras_mode='blob'). Default: 200.",
                        },
                        extras_mode: {
                            type: "string",
                            enum: ["blob", "drop"],
                            description: "How to handle metadata_json keys beyond max_keys. blob keeps them in metadata_json_blob; drop discards them. Default: blob.",
                        },
                        agent_id: {
                            type: "string",
                            description: "Strongly recommended: caller agent identity for lineage/audit.",
                        },
                        pipeline_id: {
                            type: "string",
                            description: "Strongly recommended: workflow/pipeline identifier for lineage/audit.",
                        },
                    },
                    required: ["file_path"],
                },
            },
            {
                name: "fuse",
                description: "Unified fusion tool. operation='tabular' for row/column dataset fusion, operation='web' for web-native multi-source fusion.",
                inputSchema: {
                    type: "object",
                    properties: {
                        operation: {
                            type: "string",
                            enum: ["tabular", "web"],
                            description: "Fusion operation mode. Defaults to 'tabular'.",
                        },
                        sources: {
                            type: "array",
                            description: "For tabular: dataset IDs/paths. For web: source query objects.",
                            items: {
                                oneOf: [
                                    { type: "string" },
                                    {
                                        type: "object",
                                        properties: {
                                            type: { type: "string", enum: ["arxiv", "github", "semantic_scholar", "hackernews", "s3"] },
                                            query: { type: "string" },
                                            max_results: { type: "number" },
                                            min_stars: { type: "number" },
                                            bucket: { type: "string" },
                                            path: { type: "string" },
                                            region: { type: "string" },
                                        },
                                        required: ["type", "query"],
                                    },
                                ],
                            },
                        },
                        strategy: { type: "string", enum: ["concat", "join"] },
                        join_on: { oneOf: [{ type: "string" }, { type: "array", items: { type: "string" } }] },
                        how: { type: "string", enum: ["inner", "left", "outer"] },
                        dedup: { type: "boolean" },
                        run_quality_after: { type: "boolean" },
                        leakage_check: { type: "boolean" },
                        output_format: { type: "string", enum: ["feather", "parquet", "csv", "jsonl", "arrow"] },
                        compression: { type: "string", enum: ["lz4", "zstd", "snappy", "gzip", "uncompressed"] },
                        preview: { type: "boolean" },
                        merge_strategy: { type: "string", enum: ["union", "dedup"] },
                        deduplication: { type: "string", enum: ["semantic", "exact", "none"] },
                        agent_id: { type: "string", description: "Strongly recommended: caller agent identity for lineage/audit." },
                        pipeline_id: { type: "string", description: "Strongly recommended: workflow/pipeline identifier for lineage/audit." },
                    },
                    required: ["sources"],
                },
            },
        ],
    };
}
