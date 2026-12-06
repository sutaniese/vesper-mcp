import { DatasetMetadata, DatasetSplit } from "./types.js";
import { categorizeLicense } from "./license.js";
import { calculateQualityScore } from "./quality.js";
import { classifyDomain } from "./domain.js";
import { rateLimitedFetch, delayBetweenRequests } from "./rate-limiter.js";

export interface KaggleDataset {
    ref: string;
    title: string;
    description: string;
    ownerName: string;
    ownerRef: string;
    lastUpdated: string;
    downloadCount: number;
    voteCount: number;
    licenseName: string;
    tags: { name: string, description: string }[];
    size: string;
}

export class KaggleMetadataScraper {
    private username: string;
    private key: string;

    constructor(username: string, key: string) {
        this.username = username;
        this.key = key;
    }

    async scrape(query: string, limit: number = 20, usePagination: boolean = true): Promise<DatasetMetadata[]> {
        console.error(`[Kaggle] Searching for "${query}" (limit: ${limit}, pagination: ${usePagination})...`);

        const auth = Buffer.from(`${this.username}:${this.key}`).toString('base64');
        const results: DatasetMetadata[] = [];
        const MAX_PAGE_SIZE = 100; // Kaggle API max page size
        const pageSize = Math.min(limit, MAX_PAGE_SIZE);
        let page = 1;
        let totalFetched = 0;
        let hasMore = true;

        try {
            while (hasMore && totalFetched < limit) {
                const url = `https://www.kaggle.com/api/v1/datasets/list?search=${encodeURIComponent(query)}&page_size=${pageSize}&page=${page}`;
                
                console.error(`[Kaggle] Fetching page ${page} (${totalFetched}/${limit} datasets so far)...`);

                // Use rate-limited fetch with retry logic
                const response = await rateLimitedFetch(url, {
                    headers: {
                        'Authorization': `Basic ${auth}`,
                        'Content-Type': 'application/json'
                    }
                }, {
                    maxRetries: 3,
                    initialDelay: 2000, // Start with 2 seconds
                    maxDelay: 30000 // Max 30 seconds
                });

                const datasets = await response.json() as KaggleDataset[];
                
                if (!datasets || datasets.length === 0) {
                    hasMore = false;
                    break;
                }

                // Add delay between processing datasets to avoid rate limits
                for (let i = 0; i < datasets.length; i++) {
                    const ds = datasets[i];
                    try {
                        const metadata = this.transform(ds);
                        results.push(metadata);
                        totalFetched++;
                        console.error(`[Kaggle] Added: ${ds.ref} (${ds.downloadCount} downloads)`);
                        
                        // Add small delay every 5 datasets
                        if ((i + 1) % 5 === 0 && i < datasets.length - 1) {
                            await delayBetweenRequests(500);
                        }
                    } catch (e) {
                        console.error(`[Kaggle] ERROR: Failed to transform ${ds.ref}:`, e);
                    }
                }

                // Check if we should continue pagination
                if (usePagination && datasets.length === pageSize && totalFetched < limit) {
                    page++;
                    // Add delay between pages to avoid rate limits
                    await delayBetweenRequests(1000);
                } else {
                    hasMore = false;
                }
            }

            console.error(`[Kaggle] Completed: ${results.length} datasets found for "${query}"`);
            return results;
        } catch (e: any) {
            // Handle rate limit errors specifically
            if (e?.status === 429 || e?.message?.includes('rate limit')) {
                console.error("[Kaggle] Rate limit error:", e.message);
                console.error("Consider adding delays between requests or reducing batch size");
            } else {
                console.error("[Kaggle] Scrape error:", e.message || e);
            }
            // Return partial results if we got some before the error
            if (results.length > 0) {
                console.error(`[Kaggle] Returning ${results.length} partial results before error`);
            }
            return results;
        }
    }

    private transform(ds: KaggleDataset): DatasetMetadata {
        const repoId = ds.ref;
        const tags = ds.tags?.map(t => t.name) || [];
        const description = ds.description || "";
        const license = categorizeLicense(ds.licenseName);

        const warnings: string[] = [];

        // Kaggle doesn't give us splits in the list API easily
        const sizeBytes = this.parseSize(ds.size);
        const splits: DatasetSplit[] = [
            {
                name: "data",
                num_examples: 0,
                size_bytes: sizeBytes
            }
        ];

        const totalSizeMB = sizeBytes ? Math.round(sizeBytes / (1024 * 1024) * 100) / 100 : 0;

        // Populate warnings
        if (description.length < 100) warnings.push("Short description; results may be less relevant");

        const lastUpdatedDate = new Date(ds.lastUpdated);
        const fourYearsAgo = new Date();
        fourYearsAgo.setFullYear(fourYearsAgo.getFullYear() - 4);
        if (lastUpdatedDate < fourYearsAgo) {
            warnings.push(`Stale data: Last updated ${lastUpdatedDate.getFullYear()}`);
        }

        warnings.push("No specific data splits identified (Kaggle API limitation)");

        // Classify domain
        const task = this.extractTask(tags);
        const domain = classifyDomain(description, tags, repoId, task);

        return {
            id: repoId,
            source: "kaggle",
            name: ds.title,
            description: description,
            quality_warnings: warnings,
            downloads: ds.downloadCount,
            likes: ds.voteCount,
            stars: 0,
            tags: tags,
            last_updated: ds.lastUpdated,
            task: task,
            domain: domain,
            languages: [],
            splits,
            license,
            quality_score: calculateQualityScore({
                downloads: ds.downloadCount,
                likes: ds.voteCount,
                hasDescription: description.length > 50,
                descriptionLength: description.length,
                hasTrainSplit: false,
                hasTestSplit: false,
                lastUpdated: ds.lastUpdated,
                licenseCategory: license.category
            }),
            download_url: `https://www.kaggle.com/datasets/${ds.ref}`,
            format: undefined,
            total_examples: 0,
            total_size_bytes: sizeBytes,
            total_size_mb: totalSizeMB,
            columns: [],
            is_structured: false,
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
            has_readme: true
        };
    }

    private parseSize(sizeStr: string): number {
        if (!sizeStr) return 0;
        const match = sizeStr.match(/^(\d+(?:\.\d+)?)\s*([KMGT]B)$/i);
        if (!match) return 0;

        const value = parseFloat(match[1]);
        const unit = match[2].toUpperCase();

        switch (unit) {
            case 'KB': return value * 1024;
            case 'MB': return value * 1024 * 1024;
            case 'GB': return value * 1024 * 1024 * 1024;
            case 'TB': return value * 1024 * 1024 * 1024 * 1024;
            default: return value;
        }
    }

    private extractTask(tags: string[]): string {
        // Similar to HF but Kaggle tags might be different
        return "unknown";
    }
}
