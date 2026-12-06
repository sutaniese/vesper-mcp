import fs from "fs";
import path from "path";
import crypto from "crypto";
import type { WebCoreEngine } from "../web/web-core.js";
import type { WebExtractorEngine } from "../web/extract-web.js";
import type { WebCoreDocument } from "../web/types.js";
import type { MetadataStore } from "../metadata/store.js";
import type { VectorStore } from "./vector-store.js";
import type { Embedder } from "./embedder.js";
import type { DatasetMetadata } from "../metadata/types.js";
import type { DatasetSearchIntent } from "./query-intent.js";
import type { QualityAnalyzer } from "../quality/analyzer.js";

function csvCell(s: string): string {
    return `"${String(s).replace(/"/g, '""')}"`;
}

function mapWebSource(st: WebCoreDocument["source_type"]): DatasetMetadata["source"] {
    switch (st) {
        case "arxiv":
            return "arxiv";
        case "github":
            return "github";
        case "semantic_scholar":
            return "semantic_scholar";
        case "hackernews":
            return "hackernews";
        default:
            return "github";
    }
}

function stableId(query: string, url: string): string {
    const h = crypto.createHash("sha256").update(query + "\n" + url).digest("hex").slice(0, 16);
    return `webjit_${h}`;
}

/**
 * Just-in-time web pipeline: web_find → URL extract (ScrapeGraphAI when configured, else static HTML) or content→CSV fallback → quality → index.
 * Produces DatasetMetadata entries comparable to catalog JIT for unified search output.
 */
function tableRowsToCsv(rows: string[]): string {
    return rows
        .map((line) => {
            const cells = line.includes("|") ? line.split("|").map((c) => c.trim()) : [line];
            return cells.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",");
        })
        .join("\n");
}

export class WebJITOrchestrator {
    constructor(
        private readonly deps: {
            webCoreEngine: WebCoreEngine;
            webExtractorEngine: WebExtractorEngine;
            metadataStore: MetadataStore;
            vectorStore: VectorStore;
            embedder: Embedder;
            qualityAnalyzer: QualityAnalyzer;
            dataRoot: string;
            /** Register prepared file for export_dataset / downstream tools */
            registerPrepared?: (datasetId: string, localPath: string) => void;
        },
    ) {}

    /**
     * Run web JIT after catalog sources (HF/Kaggle path via index) were insufficient.
     */
    async runWebJitPipeline(query: string, intent: DatasetSearchIntent | undefined): Promise<DatasetMetadata[]> {
        const { webCoreEngine, webExtractorEngine, dataRoot } = this.deps;
        const out: DatasetMetadata[] = [];

        console.error(`[vesper_search] path=web_jit: catalog/index had no HuggingFace/Kaggle hits (or empty); running web_find → extract/materialize → quality → index`);

        let findResult: Awaited<ReturnType<WebCoreEngine["find"]>>;
        try {
            findResult = await webCoreEngine.find({
                query,
                limit: 12,
                sources: ["arxiv", "github", "semantic_scholar", "hackernews"],
            });
        } catch (e: any) {
            console.error(`[WebJIT] web_find failed: ${e?.message || e}`);
            return [];
        }

        const docs = Array.isArray(findResult.results) ? findResult.results : [];
        if (docs.length === 0) {
            console.error(`[WebJIT] web_find returned no documents`);
            return [];
        }

        const jitRoot = path.join(dataRoot, "jit_web");
        fs.mkdirSync(jitRoot, { recursive: true });

        const tried = Math.min(5, docs.length);
        for (let i = 0; i < tried; i++) {
            const doc = docs[i];
            const materialized = await this.materializeDocument(query, doc, jitRoot, webExtractorEngine);
            if (!materialized) continue;

            let qualityScore = 68;
            const warnings: string[] = ["Collected just-in-time from the web — verify license and fitness before use."];
            try {
                const report = await this.deps.qualityAnalyzer.analyze(materialized.primaryPath, materialized.datasetId);
                qualityScore = Math.round(report.overall_score ?? 68);
            } catch (e: any) {
                warnings.push(`Quality pass fallback (${e?.message || "analyzer error"})`);
            }

            const meta = this.buildMetadata(query, doc, materialized, qualityScore, warnings, intent);
            out.push(meta);
        }

        if (out.length === 0) {
            console.error(`[WebJIT] Could not materialize any structured files from web candidates`);
            return [];
        }

        await this.saveAndIndex(out);
        for (const ds of out) {
            if (ds.install_path) {
                this.deps.registerPrepared?.(ds.id, ds.install_path);
            }
        }
        console.error(`[WebJIT] Indexed ${out.length} web-JIT dataset(s) for search`);
        return out;
    }

