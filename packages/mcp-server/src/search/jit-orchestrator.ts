import { HuggingFaceScraper } from "../metadata/scraper.js";
import { UCIScraper } from "../metadata/uci-scraper.js";
import { GitHubScraper } from "../metadata/github-scraper.js";
import { WorldBankScraper, NASAScraper } from "../metadata/institutional-scrapers.js";
import { MetadataStore } from "../metadata/store.js";
import { VectorStore } from "./vector-store.js";
import { Embedder } from "./embedder.js";
import { DatasetMetadata } from "../metadata/types.js";
import { analyzeDatasetQuery, buildIntentSearchQuery, type DatasetSearchIntent } from "./query-intent.js";

// Common stop words to filter out for better search
const STOP_WORDS = new Set([
    "a", "an", "the", "and", "or", "but", "in", "on", "at", "to", "for",
    "of", "with", "by", "from", "as", "is", "was", "are", "were", "been",
    "be", "have", "has", "had", "do", "does", "did", "will", "would",
    "could", "should", "may", "might", "must", "shall", "can", "need",
    "about", "into", "through", "during", "before", "after", "above",
    "below", "between", "under", "again", "further", "then", "once",
    "here", "there", "when", "where", "why", "how", "all", "each",
    "few", "more", "most", "other", "some", "such", "no", "nor", "not",
    "only", "own", "same", "so", "than", "too", "very", "just", "also",
    "dataset", "datasets", "data", "find", "search", "get", "looking"
]);

/**
 * Just-In-Time Orchestrator
 * Automatically fetches and indexes new datasets when local search is insufficient
 */
export class JITOrchestrator {
    private lastTriggerTime = new Map<string, number>();
    private readonly RATE_LIMIT_MS = 30000; // 30 seconds between triggers for same query

    constructor(
        private metadataStore: MetadataStore,
        private vectorStore: VectorStore,
        private embedder: Embedder
    ) { }

    /**
     * Simplify a complex user query into keywords that work better with APIs
     * HuggingFace and other APIs often fail on long multi-word queries
     */
    private simplifyQuery(query: string): string[] {
        // Split into words, lowercase, remove punctuation
        const words = query.toLowerCase()
            .replace(/[^\w\s-]/g, "")
            .split(/\s+/)
            .filter(w => w.length > 2 && !STOP_WORDS.has(w));
        
        // Return unique keywords (max 3 for API-friendly queries)
        const unique = [...new Set(words)];
        
        // If we have a lot of words, prioritize longer/more specific ones
        if (unique.length > 3) {
            unique.sort((a, b) => b.length - a.length);
        }
        
        return unique.slice(0, 3);
    }

    /**
     * Check if JIT should be triggered based on rate limiting
     */
    private canTrigger(query: string): boolean {
        const lastTrigger = this.lastTriggerTime.get(query);
        if (!lastTrigger) return true;

        const elapsed = Date.now() - lastTrigger;
        return elapsed > this.RATE_LIMIT_MS;
    }

