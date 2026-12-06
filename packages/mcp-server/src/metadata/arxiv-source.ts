import { optionalImport } from "../utils/node-extras.js";
import { DatasetMetadata } from "./types.js";
import { CacheService } from "../cache/service.js";
import { rateLimitedFetch } from "./rate-limiter.js";
import { CircuitBreaker } from "./circuit-breaker.js";
import { estimateQualityScore } from "./quality.js";

type ArxivEntry = {
    id: string;
    title: string;
    summary: string;
    updated: string;
    published: string;
    authors: string[];
    categories: string[];
    pdfUrl: string;
};

export class ArxivSource {
    private readonly baseUrl = "http://export.arxiv.org/api/query";
    private readonly breaker = new CircuitBreaker("arxiv", {
        failureThreshold: 5,
        openDurationMs: 30_000,
        halfOpenSuccessesToClose: 2,
    });

    constructor(private readonly cache?: CacheService) { }

    async discover(query: string, limit: number = 20): Promise<DatasetMetadata[]> {
        const out = await this.discoverWithTelemetry(query, limit, { full_text: false });
        return out.results;
    }

    async discoverWithTelemetry(
        query: string,
        limit: number = 20,
        input: { full_text?: boolean } = {}
    ): Promise<{
        results: DatasetMetadata[];
        cacheHit: boolean;
        latencyMs: number;
        pdf_extract_ms_total?: number;
    }> {
        const start = Date.now();
        const cleanQuery = String(query || "").trim();
        if (!cleanQuery) {
            return { results: [], cacheHit: false, latencyMs: Date.now() - start };
        }

        const fullText = input.full_text === true;

        const maxResults = Math.max(1, Math.min(100, Number(limit || 20)));
        const cacheKey = `webcore:arxiv:discover:${cleanQuery.toLowerCase()}:limit=${maxResults}:full_text=${fullText ? 1 : 0}`;
        const cached = await this.cache?.getJson<DatasetMetadata[]>(cacheKey);
        if (cached) {
            return { results: cached, cacheHit: true, latencyMs: Date.now() - start };
        }

        if (!this.breaker.canAttempt()) {
            throw new Error("ArXiv connector is temporarily unavailable (circuit open).");
        }

        const url = `${this.baseUrl}?search_query=all:${encodeURIComponent(cleanQuery)}&start=0&max_results=${maxResults}&sortBy=relevance&sortOrder=descending`;
        const response = await rateLimitedFetch(
            url,
            {
                headers: {
                    "User-Agent": "vesper/2.0 (phase1-arxiv-connector)"
                }
            },
            { maxRetries: 5, initialDelay: 1000, maxDelay: 15000 }
        ).catch((e) => {
            this.breaker.onFailure();
            throw e;
        });

        const xml = await response.text();
        const entries = this.parseEntries(xml);
        let pdfExtractMsTotal = 0;
        const result: DatasetMetadata[] = [];

        for (const entry of entries) {
            if (fullText) {
                const pdfStart = Date.now();
                const pdfText = await this.extractPdfText(entry.id).catch(() => "");
                pdfExtractMsTotal += Date.now() - pdfStart;
                const truncated = pdfText ? this.truncateTo50k(pdfText) : undefined;

                result.push(this.toDatasetMetadata(entry, {
                    webcore_content: truncated,
                    contentDepth: truncated ? truncated.length : entry.summary.length,
                }));
            } else {
                result.push(this.toDatasetMetadata(entry, { contentDepth: entry.summary.length }));
            }
        }

        this.breaker.onSuccess();
        await this.cache?.setJson(cacheKey, result, 86400); // 24h
        return { results: result, cacheHit: false, latencyMs: Date.now() - start, pdf_extract_ms_total: pdfExtractMsTotal };
    }

    private parseEntries(xml: string): ArxivEntry[] {
        const entries: ArxivEntry[] = [];
        const entryMatches = xml.match(/<entry>([\s\S]*?)<\/entry>/g) || [];

        for (const block of entryMatches) {
            const idUrl = this.extractTag(block, "id");
            const title = this.decodeXml(this.extractTag(block, "title"));
            const summary = this.decodeXml(this.extractTag(block, "summary"));
            const updated = this.extractTag(block, "updated");
            const published = this.extractTag(block, "published");
            const pdfUrl = this.extractPdfUrl(block) || (idUrl ? idUrl.replace("/abs/", "/pdf/") : "");
            const authors = this.extractAllTags(block, "name").map((v) => this.decodeXml(v));
            const categories = this.extractAllCategoryTerms(block);

            if (!idUrl || !title) continue;
            const shortId = this.extractArxivId(idUrl);
            entries.push({
                id: shortId,
                title: title.replace(/\s+/g, " ").trim(),
                summary: summary.replace(/\s+/g, " ").trim(),
                updated,
                published,
                authors,
                categories,
                pdfUrl,
            });
        }

        return entries;
    }

