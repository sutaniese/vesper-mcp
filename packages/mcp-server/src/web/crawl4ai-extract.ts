/**
 * Crawl4AI Docker REST API — POST `{base}/crawl` (default base `http://localhost:11235`).
 * @see https://docs.crawl4ai.com/core/self-hosting/
 */
export type ExtractMode = "table" | "list" | "infobox" | "auto";

/** Same shape as legacy ScrapeGraph mapping for `extract-web.ts` / JIT. */
export type ScrapeGraphStructuredResult = {
    page_kind?: string;
    tables?: string[][][];
    listing_rows?: string[];
    article_body?: string;
    key_value?: Record<string, string>;
};

export type WebExtractBackendMethod = "crawl4ai";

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

function extractTablesFromHtml(html: string): string[][][] {
    const tables: string[][][] = [];
    const tableMatches = html.match(/<table[\s\S]*?<\/table>/gi) || [];
    for (const table of tableMatches) {
        const rows: string[][] = [];
        const rowMatches = table.match(/<tr[\s\S]*?<\/tr>/gi) || [];
        for (const row of rowMatches) {
            const cells = row.match(/<(td|th)[\s\S]*?<\/(td|th)>/gi) || [];
            const line = cells.map((c) => decodeHtml(stripTags(c))).filter((c) => c.length > 0);
            if (line.length) rows.push(line);
        }
        if (rows.length > 0) tables.push(rows);
    }
    return tables;
}

function extractInfoboxFromHtml(html: string): Record<string, string> {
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

function extractMarkdownListItems(md: string): string[] {
    const out: string[] = [];
    for (const line of md.split(/\r?\n/)) {
        const bullet = line.match(/^\s{0,3}[-*+]\s+(.+)/);
        const numbered = line.match(/^\s{0,3}\d+[.)]\s+(.+)/);
        const m = bullet || numbered;
        if (m) out.push(m[1].trim());
    }
    return out;
}

function inferPageKind(
    mode: ExtractMode,
    tables: string[][][],
    listingRows: string[],
    articleBody: string,
    keyValue: Record<string, string>,
): string {
    if (mode === "table" || tables.some((t) => t.length > 0)) return "table_page";
    if (mode === "list" || listingRows.length > 1) return "listing";
    if (mode === "infobox" || Object.keys(keyValue).length > 0) return "article";
    if (articleBody.length > 400) return "article";
    return "mixed";
}

export function getCrawl4AiBaseUrl(): string {
    return String(process.env.VESPER_CRAWL4AI_URL || "http://localhost:11235").replace(/\/$/, "");
}

function crawl4AiTimeoutMs(): number {
    const n = Number(process.env.VESPER_CRAWL4AI_TIMEOUT_MS || "120000");
    return Number.isFinite(n) && n > 0 ? n : 120000;
}

function hasStructuredPayload(s: ScrapeGraphStructuredResult): boolean {
    return Boolean(
        (s.tables && s.tables.some((t) => t.length > 0)) ||
            (s.listing_rows && s.listing_rows.length > 0) ||
            (s.article_body && s.article_body.trim().length > 0) ||
            (s.key_value && Object.keys(s.key_value).length > 0),
    );
}

type Crawl4aiResultItem = {
    url?: string;
    success?: boolean;
    markdown?: string;
    html?: string;
    cleaned_html?: string;
    fit_html?: string;
    error_message?: string;
};

type Crawl4aiCrawlResponse = {
    results?: Crawl4aiResultItem[];
};

/**
 * Map Crawl4AI `/crawl` result item into the Vesper structured shape.
 */
