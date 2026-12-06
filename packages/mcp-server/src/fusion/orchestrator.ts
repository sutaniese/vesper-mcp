import { DatasetMetadata } from "../metadata/types.js";
import { FusionConfig, FusionResult, FusionStats } from "./types.js";
import { SchemaAligner } from "./aligner.js";
import { LabelHarmonizer } from "./harmonizer.js";
import { Deduplicator } from "./deduplicator.js";

export class FusionOrchestrator {
    private aligner: SchemaAligner;
    private harmonizer: LabelHarmonizer;
    private deduplicator: Deduplicator;

    constructor(private config: FusionConfig) {
        this.aligner = new SchemaAligner(config);
        this.harmonizer = new LabelHarmonizer(config);
        this.deduplicator = new Deduplicator(config);
    }

    /**
     * Fuses multiple datasets into one.
     * @param datasets Metadata of datasets to fuse
     * @param dataRecords Actual records from all datasets (flattened)
     */
    async fuse(
        datasets: DatasetMetadata[],
        dataRecords: { datasetId: string; record: Record<string, any> }[]
    ): Promise<FusionResult> {
        const stats: FusionStats = {
            total_input_rows: dataRecords.length,
            total_output_rows: 0,
            duplicates_removed: 0,
            fuzzy_duplicates_removed: 0,
            schema_overlaps: [],
            label_distribution: {}
        };

        const warnings: string[] = [];
        const alignmentMap = this.aligner.align(datasets);

        // Find canonical columns common to at least one dataset (in this simple version)
        const allCanonicalCols = new Set<string>();
        for (const dsId in alignmentMap) {
            for (const canonical of Object.values(alignmentMap[dsId])) {
                allCanonicalCols.add(canonical);
            }
        }
        stats.schema_overlaps = Array.from(allCanonicalCols);

        const fusedData: Record<string, any>[] = [];

        for (const { datasetId, record } of dataRecords) {
            const alignedRecord: Record<string, any> = {};
            const colMap = alignmentMap[datasetId];

            if (!colMap) {
                warnings.push(`No alignment found for dataset ${datasetId}`);
                continue;
            }

            // 1. Align columns
            for (const [sourceCol, val] of Object.entries(record)) {
                const canonical = colMap[sourceCol];
                if (canonical) {
                    alignedRecord[canonical] = val;
                }
            }

            // 2. Harmonize label
            if (this.config.target_column && alignedRecord[this.config.target_column] !== undefined) {
                alignedRecord[this.config.target_column] = this.harmonizer.harmonize(alignedRecord[this.config.target_column]);
            }

            // 3. Deduplicate
            if (this.deduplicator.isExactDuplicate(alignedRecord)) {
                stats.duplicates_removed++;
                continue;
            }

            if (this.deduplicator.isFuzzyDuplicate(alignedRecord)) {
                stats.fuzzy_duplicates_removed++;
                continue;
            }

            // Update distribution ONLY for kept records
            if (this.config.target_column && alignedRecord[this.config.target_column] !== undefined) {
                const labelStr = String(alignedRecord[this.config.target_column]);
                stats.label_distribution[labelStr] = (stats.label_distribution[labelStr] || 0) + 1;
            }

            fusedData.push(alignedRecord);
        }

        stats.total_output_rows = fusedData.push(); // Wait, push returns new length
        stats.total_output_rows = fusedData.length;

        // Add balance warnings
        const balanceWarnings = this.harmonizer.checkBalance(stats.label_distribution);
        warnings.push(...balanceWarnings);

        return {
            success: true,
            output_path: "fused_dataset.json", // Placeholder
            stats,
            warnings
        };
    }
}
