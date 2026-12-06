import { FusionConfig } from "./types.js";

export class LabelHarmonizer {
    constructor(private config: FusionConfig) { }

    /**
     * Maps a raw label value to a unified canonical value.
     */
    harmonize(label: any): any {
        let harmonized = label;

        // 1. apply explicit mapping
        if (this.config.label_map && label in this.config.label_map) {
            harmonized = this.config.label_map[label];
        }

        // 2. apply multi-class to binary conversion
        if (this.config.multi_to_binary) {
            const { positive_classes, positive_label, negative_label } = this.config.multi_to_binary;
            const isPositive = positive_classes.some((pc: any) =>
                String(pc).toLowerCase() === String(harmonized).toLowerCase()
            );
            return isPositive ? positive_label : negative_label;
        }

        return harmonized;
    }

    /**
     * Checks if a label distribution is balanced enough (placeholder for quality scoring).
     */
    checkBalance(distribution: Record<string, number>): string[] {
        const warnings: string[] = [];
        const total = Object.values(distribution).reduce((a, b) => a + b, 0);
        if (total === 0) return warnings;

        for (const [label, count] of Object.entries(distribution)) {
            const pct = count / total;
            if (pct < 0.05) {
                warnings.push(`Extreme minority class detected: "${label}" (${(pct * 100).toFixed(1)}%)`);
            }
        }

        return warnings;
    }
}