export function crawl4aiItemToStructured(
    item: Crawl4aiResultItem,
    mode: ExtractMode,
): ScrapeGraphStructuredResult {
    const html = String(item.html || item.cleaned_html || item.fit_html || "");
    const markdown = String(item.markdown || "").trim();
    const tables = extractTablesFromHtml(html);
    let listing_rows = extractMarkdownListItems(markdown);
    if (listing_rows.length === 0 && html) {
        const lis = html.match(/<li[\s\S]*?<\/li>/gi) || [];
        listing_rows = lis.map((li) => decodeHtml(stripTags(li))).filter(Boolean).slice(0, 5000);
    }
    const key_value = extractInfoboxFromHtml(html);
    let article_body =
        markdown ||
        decodeHtml(stripTags(html))
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 500_000);

    if (mode === "table" && tables.length === 0 && article_body) {
        /** No <table>; keep article as body so downstream can still list-wrap */
    }
    if (mode === "list" && listing_rows.length === 0 && article_body) {
        const paras = article_body.split(/\n\n+/).map((p) => p.trim()).filter(Boolean);
        if (paras.length > 1) listing_rows = paras;
    }

    const page_kind = inferPageKind(mode, tables, listing_rows, article_body, key_value);

    return {
        page_kind,
        tables: tables.length > 0 ? tables : undefined,
        listing_rows: listing_rows.length > 0 ? listing_rows : undefined,
        article_body: article_body.length > 0 ? article_body : undefined,
        key_value: Object.keys(key_value).length > 0 ? key_value : undefined,
    };
}

/**
 * POST to Crawl4AI Docker `/crawl` and map the first successful result.
 */
export async function extractWithCrawl4Ai(
    websiteUrl: string,
    mode: ExtractMode,
): Promise<{ result: ScrapeGraphStructuredResult; method: "crawl4ai" } | null> {
    const base = getCrawl4AiBaseUrl();
    const crawlUrl = `${base}/crawl`;
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    const token = String(process.env.CRAWL4AI_API_TOKEN || "").trim();
    if (token) {
        headers.Authorization = `Bearer ${token}`;
    }

    const payload: Record<string, unknown> = {
        urls: [websiteUrl],
        browser_config: {
            type: "BrowserConfig",
            params: { headless: true },
        },
        crawler_config: {
            type: "CrawlerRunConfig",
            params: { cache_mode: "bypass" },
        },
    };

    let res: Response;
    try {
        res = await fetch(crawlUrl, {
            method: "POST",
            headers,
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(crawl4AiTimeoutMs()),
        });
    } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : String(e);
        console.error(`[extract-web] crawl4ai: request failed ${msg}`);
        return null;
    }

    const text = await res.text();
    let data: Crawl4aiCrawlResponse;
    try {
        data = JSON.parse(text) as Crawl4aiCrawlResponse;
    } catch {
        console.error(`[extract-web] crawl4ai: non-JSON HTTP ${res.status} ${text.slice(0, 300)}`);
        return null;
    }

    if (!res.ok) {
        console.error(`[extract-web] crawl4ai: HTTP ${res.status} ${text.slice(0, 400)}`);
        return null;
    }

    const results = Array.isArray(data.results) ? data.results : [];
    const first = results[0];
    if (!first) {
        console.error(`[extract-web] crawl4ai: empty results[]`);
        return null;
    }
    const hasContent =
        Boolean(String(first.markdown || "").trim()) ||
        Boolean(String(first.html || first.cleaned_html || first.fit_html || "").trim());
    if (first.success === false || (!hasContent && first.error_message)) {
        console.error(`[extract-web] crawl4ai: ${first.error_message || "success=false or empty"}`);
        return null;
    }

    const structured = crawl4aiItemToStructured(first, mode);
    if (!hasStructuredPayload(structured)) {
        console.error(`[extract-web] crawl4ai: could not derive structured fields from crawl result`);
        return null;
    }

    console.error(
        `[extract-web] extraction_method=crawl4ai url=${websiteUrl} page_kind=${structured.page_kind || "?"}`,
    );
    return { result: structured, method: "crawl4ai" };
}

/** @deprecated Use `extractWithCrawl4Ai`; kept for call-site compatibility. */
export const extractWithSmartScraper = extractWithCrawl4Ai;
