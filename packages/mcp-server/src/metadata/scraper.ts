import { cardCounts, refreshHFCounts } from "./hf-counts.js";
import { optionalImport } from "../utils/node-extras.js";
const { listDatasets, datasetInfo } = await optionalImport<typeof import("@huggingface/hub")>("@huggingface/hub");
import { DatasetMetadata, DatasetColumn } from "./types.js";
import { categorizeLicense } from "./license.js";
import { calculateQualityScore } from "./quality.js";
import { classifyDomain } from "./domain.js";
import { retryWithBackoff, delayBetweenRequests } from "./rate-limiter.js";
import { analyzeDatasetQuery, buildIntentSearchQuery, buildHuggingFaceFilterTags, scoreDatasetAgainstIntent, shouldExcludeByLanguage, type DatasetSearchIntent } from "../search/query-intent.js";

export class HuggingFaceScraper {
    /**
     * Bulk discovery: Fetch many datasets quickly without deep details.
     * Hits the 25k target in minutes.
     */
    async scrapeBulk(
        limit: number = 1000,
        queryOrIntent?: string | DatasetSearchIntent
    ): Promise<DatasetMetadata[]> {
        const intent = typeof queryOrIntent === "string"
            ? await analyzeDatasetQuery(queryOrIntent)
            : queryOrIntent;
        const query = typeof queryOrIntent === "string" ? queryOrIntent : intent?.searchQuery;
        const hfQuery = intent ? buildIntentSearchQuery(intent) : query;
        const filterMsg = query ? `, query: ${query}` : "";
        console.error(`[Bulk Scraper] Fetching datasets (target limit: ${limit}${filterMsg})...`);

        const results: DatasetMetadata[] = [];
        let processed = 0;

        try {
            const hfToken = process.env.HF_TOKEN || process.env.HUGGINGFACE_TOKEN;

            const hfFilterTags = intent ? buildHuggingFaceFilterTags(intent) : [];
            for await (const ds of listDatasets({
                limit: limit,
                additionalFields: ["description", "tags", "downloadsAllTime", "createdAt"],
                search: { query: hfQuery, tags: hfFilterTags.length > 0 ? hfFilterTags : undefined },
                ...(hfToken ? { accessToken: hfToken } : {})
            })) {
                if (results.length >= limit) break;
                processed++;

                if (processed % 1000 === 0) {
                    console.error(`[Bulk Scraper] Found ${processed} datasets...`);
                }

                const repoId = ds.name || ds.id;
                const description = ds.description || "";
                const tags = ds.tags || [];

                // Filter out non-repo IDs (hex IDs) if they don't have a namespace
                if (!repoId.includes("/") && /^[a-f0-9]{24}$/.test(repoId)) continue;

                // Hard skip: Empty or very short description (cannot search semantically)
                if (!description || description.length < 20) continue;

                const createdAt = (ds as any).createdAt;
                const downloads = (ds as any).downloadsAllTime || ds.downloads || 0;
                const task = this.extractTask(tags);

                // Create "skeleton" metadata
                const metadata: DatasetMetadata = {
                    id: repoId,
                    source: "huggingface",
                    name: repoId.split("/").pop() || repoId,
                    description: description,
                    quality_warnings: ["Incomplete metadata: run hydration to get full details"],
                    downloads: downloads,
                    likes: (ds as any).likes || 0,
                    stars: 0,
                    tags: tags,
                    last_updated: createdAt instanceof Date ? createdAt.toISOString() : new Date().toISOString(),
                    task: task,
                    domain: classifyDomain(description, tags, repoId, task),
                    languages: this.extractLanguages(tags),
                    splits: [],
                    license: {
                        id: "unknown",
                        category: "unknown",
                        usage_restrictions: [],
                        warnings: ["License not verified yet"]
                    },
                    quality_score: 10, // Default low score for skeleton
                    download_url: `https://huggingface.co/datasets/${repoId}`,
                    total_examples: 0,
                    is_structured: false,
                    has_target_column: false,
                    is_safe_source: true, // Default to true, will be verified during hydration
                    has_personal_data: false,
                    is_paywalled: false,
                    is_scraped_web_data: false,
                    uses_https: true,
                    has_train_split: false,
                    has_test_split: false,
                    has_validation_split: false,
                    description_length: description.length,
                    has_readme: false,
                    is_incomplete: true // Flag for Phase 2
                };

                // Hard language exclusion
                if (intent && shouldExcludeByLanguage(metadata, intent)) continue;

                results.push(metadata);
            }
        } catch (e: any) {
            console.error("[Bulk Scraper] Error:", e.message);
        }

        return results;
    }

