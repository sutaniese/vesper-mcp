export type WebCoreSourceType = "arxiv" | "github" | "semantic_scholar" | "hackernews" | "s3";

export type WebCoreContentType =
    | "paper_abstract"
    | "paper_fulltext"
    | "repo"
    | "thread"
    | "item"
    | "text";

export interface WebCoreDocument {
    source_type: WebCoreSourceType;
    source_url: string;
    content: string;
    metadata_json: Record<string, any>;
    quality_score: number; // 0-1
    collected_at: string; // ISO
    content_type: WebCoreContentType;
    // Phase 2 provenance: a fused row may be backed by multiple source documents.
    source_chain?: Array<{
        source_type: WebCoreSourceType;
        source_url: string;
        collected_at: string;
        quality_score: number;
    }>;
}

