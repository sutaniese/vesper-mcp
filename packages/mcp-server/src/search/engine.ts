import { Embedder } from "./embedder.js";
import { VectorStore } from "./vector-store.js";
import { MetadataStore } from "../metadata/store.js";
import { DatasetMetadata } from "../metadata/types.js";
import { JITOrchestrator } from "./jit-orchestrator.js";
import type { WebJITOrchestrator } from "./web-jit-orchestrator.js";
import { analyzeDatasetQuery, scoreDatasetAgainstIntent, shouldExcludeByLanguage, type DatasetSearchIntent } from "./query-intent.js";
import fs from "fs";

function log(msg: string) {
    fs.appendFileSync("debug.log", new Date().toISOString() + " " + msg + "\n");
}

export class SearchEngine {
    private jitOrchestrator: JITOrchestrator;

    constructor(
        private metadataStore: MetadataStore,
        private vectorStore: VectorStore,
        private embedder: Embedder,
        private webJitOrchestrator?: WebJITOrchestrator,
    ) {
        this.jitOrchestrator = new JITOrchestrator(metadataStore, vectorStore, embedder);
    }

    async search(query: string, options: {
        limit?: number,
        safeOnly?: boolean,
        enableJIT?: boolean  // NEW: Allow disabling JIT for testing
    } = {}): Promise<DatasetMetadata[]> {
        const limit = options.limit || 5;
        const enableJIT = options.enableJIT !== false; // Default: true
        const intent = await analyzeDatasetQuery(query);
        log(`Search request: "${query}" Limit=${limit} Safe=${options.safeOnly} JIT=${enableJIT}`);

        // 1. Perform local search (existing index)
        let results = await this.localSearch(query, options, intent);
        this.logPathForResults(results, "index");

        // 2. Catalog JIT: live HF/UCI/GitHub/NASA/WorldBank fetch + index when weak/empty
        const shouldCatalogJit = enableJIT && this.shouldTriggerJIT(results, query);
        let catalogNewCount = 0;
        if (shouldCatalogJit) {
            console.error(
                `[vesper_search] path=catalog_jit: weak or empty index match (n=${results.length}, top=${(results[0] as any)?.relevance_score ?? 0}) — fetching live catalogs`,
            );
            const catalogNew = await this.jitOrchestrator.fetchAndIngest(query, 10, intent);
            catalogNewCount = catalogNew.length;
            results = await this.localSearch(query, options, intent);
            this.logPathForResults(results, "catalog_jit");
            if (catalogNewCount > 0) {
                console.error(`[vesper_search] catalog_jit indexed ${catalogNewCount} new dataset(s); re-ranked results`);
            }
        }

        // 3. Web JIT: no HuggingFace/Kaggle hits — web_find → extract/materialize → quality → index
        const needWeb =
            enableJIT &&
            this.webJitOrchestrator &&
            this.shouldRunWebJit(results, catalogNewCount);
        if (needWeb && this.webJitOrchestrator) {
            await this.webJitOrchestrator.runWebJitPipeline(query, intent);
            results = await this.localSearch(query, options, intent);
            this.logPathForResults(results, "web_jit");
        }

        return results;
    }

    private logPathForResults(results: DatasetMetadata[], stage: string): void {
        const hfk = results.filter((d) => d.source === "huggingface" || d.source === "kaggle").length;
        const webMeta = results.filter((d) => d.vesper_jit_path === "web_jit").length;
        const catMeta = results.filter((d) => d.vesper_jit_path === "catalog_jit").length;
        console.error(
            `[vesper_search] stage=${stage}: ${results.length} result(s) | HF/Kaggle=${hfk} | catalog_jit_meta=${catMeta} | web_jit_meta=${webMeta}`,
        );
    }