    async scrape(
        limit: number = 100,
        applyMVPFilters: boolean = true,
        queryOrIntent?: string | DatasetSearchIntent
    ): Promise<DatasetMetadata[]> {
        const intent = typeof queryOrIntent === "string"
            ? await analyzeDatasetQuery(queryOrIntent)
            : queryOrIntent;
        const query = typeof queryOrIntent === "string" ? queryOrIntent : intent?.searchQuery;
        const hfQuery = intent ? buildIntentSearchQuery(intent) : query;
        const filterMsg = query ? `, query: ${query}` : "";
        console.error(`Fetching datasets (target limit: ${limit}, MVP filters: ${applyMVPFilters}${filterMsg})...`);

        const results: DatasetMetadata[] = [];
        let processed = 0;
        let skippedMVP = 0;
        let rateLimitHits = 0;
        let otherErrors = 0;

        try {
            // Fetch more datasets to account for filtering
            const fetchLimit = applyMVPFilters ? limit * 30 : limit * 10;
            
            // Support HuggingFace token from environment variable
            const hfToken = process.env.HF_TOKEN || process.env.HUGGINGFACE_TOKEN;
            
            // CRITICAL: Low concurrency without token to avoid rate limits
            // With token: 10 concurrent (HF allows more)
            // Without token: 2 concurrent (stay under ~30 req/min limit)
            const CONCURRENCY = hfToken ? 10 : 2;
            const queue: Promise<any>[] = [];
            
            if (!hfToken) {
                console.error(`[HF Scraper] ⚠️ No HF_TOKEN set - using conservative rate limits`);
            }

            // Add delay between batches to avoid rate limits
            const BATCH_DELAY = hfToken ? 500 : 2000;

            const hfFilterTags = intent ? buildHuggingFaceFilterTags(intent) : [];
            for await (const ds of listDatasets({
                limit: fetchLimit,
                additionalFields: ["description", "tags"],
                search: { query: hfQuery, tags: hfFilterTags.length > 0 ? hfFilterTags : undefined },
                ...(hfToken ? { accessToken: hfToken } : {})
            })) {
                if (results.length >= limit) break;
                processed++;

                // Add delay every 100 datasets to avoid aggressive rate limits
                if (processed % 100 === 0 && processed > 0) {
                    await delayBetweenRequests(hfToken ? 500 : 2000);
                }

                const repoId = ds.name || ds.id;

                // Filter out non-repo IDs (hex IDs) if they don't have a namespace
                if (!repoId.includes("/")) {
                    if (/^[a-f0-9]{24}$/.test(repoId)) continue;
                }

                const downloads = ds.downloads || 0;
                const tags = ds.tags || [];
                const description = ds.description || "";

                if (processed % 100 === 0) {
                    console.error(`[HF Scraper] Processed ${processed}, found ${results.length}, workers: ${queue.length}...`);
                }

                // Hard skip: Empty or very short description (cannot search semantically)
                if (!description || description.length < 20) continue;

                // Process dataset with concurrency and retry logic
                const processTask = (async () => {
                    try {
                        const fullInfo = await retryWithBackoff(
                            () => datasetInfo({
                                name: repoId,
                                additionalFields: ["cardData"],
                                ...(hfToken ? { accessToken: hfToken } : {})
                            }),
                            {
                                maxRetries: 3,
                                initialDelay: 2000, // Start with 2 seconds for HF API
                                maxDelay: 30000 // Max 30 seconds
                            }
                        );

                        const cardData = (fullInfo as any).cardData || {};

                        let counts = cardCounts(cardData);
                        if (!counts.total) {
                            try {
                                const fresh = await refreshHFCounts({ id: repoId, source: "huggingface" } as any);
                                counts = { total: fresh.total_examples, splits: fresh.splits };
                            } catch { /* Leave unavailable exact counts unknown (zero), never invent a midpoint. */ }
                        }
                        const splits = counts.splits;
                        const totalExamples = counts.total;
                        const totalSizeBytes = splits.reduce((n: number, s: any) => n + (s.size_bytes || 0), 0);

                        const totalSizeMB = totalSizeBytes ? Math.round(totalSizeBytes / (1024 * 1024) * 100) / 100 : undefined;
                        const hasValidationSplit = splits.some((s: any) => s.name === "validation" || s.name === "val");

                        const licenseTag = tags.find(t => t.startsWith("license:"));
                        const licenseId = licenseTag ? licenseTag.replace("license:", "") : cardData.license || (fullInfo as any).license;
                        const licenseUrl = cardData.license?.[0]?.link || cardData.license_link;
                        const license = categorizeLicense(licenseId, licenseUrl);

                        if (license.category === "restricted") {
                            skippedMVP++;
                            return;
                        }

                        const warnings: string[] = [];
                        if (totalExamples < 50) warnings.push("Dataset has very few examples (< 50)");
                        if (description.length < 100) warnings.push("Short description; results may be less relevant");

                        const lastUpdated = ds.updatedAt || fullInfo.updatedAt;
                        if (lastUpdated) {
                            const updateDate = new Date(lastUpdated);
                            const fourYearsAgo = new Date();
                            fourYearsAgo.setFullYear(fourYearsAgo.getFullYear() - 4);
                            if (updateDate < fourYearsAgo) {
                                warnings.push(`Stale data: Last updated ${updateDate.getFullYear()}`);
                            }
                        }
                        if (splits.length === 0) warnings.push("No data splits found; could be a non-standard format");

                        const descriptionLower = description.toLowerCase();
                        const tagsLower = tags.map(t => t.toLowerCase()).join(" ");
                        const hasPersonalData = descriptionLower.includes("personal data") ||
                            descriptionLower.includes("gdpr") ||
                            tagsLower.includes("personal-data");
                        const isPaywalled = descriptionLower.includes("paywall") ||
                            descriptionLower.includes("paid");
                        const isScrapedWebData = descriptionLower.includes("scraped") ||
                            tagsLower.includes("scraped");

                        const isSafeSource = !isScrapedWebData && !hasPersonalData && !isPaywalled;
                        if (!isSafeSource) warnings.push("Contains potentially sensitive or paywalled data sources");

                        const format = this.extractFormat(tags, cardData);
                        const columns = this.extractColumns(cardData, splits);
                        const task = this.extractTask(tags);
                        const domain = classifyDomain(description, tags, repoId, task);

                        // REMOVED strict domain filtering that caused search bias
                        // if (query && domain !== query) return; 

                        const metadata: DatasetMetadata = {
                            id: repoId,
                            source: "huggingface",
                            name: repoId.split("/").pop() || repoId,
                            description: description,
                            quality_warnings: warnings,
                            downloads: downloads,
                            likes: ds.likes || 0,
                            stars: (fullInfo as any).stars || 0,
                            tags: tags,
                            last_updated: lastUpdated?.toISOString() || new Date().toISOString(),
                            task: task,
                            domain: domain,
                            languages: this.extractLanguages(tags),
                            splits,
                            license,
                            quality_score: calculateQualityScore({
                                downloads,
                                likes: ds.likes || 0,
                                hasDescription: true,
                                descriptionLength: description.length,
                                hasTrainSplit: splits.some((s: any) => s.name === "train"),
                                hasTestSplit: splits.some((s: any) => s.name === "test"),
                                lastUpdated: lastUpdated?.toISOString() || new Date().toISOString(),
                                licenseCategory: license.category
                            }),
                            download_url: `https://huggingface.co/datasets/${repoId}`,
                            format,
                            total_examples: totalExamples,
                            row_count_version: 2,
                            row_count_source: totalExamples ? "huggingface_metadata" : "unknown",
                            total_size_bytes: totalSizeBytes,
                            total_size_mb: totalSizeMB,
                            columns,
                            is_structured: columns.length > 0 && splits.some((s: any) => s.name === "train"),
                            has_target_column: columns.some(c => c.is_target === true),
                            is_safe_source: isSafeSource,
                            has_personal_data: hasPersonalData,
                            is_paywalled: isPaywalled,
                            is_scraped_web_data: isScrapedWebData,
                            uses_https: true,
                            has_train_split: splits.some((s: any) => s.name === "train"),
                            has_test_split: splits.some((s: any) => s.name === "test"),
                            has_validation_split: hasValidationSplit,
                            description_length: description.length,
                            has_readme: !!(cardData.readme || cardData.readme_content)
                        };

                        // Hard language exclusion — drop bilingual/multilingual for single-language queries
                        if (intent && shouldExcludeByLanguage(metadata, intent)) {
                            // skip — do not push
                        } else {
                            if (intent) {
                                (metadata as any).intent_score = scoreDatasetAgainstIntent(metadata, intent);
                            }
                            results.push(metadata);
                        }
                    } catch (e: any) {
                        // Track all errors for user feedback
                        if (e?.status === 429 || e?.message?.includes('rate limit')) {
                            rateLimitHits++;
                            if (rateLimitHits <= 3) {
                                console.error(`[HF Scraper] Rate limit hit for ${repoId}`);
                            }
                        } else {
                            otherErrors++;
                            // Log first few non-rate-limit errors for debugging
                            if (otherErrors <= 2) {
                                console.error(`[HF Scraper] Error for ${repoId}: ${e.message?.slice(0, 80)}`);
                            }
                        }
                    }
                })();

                queue.push(processTask);
                processTask.then(() => {
                    const idx = queue.indexOf(processTask);
                    if (idx !== -1) queue.splice(idx, 1);
                });

                if (queue.length >= CONCURRENCY) {
                    await Promise.race(queue);
                }
            }

            // Wait for remaining tasks
            await Promise.all(queue);
        } catch (e: any) {
            // Handle rate limit errors with better messaging
            if (e?.status === 429 || e?.message?.includes('rate limit')) {
                console.error("[HF Scraper] ❌ Scraping failed due to rate limit:", e.message);
                console.error("[HF Scraper] 💡 Set HF_TOKEN environment variable for unlimited access");
            } else {
                console.error("[HF Scraper] ❌ Scraping failed:", e.message);
            }
        }

        // User-friendly summary
        console.error(`[HF Scraper] ✅ Complete: ${results.length} datasets found`);
        if (rateLimitHits > 0) {
            console.error(`[HF Scraper] ⚠️ ${rateLimitHits} requests rate-limited. Set HF_TOKEN for better results.`);
        }
        if (otherErrors > 0) {
            console.error(`[HF Scraper] ⚠️ ${otherErrors} datasets skipped due to errors`);
        }
        return results.sort((a, b) => {
            const intentDelta = Number((b as any).intent_score || 0) - Number((a as any).intent_score || 0);
            if (intentDelta !== 0) return intentDelta;
            return b.downloads - a.downloads;
        });
    }

