import { FusionConfig } from "./types.js";
import * as crypto from "crypto";

export class Deduplicator {
    private seenHashes: Set<string> = new Set();
    private seenTexts: Map<string, string[]> = new Map(); // column -> tokens[]

    constructor(private config: FusionConfig) { }

    /**
     * Checks if a record is an exact duplicate based on all columns.
     */
    isExactDuplicate(record: Record<string, any>): boolean {
        if (!this.config.dedupe_config.exact) return false;

        const hash = crypto
            .createHash("md5")
            .update(JSON.stringify(record))
            .digest("hex");

        if (this.seenHashes.has(hash)) {
            return true;
        }

        this.seenHashes.add(hash);
        return false;
    }

    /**
     * Checks if a record is a fuzzy duplicate based on configured columns.
     */
    isFuzzyDuplicate(record: Record<string, any>): boolean {
        if (!this.config.dedupe_config.fuzzy) return false;
        if (!this.config.dedupe_config.fuzzy_columns.length) return false;

        for (const col of this.config.dedupe_config.fuzzy_columns) {
            const text = String(record[col] || "");
            if (!text || text.length < 10) continue; // Skip short/empty tags

            const tokens = this.tokenize(text);
            if (this.isSimilar(col, tokens)) {
                return true;
            }

            // In a real implementation, we'd use a more efficient data structure (like LSH)
            // For now, we store tokens and compare (O(N^2) in worst case, use with caution)
            // But we'll keep it simple for this phase.
            // Actually, let's just store the tokens.
        }

        return false;
    }

    private tokenize(text: string): Set<string> {
        return new Set(text.toLowerCase().split(/\s+/).filter(t => t.length > 2));
    }

    private isSimilar(column: string, tokens: Set<string>): boolean {
        if (!this.seenTexts.has(column)) {
            this.seenTexts.set(column, []);
        }
        const stored = this.seenTexts.get(column)!;

        for (const existingSerialized of stored) {
            const existing = new Set(JSON.parse(existingSerialized));
            const intersection = new Set([...tokens].filter(t => existing.has(t)));
            const union = new Set([...tokens, ...existing]);
            const jaccard = intersection.size / union.size;

            if (jaccard >= this.config.dedupe_config.fuzzy_threshold) {
                return true;
            }
        }

        // Add to seen
        stored.push(JSON.stringify([...tokens]));
        return false;
    }
}
