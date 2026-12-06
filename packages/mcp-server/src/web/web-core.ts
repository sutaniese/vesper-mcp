import { ArxivSource } from "../metadata/arxiv-source.js";
import { GithubSource } from "../metadata/github-source.js";
import { SemanticScholarSource } from "../metadata/semantic-scholar-source.js";
import { HackerNewsSource } from "../metadata/hackernews-source.js";
import type { WebCoreDocument, WebCoreSourceType } from "./types.js";
import type { DatasetMetadata } from "../metadata/types.js";

function nowIso() {
    return new Date().toISOString();
}

function clamp01(x: number): number {
    if (!Number.isFinite(x)) return 0;
    return Math.max(0, Math.min(1, x));
}

function scoreTo01(score0to100: number): number {
    return clamp01(Number(score0to100 || 0) / 100);
}

export class WebCoreEngine {
    constructor(
        private readonly deps: {
            arxivSource: ArxivSource;
            githubSource: GithubSource;
            semanticScholarSource: SemanticScholarSource;
            hackerNewsSource: HackerNewsSource;
        }
    ) { }

    async find(input: {
        query: string;
        sources?: WebCoreSourceType[];
        limit?: number;
        arxiv_full_text?: boolean;
        github_include_readme?: boolean;
    }): Promise<{
        query: string;
        sources: WebCoreSourceType[];
        results: WebCoreDocument[];
        collected_at: string;
        telemetry?: {
            per_source: Array<{
                source: WebCoreSourceType;
                cache_hit: boolean;
                latency_ms: number;
                result_count: number;
                error?: string;
                rate_limited?: boolean;
                pdf_extract_ms_total?: number;
                readme_fetch_ms_total?: number;
            }>;
        };
    }> {
        const query = String(input.query || "").trim();
        if (!query) throw new Error("query is required");

        const limit = Math.max(1, Math.min(50, Number(input.limit || 10)));
        const requested = (input.sources && input.sources.length > 0 ? input.sources : ["arxiv", "github"])
            .filter((s) => s === "arxiv" || s === "github" || s === "semantic_scholar" || s === "hackernews");
        const arxivFullText = input.arxiv_full_text === true;
        const githubIncludeReadme = input.github_include_readme === true;

        const collectedAt = nowIso();
        const results: WebCoreDocument[] = [];
        const telemetry: {
            per_source: Array<{
                source: WebCoreSourceType;
                cache_hit: boolean;
                latency_ms: number;
                result_count: number;
                error?: string;
                rate_limited?: boolean;
                pdf_extract_ms_total?: number;
                readme_fetch_ms_total?: number;
            }>;
        } = { per_source: [] };

        const perSource = Math.max(1, Math.ceil(limit / Math.max(1, requested.length)));
        for (const source of requested) {
            if (source === "arxiv") {
                const t0 = Date.now();
                try {
                    const out = await this.deps.arxivSource.discoverWithTelemetry(query, perSource, { full_text: arxivFullText });
                    const docs = out.results.map((m) => this.fromArxiv(m, collectedAt)).filter((d) => d !== null) as WebCoreDocument[];
                    results.push(...docs);
                    telemetry.per_source.push({
                        source,
                        cache_hit: out.cacheHit,
                        latency_ms: out.latencyMs || (Date.now() - t0),
                        result_count: docs.length,
                        pdf_extract_ms_total: out.pdf_extract_ms_total,
                    });
                } catch (e: any) {
                    telemetry.per_source.push({
                        source,
                        cache_hit: false,
                        latency_ms: Date.now() - t0,
                        result_count: 0,
                        error: e?.message || String(e),
                    });
                }
            }
            if (source === "github") {
                const t0 = Date.now();
                try {
                    const out = await this.deps.githubSource.discoverWithTelemetry(query, perSource, { include_readme: githubIncludeReadme });
                    const docs = out.results.map((m) => this.fromGithub(m, collectedAt)).filter((d) => d !== null) as WebCoreDocument[];
                    results.push(...docs);
                    telemetry.per_source.push({
                        source,
                        cache_hit: out.cacheHit,
                        latency_ms: out.latencyMs || (Date.now() - t0),
                        result_count: docs.length,
                        readme_fetch_ms_total: out.readme_fetch_ms_total,
                    });
                } catch (e: any) {
                    telemetry.per_source.push({
                        source,
                        cache_hit: false,
                        latency_ms: Date.now() - t0,
                        result_count: 0,
                        error: e?.message || String(e),
                    });
                }
            }
            if (source === "semantic_scholar") {
                const t0 = Date.now();
                try {
                    const out = await this.deps.semanticScholarSource.discoverWithTelemetry(query, perSource);
                    const docs = out.results.map((m) => this.fromSemanticScholar(m, collectedAt)).filter((d) => d !== null) as WebCoreDocument[];
                    results.push(...docs);
                    telemetry.per_source.push({
                        source,
                        cache_hit: out.cacheHit,
                        latency_ms: out.latencyMs || (Date.now() - t0),
                        result_count: docs.length,
                        rate_limited: !!out.rateLimited,
                    });
                } catch (e: any) {
                    telemetry.per_source.push({
                        source,
                        cache_hit: false,
                        latency_ms: Date.now() - t0,
                        result_count: 0,
                        error: e?.message || String(e),
                        rate_limited: String(e?.message || "").includes("429"),
                    });
                }
            }
            if (source === "hackernews") {
                const t0 = Date.now();
                try {
                    const out = await this.deps.hackerNewsSource.discoverWithTelemetry(query, perSource);
                    const docs = out.results.map((m) => this.fromHackerNews(m, collectedAt)).filter((d) => d !== null) as WebCoreDocument[];
                    results.push(...docs);
                    telemetry.per_source.push({
                        source,
                        cache_hit: out.cacheHit,
                        latency_ms: out.latencyMs || (Date.now() - t0),
                        result_count: docs.length,
                    });
                } catch (e: any) {
                    telemetry.per_source.push({
                        source,
                        cache_hit: false,
                        latency_ms: Date.now() - t0,
                        result_count: 0,
                        error: e?.message || String(e),
                    });
                }
            }
        }

        return {
            query,
            sources: requested,
            results: results.slice(0, limit),
            collected_at: collectedAt,
            telemetry,
        };
    }

