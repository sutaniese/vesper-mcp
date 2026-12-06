import { DatasetMetadata } from "./types.js";

/**
 * Calculates a quality score from 0-100 based on metadata.
 */
export function calculateQualityScore(data: {
    downloads: number;
    likes: number;
    hasDescription: boolean;
    descriptionLength: number;
    hasTrainSplit: boolean;
    hasTestSplit: boolean;
    lastUpdated: string;
    licenseCategory: string;
}): number {
    let score = 0;

    // 1. Popularity (max 30)
    if (data.downloads > 10000) score += 30;
    else if (data.downloads > 1000) score += 20;
    else if (data.downloads > 100) score += 10;

    // 2. Structuredness (max 20)
    if (data.hasTrainSplit) score += 10;
    if (data.hasTestSplit) score += 10;

    // 3. Documentation (max 20)
    if (data.hasDescription) {
        if (data.descriptionLength > 1000) score += 20;
        else if (data.descriptionLength > 200) score += 10;
        else score += 5;
    }

    // 4. Recency (max 15)
    const lastUpdate = new Date(data.lastUpdated);
    const now = new Date();
    const diffDays = Math.floor((now.getTime() - lastUpdate.getTime()) / (1000 * 3600 * 24));

    if (diffDays < 180) score += 15; // 6 months
    else if (diffDays < 365) score += 10; // 1 year
    else if (diffDays < 730) score += 5; // 2 years

    // 5. License Clarity (max 10)
    if (data.licenseCategory === "safe") score += 10;
    else if (data.licenseCategory === "restricted") score += 5;

    // 6. Community (max 5)
    if (data.likes > 50) score += 5;
    else if (data.likes > 10) score += 2;

    return Math.min(100, score);
}

/**
 * Phase 1 Web Core quality estimator (document-first).
 *
 * Returns a score in the range [0.3, 1.0] (never 0) using weighted signals:
 * - abstract length (text richness)
 * - authors presence (provenance)
 * - date presence (freshness / completeness)
 * - content depth (optional full text / README length)
 */
export function estimateQualityScore(input: {
    abstractLength: number;
    authorsPresent: boolean;
    datePresent: boolean;
    contentDepth: number;
}): number {
    const abstractLen = Math.max(0, Number(input.abstractLength || 0));
    const contentDepth = Math.max(0, Number(input.contentDepth || 0));

    // Logistic-ish squashing: near-1 once abstract is moderately long.
    const abstractScore = 1 / (1 + Math.exp(-(abstractLen - 200) / 120));
    const depthScore = 1 / (1 + Math.exp(-(contentDepth - 1200) / 500));

    const authorsScore = input.authorsPresent ? 1 : 0;
    const dateScore = input.datePresent ? 1 : 0;

    // Base is intentionally high so that for complete records the score clusters near 1.0.
    const base = 0.3;
    const score =
        base +
        0.25 * abstractScore +
        0.25 * depthScore +
        0.1 * authorsScore +
        0.1 * dateScore;

    // Clamp to [0.3, 1.0]
    return Math.max(0.3, Math.min(1.0, score));
}
