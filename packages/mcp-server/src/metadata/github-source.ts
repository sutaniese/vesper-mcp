import { DatasetMetadata } from "./types.js";
import { CacheService } from "../cache/service.js";
import { rateLimitedFetch } from "./rate-limiter.js";
import { CircuitBreaker } from "./circuit-breaker.js";
import { estimateQualityScore } from "./quality.js";

type GitHubRepoItem = {
    full_name?: string;
    name?: string;
    description?: string | null;
    html_url?: string;
    updated_at?: string;
    stargazers_count?: number;
    forks_count?: number;
    topics?: string[];
    license?: { spdx_id?: string | null; name?: string | null } | null;
    language?: string | null;
    default_branch?: string;
};

export class GithubSource {
    private readonly breaker = new CircuitBreaker("github", {
        failureThreshold: 5,
        openDurationMs: 30_000,
        halfOpenSuccessesToClose: 2,
    });

    constructor(private readonly cache?: CacheService) { }

    async discover(query: string, limit: number = 20): Promise<DatasetMetadata[]> {
        const out = await this.discoverWithTelemetry(query, limit, { include_readme: false });
        return out.results;
    }

    async discoverWithTelemetry(
        query: string,
        limit: number = 20,
        input: { include_readme?: boolean } = {}
    ): Promise<{
        results: DatasetMetadata[];
        cacheHit: boolean;
        latencyMs: number;
        readme_fetch_ms_total?: number;
    }> {
        const start = Date.now();
        const cleanQuery = String(query || "").trim();
        if (!cleanQuery) {
            return { results: [], cacheHit: false, latencyMs: Date.now() - start, readme_fetch_ms_total: 0 };
        }

        const includeReadme = input.include_readme === true;
        const perPage = Math.max(1, Math.min(100, Number(limit || 20)));
        const cacheKey = `webcore:github:discover:${cleanQuery.toLowerCase()}:per_page=${perPage}:readme=${includeReadme ? 1 : 0}`;
        const cached = await this.cache?.getJson<DatasetMetadata[]>(cacheKey);
        if (cached) {
            return { results: cached, cacheHit: true, latencyMs: Date.now() - start };
        }

        if (!this.breaker.canAttempt()) {
            throw new Error("GitHub connector is temporarily unavailable (circuit open).");
        }

        const refinedQuery = `${cleanQuery} in:name,description,readme`;
        const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(refinedQuery)}&sort=stars&order=desc&per_page=${perPage}`;

        const headers: Record<string, string> = {
            "Accept": "application/vnd.github+json",
            "User-Agent": "vesper/2.0 (phase1-github-connector)",
            "X-GitHub-Api-Version": "2022-11-28",
        };

        const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
        if (token) headers["Authorization"] = `Bearer ${token}`;

        const response = await rateLimitedFetch(url, { headers }, { maxRetries: 5, initialDelay: 1000, maxDelay: 20000 })
            .catch((e: any) => {
                // GitHub uses 403 for rate limiting; treat as breaker-worthy failure
                this.breaker.onFailure();
                if (String(e?.message || "").includes("403")) {
                    throw new Error("GitHub API rate limit exceeded (403). Set GITHUB_TOKEN for higher limits.");
                }
                throw e;
            });

        const data = (await response.json()) as { items?: GitHubRepoItem[] };
        const items = Array.isArray(data?.items) ? data.items : [];
        const repos = items.slice(0, perPage);
        let readmeFetchMsTotal = 0;

        const maxReadmes = includeReadme ? Math.min(5, repos.length) : 0;
        const result: DatasetMetadata[] = [];

        for (let i = 0; i < repos.length; i++) {
            const repo = repos[i];
            if (includeReadme && i < maxReadmes) {
                const fullName = String(repo.full_name || repo.name || "").trim();
                const readmeKey = fullName ? `webcore:github:readme:${fullName}` : "webcore:github:readme:unknown";

                const cachedReadme = await this.cache?.getJson<string>(readmeKey);
                if (cachedReadme) {
                    result.push(this.toDatasetMetadata(repo, { readmeText: cachedReadme }));
                    continue;
                }

                const t0 = Date.now();
                const readmeText = await this.fetchReadme(repo).catch(() => undefined);
                readmeFetchMsTotal += Date.now() - t0;

                if (readmeText) {
                    await this.cache?.setJson(readmeKey, readmeText, 21600); // 6h
                }

                result.push(this.toDatasetMetadata(repo, { readmeText: readmeText ? this.truncate50k(readmeText) : undefined }));
            } else {
                result.push(this.toDatasetMetadata(repo, { readmeText: undefined }));
            }
        }
        this.breaker.onSuccess();
        await this.cache?.setJson(cacheKey, result, 21600); // 6h
        return { results: result, cacheHit: false, latencyMs: Date.now() - start, readme_fetch_ms_total: readmeFetchMsTotal };
    }

    private toDatasetMetadata(repo: GitHubRepoItem, input: { readmeText?: string }): DatasetMetadata {
        const fullName = String(repo.full_name || repo.name || "unknown").trim();
        const description = String(repo.description || "").trim() || "No description provided.";
        const ownerRepo = this.parseOwnerRepo(fullName);
        const owner = ownerRepo ? ownerRepo.split("/")[0] : "";
        const stars = Number(repo.stargazers_count || 0);
        const forks = Number(repo.forks_count || 0);
        const updatedAt = repo.updated_at || new Date().toISOString();
        const topics = Array.isArray(repo.topics) ? repo.topics.filter(Boolean).map(String) : [];
        const language = repo.language ? [String(repo.language)] : [];

        const licenseId = repo.license?.spdx_id && repo.license.spdx_id !== "NOASSERTION"
            ? String(repo.license.spdx_id)
            : "unknown";
        const licenseName = repo.license?.name ? String(repo.license.name) : undefined;

        const qualityWarnings: string[] = [];
        if (stars < 5) qualityWarnings.push("Low star count; may be low-signal");
        if (description.length < 80) qualityWarnings.push("Short description; relevance may be weaker");

        const lowSignalPatterns = [
            /\bawesome\b/i,
            /\bresources?\b/i,
            /\bcurated\b/i,
            /\blist\b/i,
            /\bcollection\b/i,
        ];
        const lowSignalText = `${fullName} ${description}`;
        const looksResourceList = lowSignalPatterns.some((rx) => rx.test(lowSignalText));
        if (looksResourceList) {
            qualityWarnings.push("Repository appears to be a resource/list collection; relevance may be indirect.");
        }

        const abstractLength = input.readmeText ? input.readmeText.length : description.length;
        const authorsPresent = !!owner;
        const datePresent = !!updatedAt;
        const contentDepth = Math.max(
            abstractLength,
            input.readmeText ? input.readmeText.length : description.length
        );

        const quality01 = estimateQualityScore({
            abstractLength,
            authorsPresent,
            datePresent,
            contentDepth,
        });
        let adjustedQuality01 = quality01;

        // Calibrate GitHub quality so resource-list repos don't dominate.
        // Keep penalty moderate; readme-rich/long-form repos still score well.
        if (looksResourceList) {
            adjustedQuality01 -= 0.14;
        }
        if (!input.readmeText && description.length < 140) {
            adjustedQuality01 -= 0.08;
        }
        if (stars < 50) {
            adjustedQuality01 -= 0.04;
        }
        adjustedQuality01 = Math.max(0.3, Math.min(1.0, adjustedQuality01));

        return {
            id: fullName,
            source: "github",
            name: fullName.split("/").pop() || fullName,
            description,
            ...(owner ? { authors: [owner] } : {}),
            downloads: forks * 10,
            likes: stars,
            stars,
            tags: topics,
            last_updated: updatedAt,
            task: "code",
            languages: language,
            domain: "research",
            splits: [],
            license: {
                id: licenseId,
                name: licenseName,
                category: "unknown",
                usage_restrictions: [],
                warnings: [],
            },
            quality_score: Math.round(adjustedQuality01 * 100),
            quality_warnings: qualityWarnings,
            download_url: String(repo.html_url || `https://github.com/${fullName}`),
            format: "GIT",
            total_examples: 1,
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
            has_readme: false,
            metadata_url: String(repo.html_url || `https://github.com/${fullName}`),
            ...(input.readmeText
                ? { webcore_content: this.truncate50k(input.readmeText), webcore_content_kind: "readme_text" as const }
                : {}),
        };
    }

    private truncate50k(text: string): string {
        return String(text || "").slice(0, 50_000);
    }

    private parseOwnerRepo(fullName: string): string | null {
        const trimmed = String(fullName || "").trim();
        if (trimmed.includes("/")) return trimmed;
        return null;
    }

    private async fetchReadme(repo: GitHubRepoItem): Promise<string | undefined> {
        const fullName = String(repo.full_name || repo.name || "").trim();
        const ownerRepo = this.parseOwnerRepo(fullName);
        if (!ownerRepo) return undefined;

        const [owner, name] = ownerRepo.split("/");

        const candidates: string[] = [];
        if (repo.default_branch) candidates.push(String(repo.default_branch));
        candidates.push("main", "master");
        const uniq = Array.from(new Set(candidates.filter(Boolean)));

        const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
        const headers: Record<string, string> = {
            "User-Agent": "vesper/2.0 (phase1-github-readme)",
            "Accept": "text/plain",
        };
        if (token) headers["Authorization"] = `Bearer ${token}`;

        for (const branch of uniq) {
            const url = `https://raw.githubusercontent.com/${owner}/${name}/${branch}/README.md`;
            const res = await fetch(url, { headers }).catch(() => null);
            if (!res) continue;
            if (res.status === 404) continue;
            if (res.status === 429 || res.status === 403) {
                this.breaker.onFailure();
                throw new Error(`GitHub README fetch failed with status ${res.status}`);
            }
            if (!res.ok) continue;
            return await res.text();
        }

        return undefined;
    }
}
