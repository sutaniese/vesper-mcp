import type { CacheService } from "../cache/service.js";
import {
    extractWithSmartScraper,
    type ExtractMode,
    type ScrapeGraphStructuredResult,
} from "./crawl4ai-extract.js";

export type { ExtractMode };

type ErrorCode =
    | "INVALID_URL"
    | "HTTP_ERROR"
    | "EXTRACTION_EMPTY"
    | "SCHEMA_VALIDATION_FAILED"
    | "LIVE_EXTRACTION_FAILED";

export interface ExtractWebInput {
    url: string;
    mode?: ExtractMode;
    strict_schema?: boolean;
    schema?: {
        required_fields?: string[];
    };
}

export interface ExtractWebOutput {
    ok: boolean;
    url: string;
    domain: string;
    mode: ExtractMode;
    extracted_at: string;
    content_type: "table" | "list" | "infobox";
    data: Record<string, any>;
    /** How content was obtained */
    extraction_method?: "crawl4ai" | "static_html";
    from_cache?: boolean;
    warning?: string;
    cache?: {
        hit: boolean;
        fallback_used: boolean;
        age_ms?: number;
        max_age_ms: number;
    };
    error?: {
        code: ErrorCode;
        message: string;
        details?: Record<string, any>;
    };
}

function stripTags(input: string): string {
    return input.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

function decodeHtml(input: string): string {
    return String(input || "")
        .replace(/&nbsp;/g, " ")
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, "\"")
        .replace(/&#39;/g, "'");
}

function extractTables(html: string): Array<Array<string>> {
    const tables: Array<Array<string>> = [];
    const tableMatches = html.match(/<table[\s\S]*?<\/table>/gi) || [];
    for (const table of tableMatches) {
        const rows: string[] = [];
        const rowMatches = table.match(/<tr[\s\S]*?<\/tr>/gi) || [];
        for (const row of rowMatches) {
            const cells = row.match(/<(td|th)[\s\S]*?<\/(td|th)>/gi) || [];
            const line = cells.map((c) => decodeHtml(stripTags(c))).filter(Boolean).join(" | ");
            if (line) rows.push(line);
        }
        if (rows.length > 0) tables.push(rows);
    }
    return tables;
}

function extractLists(html: string): string[] {
    const out: string[] = [];
    const listBlocks = html.match(/<(ul|ol)[\s\S]*?<\/(ul|ol)>/gi) || [];
    for (const block of listBlocks) {
        const items = block.match(/<li[\s\S]*?<\/li>/gi) || [];
        for (const item of items) {
            const text = decodeHtml(stripTags(item));
            if (text) out.push(text);
        }
    }
    return out;
}

function extractInfobox(html: string): Record<string, string> {
    const box =
        html.match(/<table[^>]*class\s*=\s*["'][^"']*infobox[^"']*["'][\s\S]*?<\/table>/i)?.[0] ||
        html.match(/<table[^>]*class=[^>\s]*infobox[^>\s]*[\s\S]*?<\/table>/i)?.[0];
    if (!box) return {};
    const rows = box.match(/<tr[\s\S]*?<\/tr>/gi) || [];
    const info: Record<string, string> = {};
    for (const row of rows) {
        const th = row.match(/<th[\s\S]*?<\/th>/i)?.[0];
        const td = row.match(/<td[\s\S]*?<\/td>/i)?.[0];
        const k = th ? decodeHtml(stripTags(th)) : "";
        const v = td ? decodeHtml(stripTags(td)) : "";
        if (k && v) info[k] = v;
    }
    return info;
}

function validateSchema(data: Record<string, any>, schema?: ExtractWebInput["schema"]): { ok: boolean; missing: string[] } {
    const required = schema?.required_fields || [];
    const missing = required.filter((f) => data[f] === undefined || data[f] === null || data[f] === "");
    return { ok: missing.length === 0, missing };
}

function toIsoDateLoose(v: string): string | null {
    const s = String(v || "").trim();
    if (!s) return null;
    const d = new Date(s);
    if (Number.isNaN(d.getTime())) return null;
    return d.toISOString().slice(0, 10);
}

function parseUsdLoose(v: string): number | null {
    const s = String(v || "").trim().replace(/,/g, "");
    if (!s) return null;
    const m = s.match(/\$?\s*([\d.]+)\s*([KMB])?/i);
    if (!m) return null;
    const n = Number(m[1]);
    if (!Number.isFinite(n)) return null;
    const suffix = (m[2] || "").toUpperCase();
    const mul = suffix === "K" ? 1_000 : suffix === "M" ? 1_000_000 : suffix === "B" ? 1_000_000_000 : 1;
    return Math.round(n * mul);
}

function applyDomainTransforms(domain: string, data: Record<string, any>): Record<string, any> {
    const out = { ...data };

    if (domain.endsWith("sec.gov")) {
        if (out.infobox && typeof out.infobox === "object") {
            const normalized: Record<string, any> = { ...out.infobox };
            for (const [k, v] of Object.entries(normalized)) {
                const date = toIsoDateLoose(String(v));
                if (date && /(date|filed|accepted|period|fiscal)/i.test(k)) {
                    normalized[`${k}_iso`] = date;
                }
            }
            out.infobox = normalized;
        }
        if (Array.isArray(out.items)) {
            out.items = out.items.map((line: string) => {
                const date = toIsoDateLoose(line);
                return date ? `${line} [date_iso=${date}]` : line;
            });
        }
    }

    if (domain.endsWith("crunchbase.com")) {
        if (out.infobox && typeof out.infobox === "object") {
            const normalized: Record<string, any> = { ...out.infobox };
            for (const [k, v] of Object.entries(normalized)) {
                const usd = parseUsdLoose(String(v));
                if (usd !== null && /(fund|raised|valuation|revenue|price|amount|usd|\$)/i.test(k)) {
                    normalized[`${k}_usd`] = usd;
                }
            }
            out.infobox = normalized;
        }
        if (Array.isArray(out.items)) {
            out.items = out.items.map((line: string) => {
                const usd = parseUsdLoose(line);
                return usd !== null ? `${line} [usd=${usd}]` : line;
            });
        }
    }

    return out;
}

function toError(code: ErrorCode, message: string, details?: Record<string, any>) {
    return { code, message, details };
}

/** Map structured web result (Crawl4AI-derived fields) to legacy vesper extract shape */
function mapScrapeGraphStructured(
    sr: ScrapeGraphStructuredResult,
    mode: ExtractMode,
): { content_type: ExtractWebOutput["content_type"]; data: Record<string, any> } {
    if (mode === "list" && sr.listing_rows && sr.listing_rows.length > 0) {
        return { content_type: "list", data: { items: sr.listing_rows } };
    }
    if (mode === "infobox" && sr.key_value && Object.keys(sr.key_value).length > 0) {
        return { content_type: "infobox", data: { infobox: sr.key_value } };
    }
    if (mode === "table" && sr.tables && sr.tables.length > 0) {
        const t0 = sr.tables[0];
        if (Array.isArray(t0) && t0.length > 0) {
            const rowsAsStrings = t0.map((row) =>
                Array.isArray(row) ? row.map((c) => String(c)).join(" | ") : String(row),
            );
            return { content_type: "table", data: { tables: [rowsAsStrings] } };
        }
    }

    if (sr.tables && sr.tables.length > 0 && mode !== "list" && mode !== "infobox") {
        const t0 = sr.tables[0];
        if (Array.isArray(t0) && t0.length > 0) {
            const rowsAsStrings = t0.map((row) =>
                Array.isArray(row) ? row.map((c) => String(c)).join(" | ") : String(row),
            );
            return { content_type: "table", data: { tables: [rowsAsStrings] } };
        }
    }
    if (mode !== "table" && sr.listing_rows && sr.listing_rows.length > 0) {
        return { content_type: "list", data: { items: sr.listing_rows } };
    }
    if (sr.key_value && Object.keys(sr.key_value).length > 0) {
        return { content_type: "infobox", data: { infobox: sr.key_value } };
    }
    if (sr.article_body && sr.article_body.trim().length > 0) {
        const parts = sr.article_body
            .split(/\n\n+/)
            .map((s) => s.trim())
            .filter(Boolean);
        return {
            content_type: "list",
            data: { items: parts.length > 0 ? parts : [sr.article_body] },
        };
    }
    if (sr.listing_rows && sr.listing_rows.length > 0) {
        return { content_type: "list", data: { items: sr.listing_rows } };
    }
    throw new Error("ScrapeGraph result could not be mapped to table/list/infobox");
}

export class WebExtractorEngine {
    constructor(private readonly cache?: CacheService) {}

    async extract(input: ExtractWebInput): Promise<ExtractWebOutput> {
        let parsed: URL;
        try {
            parsed = new URL(String(input.url || "").trim());
        } catch {
            return {
                ok: false,
                url: String(input.url || ""),
                domain: "",
                mode: input.mode || "auto",
                extracted_at: new Date().toISOString(),
                content_type: "list",
                data: {},
                extraction_method: undefined,
                error: toError("INVALID_URL", "Invalid URL"),
                cache: { hit: false, fallback_used: false, max_age_ms: 21600_000 },
            };
        }
        const domain = parsed.hostname.toLowerCase();
        const mode: ExtractMode = input.mode || "auto";
        const strict = input.strict_schema !== false;
        const cacheKey = `webextract:${domain}:${parsed.pathname}?${parsed.search}:mode=${mode}:c4ai=v1`;
        const cached = await this.cache?.getJson<ExtractWebOutput>(cacheKey);
        const maxAgeMs = 21600_000;
        const cacheAgeMs = cached?.extracted_at ? Math.max(0, Date.now() - new Date(cached.extracted_at).getTime()) : undefined;

        if (cached?.ok && cacheAgeMs !== undefined && cacheAgeMs < maxAgeMs) {
            return {
                ...cached,
                from_cache: true,
                cache: {
                    hit: true,
                    fallback_used: false,
                    age_ms: cacheAgeMs,
                    max_age_ms: maxAgeMs,
                },
            };
        }

        const tryCrawl4ai = async (): Promise<ExtractWebOutput | null> => {
            const sg = await extractWithSmartScraper(parsed.toString(), mode);
            if (!sg) return null;
            try {
                const mapped = mapScrapeGraphStructured(sg.result, mode);
                const data = applyDomainTransforms(domain, mapped.data);
                const mergedSchemaRequired = [...(input.schema?.required_fields || [])];
                const schemaCheck = validateSchema(data, { required_fields: mergedSchemaRequired });
                if (strict && mergedSchemaRequired.length && !schemaCheck.ok) {
                    throw toError("SCHEMA_VALIDATION_FAILED", "Schema validation failed", {
                        missing: schemaCheck.missing,
                    });
                }
                return {
                    ok: true,
                    url: parsed.toString(),
                    domain,
                    mode,
                    extracted_at: new Date().toISOString(),
                    content_type: mapped.content_type,
                    data,
                    extraction_method: "crawl4ai",
                    cache: { hit: false, fallback_used: false, max_age_ms: maxAgeMs },
                };
            } catch (e: any) {
                console.error(`[extract-web] crawl4ai map/validate: ${e?.message || e}`);
                return null;
            }
        };

        const tryStaticHtml = async (): Promise<ExtractWebOutput> => {
            console.error(`[extract-web] extraction_method=static_html url=${parsed.toString()}`);
            const res = await fetch(parsed.toString(), {
                headers: {
                    "User-Agent": "vesper/2.0 (extract-web; static fallback)",
                },
            });
            if (!res.ok) {
                throw toError("HTTP_ERROR", `HTTP ${res.status}`, { status: res.status });
            }
            const html = await res.text();

            let content_type: ExtractWebOutput["content_type"] = "list";
            let data: Record<string, any> = {};

            const tables = extractTables(html);
            const lists = extractLists(html);
            const infobox = extractInfobox(html);

            if (mode === "table" || (mode === "auto" && tables.length > 0)) {
                content_type = "table";
                data = { tables };
            } else if (mode === "infobox" || (mode === "auto" && Object.keys(infobox).length > 0)) {
                content_type = "infobox";
                data = { infobox };
            } else {
                content_type = "list";
                data = { items: lists };
            }

            if (
                (content_type === "table" && (!data.tables || data.tables.length === 0)) ||
                (content_type === "list" && (!data.items || data.items.length === 0)) ||
                (content_type === "infobox" && (!data.infobox || Object.keys(data.infobox).length === 0))
            ) {
                throw toError(
                    "EXTRACTION_EMPTY",
                    "No structured content extracted from static HTML. Run Crawl4AI Docker (see docs/web-extraction.md) or check the URL.",
                );
            }

            data = applyDomainTransforms(domain, data);
            const mergedSchemaRequired = [...(input.schema?.required_fields || [])];
            const schemaCheck = validateSchema(data, { required_fields: mergedSchemaRequired });
            if (strict && mergedSchemaRequired.length && !schemaCheck.ok) {
                throw toError("SCHEMA_VALIDATION_FAILED", "Schema validation failed", {
                    missing: schemaCheck.missing,
                });
            }

            return {
                ok: true,
                url: parsed.toString(),
                domain,
                mode,
                extracted_at: new Date().toISOString(),
                content_type,
                data,
                extraction_method: "static_html",
                cache: { hit: false, fallback_used: false, max_age_ms: maxAgeMs },
            };
        };

        try {
            const sgOut = await tryCrawl4ai();
            if (sgOut) {
                await this.cache?.setJson(cacheKey, sgOut, 21600);
                return sgOut;
            }
            console.error(`[extract-web] Crawl4AI unavailable or empty; falling back to static_html`);

            const staticOut = await tryStaticHtml();
            await this.cache?.setJson(cacheKey, staticOut, 21600);
            return staticOut;
        } catch (e: any) {
            if (cached?.ok) {
                return {
                    ...cached,
                    ok: true,
                    from_cache: true,
                    warning: `Live extraction failed, served cached content. Reason: ${e?.message || String(e)}`,
                    cache: {
                        hit: true,
                        fallback_used: true,
                        age_ms: cacheAgeMs,
                        max_age_ms: maxAgeMs,
                    },
                    error: toError("LIVE_EXTRACTION_FAILED", e?.message || String(e)),
                };
            }
            return {
                ok: false,
                url: parsed.toString(),
                domain,
                mode,
                extracted_at: new Date().toISOString(),
                content_type: "list",
                data: {},
                extraction_method: undefined,
                cache: {
                    hit: false,
                    fallback_used: false,
                    max_age_ms: maxAgeMs,
                },
                error: e?.code ? e : toError("LIVE_EXTRACTION_FAILED", e?.message || String(e)),
            };
        }
    }
}