    private toDatasetMetadata(
        entry: ArxivEntry,
        input: { webcore_content?: string; contentDepth: number }
    ): DatasetMetadata {
        const description = entry.summary || entry.title;
        const publishedAt = entry.published || entry.updated || new Date().toISOString();
        const qualityWarnings: string[] = [];
        if (description.length < 120) {
            qualityWarnings.push("Short abstract may reduce extraction confidence");
        }

        const abstractLength = description.length;
        const authorsPresent = Array.isArray(entry.authors) && entry.authors.length > 0;
        const datePresent = !!(entry.published || entry.updated);
        const contentDepth = Math.max(abstractLength, input.contentDepth || abstractLength);
        const quality01 = estimateQualityScore({
            abstractLength,
            authorsPresent,
            datePresent,
            contentDepth,
        });

        return {
            id: entry.id,
            source: "arxiv",
            name: entry.title,
            description,
            authors: entry.authors,
            downloads: 0,
            likes: 0,
            stars: 0,
            tags: entry.categories,
            last_updated: entry.updated || publishedAt,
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
            download_url: entry.pdfUrl,
            format: "PDF",
            total_examples: 1,
            total_size_bytes: undefined,
            total_size_mb: undefined,
            columns: [
                { name: "title", type: "string" },
                { name: "abstract", type: "string" },
                { name: "authors", type: "string[]" },
                { name: "categories", type: "string[]" },
                { name: "published_at", type: "datetime" },
                { name: "source_url", type: "string" },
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
            description_length: description.length,
            has_readme: false,
            metadata_url: `https://arxiv.org/abs/${entry.id}`,
            ...(input.webcore_content ? { webcore_content: input.webcore_content, webcore_content_kind: "pdf_text" as const } : {}),
        };
    }

    private truncateTo50k(text: string): string {
        return String(text || "").slice(0, 50_000);
    }

    private async extractPdfText(arxivId: string): Promise<string> {
        // Lazy-load heavy dependency only when enabled.
        const pdfParseMod = await optionalImport<typeof import("pdf-parse")>("pdf-parse");
        const pdfParse = (pdfParseMod as any).default || (pdfParseMod as any);

        const pdfUrl = `https://arxiv.org/pdf/${arxivId}.pdf`;
        const start = Date.now();

        const response = await rateLimitedFetch(pdfUrl, {
            headers: {
                "User-Agent": "vesper/2.0 (phase1-arxiv-pdf-extract)"
            }
        }, { maxRetries: 3, initialDelay: 1000, maxDelay: 8000 });

        const arrayBuf = await response.arrayBuffer();
        const buffer = Buffer.from(arrayBuf);
        const parsed = await pdfParse(buffer);
        const text = String(parsed?.text || "");

        // Soft truncate; later caller truncates too.
        if (text.length > 200_000) {
            // Avoid pathological PDFs.
            return text.slice(0, 200_000);
        }

        void start;
        return text;
    }

    private extractTag(xml: string, tagName: string): string {
        const m = xml.match(new RegExp(`<${tagName}>([\\s\\S]*?)<\\/${tagName}>`, "i"));
        return (m?.[1] || "").trim();
    }

    private extractAllTags(xml: string, tagName: string): string[] {
        const out: string[] = [];
        const rgx = new RegExp(`<${tagName}>([\\s\\S]*?)<\\/${tagName}>`, "gi");
        let m: RegExpExecArray | null = null;
        while ((m = rgx.exec(xml)) !== null) {
            out.push((m[1] || "").trim());
        }
        return out;
    }

    private extractAllCategoryTerms(xml: string): string[] {
        const out: string[] = [];
        const rgx = /<category[^>]*term="([^"]+)"[^>]*\/?>/gi;
        let m: RegExpExecArray | null = null;
        while ((m = rgx.exec(xml)) !== null) {
            out.push((m[1] || "").trim());
        }
        return Array.from(new Set(out));
    }

    private extractPdfUrl(xml: string): string {
        const m = xml.match(/<link[^>]*title="pdf"[^>]*href="([^"]+)"[^>]*\/?>/i);
        return (m?.[1] || "").trim();
    }

    private extractArxivId(idUrl: string): string {
        const cleaned = idUrl.trim();
        const match = cleaned.match(/\/abs\/([^/?#]+)/i);
        return match?.[1] || cleaned;
    }

    private decodeXml(input: string): string {
        return input
            .replace(/&lt;/g, "<")
            .replace(/&gt;/g, ">")
            .replace(/&amp;/g, "&")
            .replace(/&quot;/g, "\"")
            .replace(/&#39;/g, "'");
    }
}
