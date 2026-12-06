import { CacheService } from "../cache/service.js";
import { rateLimitedFetch } from "./rate-limiter.js";
import { CircuitBreaker } from "./circuit-breaker.js";
import { DatasetMetadata } from "./types.js";
import { estimateQualityScore } from "./quality.js";

type HnHit = {
    objectID?: number | string;
    title?: string;
    url?: string;
    created_at?: string;
    points?: number;
    author?: string;
    num_comments?: number;
    story_text?: string;
    comment_text?: string;
};

export class HackerNewsSource {
    private readonly breaker = new CircuitBreaker("hackernews", {
        failureThreshold: 5,
        openDurationMs: 30_000,
        halfOpenSuccessesToClose: 2,
    });

    constructor(private readonly cache?: CacheService) { }

    async discover(query: string, limit: number = 20): Promise<DatasetMetadata[]> {
        const out = await this.discoverWithTelemetry(query, limit);
        return out.results;
    }

    async discoverWithTelemetry(
        query: string,
        limit: number = 20
    ): Promise<{ results: DatasetMetadata[]; cacheHit: boolean; latencyMs: number }> {
        const start = Date.now();
        const cleanQuery = String(query || "").trim();
        if (!cleanQuery) return { results: [], cacheHit: false, latencyMs: Date.now() - start };

        const perPage = Math.max(1, Math.min(100, Number(limit || 20)));
        const cacheKey = `webcore:hackernews:discover:${cleanQuery.toLowerCase()}:hitsPerPage=${perPage}`;
        const cached = await this.cache?.getJson<DatasetMetadata[]>(cacheKey);
        if (cached) return { results: cached, cacheHit: true, latencyMs: Date.now() - start };

        if (!this.breaker.canAttempt()) {
            throw new Error("Hacker News connector is temporarily unavailable (circuit open).");
        }

        const url = new URL("https://hn.algolia.com/api/v1/search");
        url.searchParams.set("query", cleanQuery);
        url.searchParams.set("hitsPerPage", String(perPage));
        url.searchParams.set("page", "0");

        const response = await rateLimitedFetch(url.toString(), {
            headers: {
                "Accept": "application/json",
                "User-Agent": "vesper/2.0 (phase1-hackernews-connector)",
            },
        }, { maxRetries: 5, initialDelay: 750, maxDelay: 15000 }).catch((e) => {
            this.breaker.onFailure();
            throw e;
        });

        const data = await response.json().catch((e: any) => {
            this.breaker.onFailure();
            throw new Error(`Hacker News JSON parse failed: ${e?.message || String(e)}`);
        });

        const hits: HnHit[] = Array.isArray(data?.hits) ? data.hits : [];
        const result = hits.slice(0, perPage).map((h) => this.toDatasetMetadata(h));

        this.breaker.onSuccess();
        await this.cache?.setJson(cacheKey, result, 7200); // 2h
        return { results: result, cacheHit: false, latencyMs: Date.now() - start };
    }

    private toDatasetMetadata(hit: HnHit): DatasetMetadata {
        const objectID = String(hit.objectID ?? "").trim();
        const title = String(hit.title || "").trim() || `HN item ${objectID}`;
        const createdAt = hit.created_at ? String(hit.created_at) : new Date().toISOString();
        const author = hit.author ? String(hit.author).trim() : "";
        const points = Number(hit.points || 0);
        const comments = Number(hit.num_comments || 0);
        const storyText = String(hit.story_text || "").trim();

        const qualityWarnings: string[] = [];
        if (!storyText) qualityWarnings.push("Missing story text in Hacker News response");

        const abstractLength = (storyText || title).length;
        const authorsPresent = !!author;
        const datePresent = !!createdAt;
        const contentDepth = abstractLength;
        const quality01 = estimateQualityScore({
            abstractLength,
            authorsPresent,
            datePresent,
            contentDepth,
        });

        const itemUrl = hit.url ? String(hit.url) : (objectID ? `https://news.ycombinator.com/item?id=${objectID}` : "");

        return {
            id: objectID || title,
            source: "hackernews",
            name: title,
            description: storyText || title,
            authors: author ? [author] : undefined,
            downloads: comments,
            likes: points,
            stars: points,
            tags: author ? ["hackernews", `author:${author}`] : ["hackernews"],
            last_updated: createdAt,
            task: "thread",
            languages: [],
            domain: "tech",
            splits: [],
            license: {
                id: "unknown",
                category: "unknown",
                usage_restrictions: [],
                warnings: [],
            },
            quality_score: Math.round(quality01 * 100),
            quality_warnings: qualityWarnings,
            download_url: itemUrl,
            format: "TEXT",
            total_examples: 1,
            total_size_bytes: undefined,
            total_size_mb: undefined,
            columns: [
                { name: "title", type: "string" },
                { name: "text", type: "string" },
            ],
            is_structured: true,
            has_target_column: false,
            is_safe_source: true,
            has_personal_data: false,
            is_paywalled: false,
            is_scraped_web_data: false,
            uses_https: true,
            has_train_split: false,
            has_test_split: false,
            has_validation_split: false,
            description_length: (storyText || title).length,
            has_readme: false,
            metadata_url: itemUrl,
        };
    }

}