    /**
     * Run web JIT when there is no HF/Kaggle result, or catalog JIT added nothing and results are still empty/weak.
     */
    private shouldRunWebJit(results: DatasetMetadata[], catalogNewCount: number): boolean {
        const hasHfKaggle = results.some((d) => d.source === "huggingface" || d.source === "kaggle");
        if (hasHfKaggle) {
            return false;
        }
        if (results.length === 0) {
            return true;
        }
        const top = (results[0] as any)?.relevance_score ?? 0;
        if (catalogNewCount === 0 && top < 0.55) {
            return true;
        }
        return results.length < 3 && top < 0.5;
    }

    /**
     * Perform hybrid search (Vector + Lexical + Penalties)
     */
    private async localSearch(query: string, options: {
        limit?: number,
        safeOnly?: boolean
    }, intent: DatasetSearchIntent): Promise<DatasetMetadata[]> {
        const limit = options.limit || 5;

        // 1. Parse Query
        const words = query.toLowerCase().split(/\s+/);
        const positiveKeywords = words.filter(w => !w.startsWith("-") && w.length > 2);
        const negativeKeywords = words.filter(w => w.startsWith("-")).map(w => w.slice(1));

        // Automatic Penalty Detection: Is this a "Finance" query without "Crypto" mentioned?
        const financeTerms = ["financial", "finance", "banking", "economy", "stock", "loan", "forecasting", "bank"];
        const isFinanceQuery = positiveKeywords.some(w => financeTerms.includes(w));
        const mentionsCrypto = query.toLowerCase().includes("crypto") || query.toLowerCase().includes("bitcoin");

        // 2. Get query vector
        const queryVector = await this.embedder.embed(query);
        log(`Vector generated, length=${queryVector.length}`);

        // 3. Search in vector store (fetch more candidates for reranking)
        const matches = this.vectorStore.search(queryVector, 40);
        log(`Vector search found ${matches.length} matches`);

        // 4. Score and filter candidates
        const results: DatasetMetadata[] = [];

        for (const match of matches) {
            const metadata = this.metadataStore.getDataset(match.id);
            if (!metadata) continue;

            // Filter: Safe only
            if (options.safeOnly && metadata.license.category === "restricted") continue;

            // Filter: Hard language exclusion — completely drop bilingual/multilingual datasets
            // when user explicitly requested a single language
            if (shouldExcludeByLanguage(metadata, intent)) {
                log(`Language exclusion: Dropped ${match.id} (bilingual/multilingual for single-language query)`);
                continue;
            }

            const text = `${metadata.name} ${metadata.description} ${metadata.tags.join(" ")}`.toLowerCase();

            // Filter: Explicit Negative Keywords
            if (negativeKeywords.some(neg => text.includes(neg))) {
                log(`Negative penalty: Dropped ${match.id} due to keyword match`);
                continue;
            }

            // A. Vector Score (0.0 to 1.0)
            const vectorScore = match.score;

            // B. Lexical Score (Keyword Match)
            let lexicalScore = 0;
            if (positiveKeywords.length > 0) {
                const matchesCount = positiveKeywords.filter(kw => text.includes(kw)).length;
                lexicalScore = matchesCount / positiveKeywords.length;
            }

            // C. Penalties
            let penalty = metadata.license?.category === "unknown" || !metadata.license?.id || metadata.license.id === "unknown" ? 0.2 : 0;

            // Penalty: Domain Drift (Finance vs Crypto)
            // If user asks for finance but NOT crypto, and the result is crypto, penalize heavily
            if (isFinanceQuery && !mentionsCrypto) {
                const isCryptoResult = text.includes("crypto") || text.includes("bitcoin") || text.includes("ethereum") || text.includes("blockchain");
                if (isCryptoResult) {
                    log(`Penalty applied: Crypto result in Finance query for ${match.id}`);
                    penalty += 0.4; // Massive penalty
                }
            }

            // Penalty: Weak Lexical Match
            // If it's a "semantic vibe" match but has ZERO matching keywords from the query
            if (lexicalScore === 0 && positiveKeywords.length > 1) {
                penalty += 0.2;
            }

            // Penalty: Modality Mismatch
            // Infer the expected modality from the query and penalize mismatches.
            // e.g., "anime quotes" is text, so image-classification datasets get penalized.
            const textIndicators = ["quotes", "text", "nlp", "sentiment", "review", "comment", "caption", "dialogue", "chat", "translation", "summarization", "classification"];
            const imageIndicators = ["image", "photo", "picture", "vision", "detection", "segmentation", "face", "background"];
            const queryLower = query.toLowerCase();

            const queryLooksText = textIndicators.some(t => queryLower.includes(t));
            const queryLooksImage = imageIndicators.some(t => queryLower.includes(t));

            if (queryLooksText && !queryLooksImage) {
                const resultTask = (metadata.task || "").toLowerCase();
                const isImageResult = resultTask.includes("image") || resultTask.includes("object-detection") ||
                    text.includes("image classification") || text.includes("image-classification") ||
                    text.includes("object detection") || text.includes("image segmentation");
                if (isImageResult) {
                    log(`Modality penalty: text query but image dataset ${match.id}`);
                    penalty += 0.35;
                }
            }

            if (queryLooksImage && !queryLooksText) {
                const resultTask = (metadata.task || "").toLowerCase();
                const isTextResult = resultTask.includes("text-classification") || resultTask.includes("text-generation") ||
                    resultTask.includes("translation") || resultTask.includes("summarization") ||
                    resultTask.includes("question-answering");
                if (isTextResult) {
                    log(`Modality penalty: image query but text dataset ${match.id}`);
                    penalty += 0.35;
                }
            }

            // D. Accessibility Bonuses (Prioritize low-friction sources)
            let bonus = 0;
            const sourceBonuses: Record<string, number> = {
                "huggingface": 0.1,
                "uci": 0.1,
                "github": 0.1,
                "worldbank": 0.1,
                "nasa": 0.1,
                "arxiv": 0.1
            };

            bonus = sourceBonuses[metadata.source] || 0;

            // Final Combined Score
            // 70% Vector, 30% Lexical, minus Penalties, plus Bonuses
            const intentScore = scoreDatasetAgainstIntent(metadata, intent);
            const finalScore = (vectorScore * 0.7) + (lexicalScore * 0.3) - penalty + bonus + intentScore;

            (metadata as any).relevance_score = Math.round(finalScore * 100) / 100;
            (metadata as any).vector_score = Math.round(vectorScore * 100) / 100;
            (metadata as any).lexical_score = Math.round(lexicalScore * 100) / 100;
            (metadata as any).accessibility_bonus = bonus;
            (metadata as any).intent_score = intentScore;

            results.push(metadata);
        }

        // Sort by final score and limit
        return results
            .sort((a, b) => (b as any).relevance_score - (a as any).relevance_score)
            .slice(0, limit);
    }

    /**
     * Determine if JIT should be triggered
     */
    private shouldTriggerJIT(results: DatasetMetadata[], query: string): boolean {
        const queryWords = query.trim().split(/\s+/).length;

        // Condition 1: Zero results (Always trigger JIT)
        if (results.length === 0) {
            log(`JIT trigger: No results found for "${query}"`);
            return true;
        }

        // Condition 2: Very few results
        if (results.length < 3) {
            log(`JIT trigger: Only ${results.length} results found`);
            return true;
        }

        // Condition 3: Low confidence (top result has low similarity)
        // Increased threshold from 0.60 to 0.75 for better specific-query matching
        const topScore = (results[0] as any)?.relevance_score || 0;
        if (topScore < 0.75) {
            log(`JIT trigger: Low confidence (top score: ${topScore}, threshold: 0.75)`);
            return true;
        }

        // Condition 4: Long specific queries with mediocre matches
        if (queryWords >= 4 && topScore < 0.85) {
            log(`JIT trigger: Long query with mediocre top score (${topScore})`);
            return true;
        }

        return false;
    }
}