    private fromArxiv(meta: DatasetMetadata, collectedAt: string): WebCoreDocument | null {
        const arxivId = meta.id;
        const absUrl = meta.metadata_url || `https://arxiv.org/abs/${arxivId}`;
        const pdfUrl = meta.download_url || `https://arxiv.org/pdf/${arxivId}`;
        const title = meta.name;
        const abstract = meta.description;
        const authors = Array.isArray((meta as any).authors) ? (meta as any).authors : undefined;
        const content = meta.webcore_content || abstract;
        if (!absUrl || !content) return null;

        return {
            source_type: "arxiv",
            source_url: absUrl,
            content,
            metadata_json: {
                arxiv_id: arxivId,
                title,
                authors,
                categories: meta.tags,
                updated_at: meta.last_updated,
                pdf_url: pdfUrl,
                abstract,
                pdf_text_present: !!meta.webcore_content,
                pdf_text_preview_length: meta.webcore_content ? meta.webcore_content.length : 0,
            },
            quality_score: scoreTo01(meta.quality_score),
            collected_at: collectedAt,
            content_type: meta.webcore_content ? "paper_fulltext" : "paper_abstract",
        };
    }

    private fromGithub(meta: DatasetMetadata, collectedAt: string): WebCoreDocument | null {
        const fullName = meta.id;
        const url = meta.metadata_url || meta.download_url || `https://github.com/${fullName}`;
        const content = meta.webcore_content || meta.description || meta.name;
        if (!url || !content) return null;

        return {
            source_type: "github",
            source_url: url,
            content,
            metadata_json: {
                full_name: fullName,
                name: meta.name,
                description: meta.description,
                stars: meta.stars,
                forks_proxy_downloads: meta.downloads,
                topics: meta.tags,
                license_id: meta.license?.id,
                license_name: meta.license?.name,
                updated_at: meta.last_updated,
                language: (meta.languages || [])[0],
                readme_present: !!meta.webcore_content,
                readme_preview_length: meta.webcore_content ? meta.webcore_content.length : 0,
            },
            quality_score: scoreTo01(meta.quality_score),
            collected_at: collectedAt,
            content_type: meta.webcore_content ? "text" : "repo",
        };
    }

    private fromSemanticScholar(meta: DatasetMetadata, collectedAt: string): WebCoreDocument | null {
        const paperId = meta.id;
        const url = meta.metadata_url || meta.download_url || (paperId ? `https://www.semanticscholar.org/paper/${paperId}` : "");
        const content = meta.description;
        if (!url || !content) return null;

        return {
            source_type: "semantic_scholar",
            source_url: url,
            content,
            metadata_json: {
                paper_id: paperId,
                title: meta.name,
                authors: meta.authors,
                abstract: meta.description,
                tags: meta.tags,
                citation_count: meta.stars,
                updated_at: meta.last_updated,
            },
            quality_score: scoreTo01(meta.quality_score),
            collected_at: collectedAt,
            content_type: "paper_abstract",
        };
    }

    private fromHackerNews(meta: DatasetMetadata, collectedAt: string): WebCoreDocument | null {
        const itemId = meta.id;
        const url = meta.metadata_url || meta.download_url || (itemId ? `https://news.ycombinator.com/item?id=${itemId}` : "");
        const content = meta.description;
        const authors = meta.authors;
        if (!url || !content) return null;

        return {
            source_type: "hackernews",
            source_url: url,
            content,
            metadata_json: {
                item_id: itemId,
                title: meta.name,
                authors,
                points: meta.stars,
                comments_proxy: meta.downloads,
                tags: meta.tags,
                updated_at: meta.last_updated,
            },
            quality_score: scoreTo01(meta.quality_score),
            collected_at: collectedAt,
            content_type: "thread",
        };
    }
}