    private extractTask(tags: string[]): string {
        const taskTags = [
            "text-classification",
            "token-classification",
            "question-answering",
            "translation",
            "summarization",
            "text-generation",
            "image-classification",
            "object-detection",
            "named-entity-recognition",
            "sentiment-analysis",
            "machine-translation"
        ];
        return tags.find(t => taskTags.includes(t)) || "unknown";
    }

    private extractLanguages(tags: string[]): string[] {
        const langs = tags
            .filter(t => t.startsWith("language:"))
            .map(t => t.replace("language:", ""));
        const isoLangs = tags.filter(t => t.length === 2 && /^[a-z]{2}$/.test(t));
        return Array.from(new Set([...langs, ...isoLangs]));
    }

    private extractFormat(tags: string[], cardData: any): string | undefined {
        // Check tags first
        const formatTag = tags.find(t => t.startsWith("format:"));
        if (formatTag) {
            return formatTag.replace("format:", "").toUpperCase();
        }

        // Check cardData
        if (cardData.format) {
            return String(cardData.format).toUpperCase();
        }

        // Infer from other tags
        if (tags.includes("parquet")) return "PARQUET";
        if (tags.includes("csv")) return "CSV";
        if (tags.includes("json")) return "JSON";
        if (tags.includes("arrow")) return "ARROW";

        return undefined;
    }

    private extractColumns(cardData: any, splits: any[]): DatasetColumn[] {
        const columns: DatasetColumn[] = [];

        // Try to get columns from cardData
        if (cardData.columns) {
            if (Array.isArray(cardData.columns)) {
                return cardData.columns.map((col: any) => ({
                    name: col.name || String(col),
                    type: col.type,
                    is_target: col.is_target || false
                }));
            }
        }

        // Try to infer from features if available
        if (cardData.features) {
            const features = cardData.features;
            if (typeof features === 'object') {
                for (const [key, value] of Object.entries(features)) {
                    const feature = value as any;
                    columns.push({
                        name: key,
                        type: feature?.dtype || feature?.type,
                        is_target: key.toLowerCase().includes("label") ||
                            key.toLowerCase().includes("target") ||
                            key.toLowerCase().includes("y")
                    });
                }
            }
        }

        return columns;
    }
}