    /**
     * Main JIT workflow: fetch, save, index, return new datasets
     */
    async fetchAndIngest(query: string, limit: number = 10, providedIntent?: DatasetSearchIntent): Promise<DatasetMetadata[]> {
        // Rate limiting check
        if (!this.canTrigger(query)) {
            console.error(`[JIT] Query "${query}" was searched recently. Waiting...`);
            return [];
        }

        console.error(`\n[JIT] Searching live sources for: "${query}"`);
        this.lastTriggerTime.set(query, Date.now());
        const intent = providedIntent || await analyzeDatasetQuery(query);

        const keywords = this.simplifyQuery(buildIntentSearchQuery(intent));
        if (intent.llmBacked || intent.language || intent.task || intent.domain || intent.minRows) {
            console.error(`[JIT] Intent: ${JSON.stringify({ language: intent.language, task: intent.task, domain: intent.domain, minRows: intent.minRows, searchQuery: intent.searchQuery })}`);
        } else if (keywords.length > 0) {
            console.error(`[JIT] Keywords extracted: ${keywords.join(", ")}`);
        }

        const newDatasets: DatasetMetadata[] = [];
        const existingIds = new Set<string>();
        const sourceResults: Record<string, number> = {};

        try {
            // Get existing dataset IDs to avoid duplicates
            const existing = this.metadataStore.getAllDatasets();
            existing.forEach(ds => existingIds.add(ds.id));

            let hfResults: DatasetMetadata[] = await this.scrapeHuggingFace(intent, limit);
            if (hfResults.length < Math.max(3, Math.floor(limit / 2))) {
                for (const keyword of keywords) {
                    if (hfResults.length >= limit) break;
                    const results = await this.scrapeHuggingFace(keyword, Math.ceil(limit / Math.max(keywords.length, 1)));
                    for (const ds of results) {
                        if (!hfResults.some(existing => existing.id === ds.id)) {
                            hfResults.push(ds);
                        }
                    }
                }
            }
            sourceResults["HuggingFace"] = hfResults.length;
            console.error(`  [source] HuggingFace: ${hfResults.length} datasets`);
            for (const ds of hfResults) {
                if (!existingIds.has(ds.id)) {
                    newDatasets.push(ds);
                    existingIds.add(ds.id);
                }
            }

            // 2. Scrape UCI (Open Access)
            const uciResults = await this.scrapeUCI(query, Math.floor(limit / 2));
            sourceResults["UCI"] = uciResults.length;
            console.error(`  [source] UCI: ${uciResults.length} datasets`);
            for (const ds of uciResults) {
                if (!existingIds.has(ds.id)) {
                    newDatasets.push(ds);
                    existingIds.add(ds.id);
                }
            }

            // 3. Scrape GitHub (Open Access)
            const githubResults = await this.scrapeGitHub(query, Math.floor(limit / 2));
            sourceResults["GitHub"] = githubResults.length;
            console.error(`  [source] GitHub: ${githubResults.length} datasets`);
            for (const ds of githubResults) {
                if (!existingIds.has(ds.id)) {
                    newDatasets.push(ds);
                    existingIds.add(ds.id);
                }
            }

            // 4. Scrape World Bank (Open Access) - Economic/demographic data
            const wbResults = await this.scrapeWorldBank(query, Math.floor(limit / 2));
            sourceResults["WorldBank"] = wbResults.length;
            console.error(`  [source] World Bank: ${wbResults.length} datasets`);
            for (const ds of wbResults) {
                if (!existingIds.has(ds.id)) {
                    newDatasets.push(ds);
                    existingIds.add(ds.id);
                }
            }

            // 5. Scrape NASA (Open Access) - Scientific/space data
            const nasaResults = await this.scrapeNASA(query, Math.floor(limit / 2));
            sourceResults["NASA"] = nasaResults.length;
            console.error(`  [source] NASA: ${nasaResults.length} datasets`);
            for (const ds of nasaResults) {
                if (!existingIds.has(ds.id)) {
                    newDatasets.push(ds);
                    existingIds.add(ds.id);
                }
            }

            // Save and index new datasets
            if (newDatasets.length > 0) {
                await this.saveAndIndex(newDatasets);
                console.error(`[JIT] Indexed ${newDatasets.length} new datasets`);
            } else {
                // Provide helpful feedback when no results found
                const allZero = Object.values(sourceResults).every(v => v === 0);
                if (allZero) {
                    console.error(`[JIT] No datasets found across all sources.`);
                    console.error(`[JIT] Try: broader keywords, or set HF_TOKEN for better HuggingFace access`);
                } else {
                    console.error(`[JIT] All found datasets already in index`);
                }
            }

            return newDatasets;

        } catch (error: any) {
            console.error(`ERROR [JIT] Error during fetch and ingest:`, error.message);
            return [];
        }
    }

    /**
     * Scrape HuggingFace with free-text search
     */
    private async scrapeHuggingFace(query: string | DatasetSearchIntent, limit: number): Promise<DatasetMetadata[]> {
        const scraper = new HuggingFaceScraper();
        try {
            return await scraper.scrape(limit, true, query);
        } catch (error: any) {
            console.error(`  ERROR: HuggingFace scrape failed: ${error.message}`);
            return [];
        }
    }

    /**
     * Scrape UCI
     */
    private async scrapeUCI(query: string, limit: number): Promise<DatasetMetadata[]> {
        const scraper = new UCIScraper();
        try {
            return await scraper.scrape(query, limit);
        } catch (error: any) {
            console.error(`  ERROR: UCI scrape failed: ${error.message}`);
            return [];
        }
    }

    /**
     * Scrape GitHub
     */
    private async scrapeGitHub(query: string, limit: number): Promise<DatasetMetadata[]> {
        const scraper = new GitHubScraper();
        try {
            return await scraper.scrape(query, limit);
        } catch (error: any) {
            console.error(`  ERROR: GitHub scrape failed: ${error.message}`);
            return [];
        }
    }

    /**
     * Scrape World Bank
     */
    private async scrapeWorldBank(query: string, limit: number): Promise<DatasetMetadata[]> {
        const scraper = new WorldBankScraper();
        try {
            return await scraper.scrape(query, limit);
        } catch (error: any) {
            console.error(`  ERROR: World Bank scrape failed: ${error.message}`);
            return [];
        }
    }

    /**
     * Scrape NASA
     */
    private async scrapeNASA(query: string, limit: number): Promise<DatasetMetadata[]> {
        const scraper = new NASAScraper();
        try {
            return await scraper.scrape(query, limit);
        } catch (error: any) {
            console.error(`  ERROR: NASA scrape failed: ${error.message}`);
            return [];
        }
    }

    /**
     * Save datasets to DB and generate embeddings
     */
    private async saveAndIndex(datasets: DatasetMetadata[]): Promise<void> {
        // 1. Save to database
        this.metadataStore.beginTransaction();
        try {
            for (const ds of datasets) {
                ds.vesper_jit_path = "catalog_jit";
                this.metadataStore.saveDataset(ds);
            }
            this.metadataStore.commit();
        } catch (e) {
            this.metadataStore.rollback();
            throw e;
        }

        // 2. Generate embeddings and update vector store
        for (const ds of datasets) {
            const text = `${ds.name} ${ds.description} ${ds.tags.join(" ")}`;
            const vector = await this.embedder.embed(text);
            this.vectorStore.add(ds.id, vector);
        }

        // 3. Persist vector store to disk
        this.vectorStore.save();
    }
}