    private async materializeDocument(
        query: string,
        doc: WebCoreDocument,
        jitRoot: string,
        extractor: WebExtractorEngine,
    ): Promise<{ primaryPath: string; datasetId: string; kind: "extract" | "content" } | null> {
        const url = String(doc.source_url || "").trim();
        const datasetId = stableId(query, url);
        const dir = path.join(jitRoot, datasetId);
        fs.mkdirSync(dir, { recursive: true });

        let parsed: URL | null = null;
        try {
            parsed = new URL(url);
        } catch {
            parsed = null;
        }

        if (parsed) {
            const ex = await extractor.extract({ url, mode: "auto" });
            const method = ex.extraction_method ?? (ex.ok ? "unknown" : "none");
            if (ex.ok) {
                if (ex.content_type === "table" && Array.isArray(ex.data?.tables) && ex.data.tables.length > 0) {
                    const csvPath = path.join(dir, "extracted.csv");
                    const table = ex.data.tables[0] as string[];
                    const lines = table.map((row) => csvCell(String(row))).join("\n");
                    fs.writeFileSync(csvPath, lines, "utf8");
                    console.error(
                        `[WebJIT] materialized table csv extraction_method=${method} url=${url.slice(0, 120)}`,
                    );
                    return { primaryPath: csvPath, datasetId, kind: "extract" };
                }
                if (ex.content_type === "list" && Array.isArray(ex.data?.items) && ex.data.items.length > 0) {
                    const csvPath = path.join(dir, "extracted_list.csv");
                    const items = ex.data.items as string[];
                    const header = "line\n";
                    const body = items.map((l) => csvCell(String(l))).join("\n");
                    fs.writeFileSync(csvPath, header + body, "utf8");
                    console.error(
                        `[WebJIT] materialized list csv extraction_method=${method} url=${url.slice(0, 120)}`,
                    );
                    return { primaryPath: csvPath, datasetId, kind: "extract" };
                }
                if (
                    ex.content_type === "infobox" &&
                    ex.data?.infobox &&
                    typeof ex.data.infobox === "object" &&
                    Object.keys(ex.data.infobox).length > 0
                ) {
                    const csvPath = path.join(dir, "extracted_infobox.csv");
                    const infobox = ex.data.infobox as Record<string, string>;
                    const header = "key,value\n";
                    const body = Object.entries(infobox)
                        .map(([k, v]) => `${csvCell(k)},${csvCell(String(v))}`)
                        .join("\n");
                    fs.writeFileSync(csvPath, header + body, "utf8");
                    console.error(
                        `[WebJIT] materialized infobox csv extraction_method=${method} url=${url.slice(0, 120)}`,
                    );
                    return { primaryPath: csvPath, datasetId, kind: "extract" };
                }
            } else {
                console.error(
                    `[WebJIT] extract failed (${ex.error?.code || "?"}) — content fallback. url=${url.slice(0, 120)}`,
                );
            }
        }

        const content = String(doc.content || "").trim();
        if (content.length < 40) {
            return null;
        }

        const csvPath = path.join(dir, "content_lines.csv");
        const lines = content
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean)
            .slice(0, 50_000);
        const header = "line\n";
        const body = lines.map((l) => csvCell(l)).join("\n");
        fs.writeFileSync(csvPath, header + body, "utf8");
        console.error(`[WebJIT] materialized content_lines.csv extraction_method=content_fallback url=${url.slice(0, 120)}`);
        return { primaryPath: csvPath, datasetId, kind: "content" };
    }

    private buildMetadata(
        query: string,
        doc: WebCoreDocument,
        materialized: { primaryPath: string; datasetId: string; kind: "extract" | "content" },
        qualityScore: number,
        qualityWarnings: string[],
        _intent: DatasetSearchIntent | undefined,
    ): DatasetMetadata {
        const name = String(doc.metadata_json?.title || doc.metadata_json?.name || `Web JIT ${materialized.datasetId.slice(0, 12)}`);
        const description =
            String(doc.metadata_json?.abstract || doc.metadata_json?.description || doc.content || "").slice(0, 2000) ||
            `Just-in-time web collection for query: ${query}`;

        const source = mapWebSource(doc.source_type);
        const meta: DatasetMetadata = {
            id: materialized.datasetId,
            source,
            name: name.slice(0, 200),
            description,
            downloads: 0,
            likes: 0,
            stars: undefined,
            tags: ["web-jit", "just-in-time", query.slice(0, 40)],
            last_updated: new Date().toISOString().slice(0, 10),
            task: "tabular",
            languages: ["en"],
            domain: "web",
            splits: [{ name: "train", num_examples: 0 }],
            license: {
                id: "unknown",
                name: "Unknown",
                category: "unknown",
                usage_restrictions: [],
                warnings: ["Web-sourced content — verify license and terms before redistribution."],
            },
            quality_score: qualityScore,
            quality_warnings: qualityWarnings,
            download_url: doc.source_url,
            format: "csv",
            total_examples: 0,
            is_structured: true,
            has_target_column: false,
            is_safe_source: false,
            has_personal_data: true,
            is_paywalled: false,
            is_scraped_web_data: true,
            uses_https: doc.source_url.startsWith("https"),
            has_train_split: false,
            has_test_split: false,
            has_validation_split: false,
            description_length: description.length,
            has_readme: false,
            install_path: materialized.primaryPath,
            metadata_url: doc.source_url,
            vesper_jit_path: "web_jit",
        };
        (meta as any).relevance_score = 0.82;
        return meta;
    }

    private async saveAndIndex(datasets: DatasetMetadata[]): Promise<void> {
        const { metadataStore, vectorStore, embedder } = this.deps;
        metadataStore.beginTransaction();
        try {
            for (const ds of datasets) {
                metadataStore.saveDataset(ds);
            }
            metadataStore.commit();
        } catch (e) {
            metadataStore.rollback();
            throw e;
        }
        for (const ds of datasets) {
            const text = `${ds.name} ${ds.description} ${ds.tags.join(" ")}`;
            const vector = await embedder.embed(text);
            vectorStore.add(ds.id, vector);
        }
        vectorStore.save();
    }
}
