import { CacheService } from "../cache/service.js";
import { CircuitBreaker } from "./circuit-breaker.js";
import { DatasetMetadata } from "./types.js";
import { estimateQualityScore } from "./quality.js";

type SemanticScholarPaper = {
    paperId?: string;
    title?: string;
    abstract?: string;
    url?: string;
    externalIds?: Record<string, string>;
    venue?: string;
    year?: number;
    citationCount?: number;
    authors?: Array<{ authorId?: string; name?: string }>;
    publicationTypes?: string[];
    openAccessPdf?: { url?: string } | null;
};

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRetryAfterMs(value: string | null): number | null {
    if (!value) return null;
    const asNum = Number(value);
    if (Number.isFinite(asNum) && asNum >= 0) return asNum * 1000;
    const ts = Date.parse(value);
    if (!Number.isFinite(ts)) return null;
    return Math.max(0, ts - Date.now());
}

export class SemanticScholarSource {
    private readonly breaker = new CircuitBreaker("semantic_scholar", {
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
    ): Promise<{ results: DatasetMetadata[]; cacheHit: boolean; latencyMs: number; rateLimited?: boolean; rateLimitAttempts?: number }> {
        const start = Date.now();
        const cleanQuery = String(query || "").trim();
        if (!cleanQuery) return { results: [], cacheHit: false, latencyMs: Date.now() - start, rateLimited: false, rateLimitAttempts: 0 };

        const perPage = Math.max(1, Math.min(100, Number(limit || 20)));
        const cacheKey = `webcore:semantic_scholar:discover:${cleanQuery.toLowerCase()}:limit=${perPage}`;
        const cached = await this.cache?.getJson<DatasetMetadata[]>(cacheKey);
        if (cached) return { results: cached, cacheHit: true, latencyMs: Date.now() - start, rateLimited: false, rateLimitAttempts: 0 };

        if (!this.breaker.canAttempt()) {
            throw new Error("Semantic Scholar connector is temporarily unavailable (circuit open).");
        }

        const url = new URL("https://api.semanticscholar.org/graph/v1/paper/search");
        url.searchParams.set("query", cleanQuery);
        url.searchParams.set("limit", String(perPage));
        url.searchParams.set(
            "fields",
            [
                "paperId",
                "title",
                "abstract",
                "url",
                "venue",
                "year",
                "citationCount",
                "authors",
                "publicationTypes",
                "openAccessPdf",
            ].join(",")
        );

        const headers = {
            "Accept": "application/json",
            "User-Agent": "vesper/2.0 (phase1-semantic-scholar-connector)",
        };

        // Handle S2 429s gracefully: respect Retry-After and avoid failing whole fusion runs.
        const fetched = await this.fetchWith429Retry(url.toString(), headers).catch((e) => {
            const msg = String((e as any)?.message || e || "");
            if (msg.includes("429")) {
                this.breaker.onFailure();
                return { response: null as Response | null, rateLimited: true, attempts: 6 };
            }
            this.breaker.onFailure();
            throw e;
        });
        if (!fetched?.response) {
            // Cache short empty result to avoid immediate retry storms on repeated identical queries.
            await this.cache?.setJson(cacheKey, [], 120);
            return {
                results: [],
                cacheHit: false,
                latencyMs: Date.now() - start,
                rateLimited: !!fetched?.rateLimited,
                rateLimitAttempts: fetched?.attempts ?? 0,
            };
        }

        const data = await fetched.response.json().catch((e: any) => {
            this.breaker.onFailure();
            throw new Error(`Semantic Scholar JSON parse failed: ${e?.message || String(e)}`);
        });

        const papers = Array.isArray(data?.data) ? (data.data as SemanticScholarPaper[]) : [];
        const result = papers.map((p) => this.toDatasetMetadata(p)).filter(Boolean);

        this.breaker.onSuccess();
        await this.cache?.setJson(cacheKey, result, 86400); // 24h
        return {
            results: result,
            cacheHit: false,
            latencyMs: Date.now() - start,
            rateLimited: false,
            rateLimitAttempts: fetched.attempts,
        };
    }

    private async fetchWith429Retry(
        url: string,
        headers: Record<string, string>
    ): Promise<{ response: Response; rateLimited: false; attempts: number } | { response: null; rateLimited: true; attempts: number }> {
        const maxAttempts = 6;
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            const response = await fetch(url, { headers });
            if (response.ok) return { response, rateLimited: false, attempts: attempt };
            if (response.status !== 429) {
                const error: any = new Error(`HTTP error: ${response.status}`);
                error.status = response.status;
                throw error;
            }

            const retryAfterMs = parseRetryAfterMs(response.headers.get("retry-after"));
            const backoffMs = Math.min(30000, 1500 * Math.pow(2, attempt - 1));
            const jitterMs = Math.floor(Math.random() * 400);
            await sleep((retryAfterMs ?? backoffMs) + jitterMs);
        }

        return { response: null, rateLimited: true, attempts: maxAttempts };
    }

    private toDatasetMetadata(paper: SemanticScholarPaper): DatasetMetadata {
        const paperId = String(paper.paperId || paper.externalIds?.DOI || "").trim();
        const title = String(paper.title || "").trim();
        const abstract = String(paper.abstract || "").trim();
        const url = String(paper.url || "").trim();

        const authors = Array.isArray(paper.authors) ? paper.authors.map((a) => String(a.name || "").trim()).filter(Boolean) : [];
        const tags = [
            ...(Array.isArray(paper.publicationTypes) ? paper.publicationTypes.filter(Boolean).map(String) : []),
            ...(paper.venue ? [String(paper.venue)] : []),
        ];

        const citationCount = Number(paper.citationCount || 0);
        const qualityWarnings: string[] = [];
        if (!abstract) qualityWarnings.push("Missing abstract from Semantic Scholar response");

        const abstractLength = (abstract || title).length;
        const authorsPresent = authors.length > 0;
        const datePresent = paper.year !== undefined && paper.year !== null;
        const contentDepth = abstractLength;
        const quality01 = estimateQualityScore({
            abstractLength,
            authorsPresent,
            datePresent,
            contentDepth,
        });

        const openAccessPdfUrl = paper.openAccessPdf?.url ? String(paper.openAccessPdf.url).trim() : undefined;
        const downloadUrl = openAccessPdfUrl || url || (paperId ? `https://www.semanticscholar.org/paper/${paperId}` : "");

        return {
            id: paperId || url || title,
            source: "semantic_scholar",
            name: title || "Untitled",
            description: abstract || title,
            authors,
            downloads: 0,
            likes: citationCount,
            stars: citationCount,
            tags,
            last_updated: new Date().toISOString(),
            task: "research-paper",
            languages: [],
            domain: "research",
            splits: [],
            license: {
                id: "unknown",
                category: "unknown",
                usage_restrictions: [],
                warnings: [],
            },
            quality_score: Math.round(quality01 * 100),
            quality_warnings: qualityWarnings,
            download_url: downloadUrl,
            format: "PDF",
            total_examples: 1,
            total_size_bytes: undefined,
            total_size_mb: undefined,
            columns: [
                { name: "title", type: "string" },
                { name: "abstract", type: "string" },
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
            description_length: (abstract || title).length,
            has_readme: false,
            metadata_url: url || (paperId ? `https://www.semanticscholar.org/paper/${paperId}` : ""),
        };
    }

}

