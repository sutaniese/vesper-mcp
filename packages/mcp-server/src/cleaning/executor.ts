import { QualityAnalyzer } from "../quality/analyzer.js";
import { CleaningPlanner } from "./planner.js";
import { DataCleaner } from "./cleaner.js";
import { CleaningResult, CleaningPlan, CleaningFormat } from "./types.js";
import { QualityReport } from "../quality/types.js";

export interface PipelineResult {
    initial_quality: QualityReport;
    plan: CleaningPlan;
    cleaning_result: CleaningResult;
    final_output_path?: string;
}

export class PipelineExecutor {
    private analyzer: QualityAnalyzer;
    private planner: CleaningPlanner;
    private cleaner: DataCleaner;

    constructor(dataRoot: string = process.cwd(), buildDir?: string) {
        // Use buildDir for analyzer and cleaner (where Python scripts are), dataRoot for data operations
        this.analyzer = new QualityAnalyzer(undefined, buildDir || dataRoot);
        this.planner = new CleaningPlanner(undefined, buildDir || dataRoot);
        this.cleaner = new DataCleaner(buildDir || dataRoot);
    }

    /**
     * Run the full Auto-Cleaning Pipeline on a dataset file
     */
    async runPipeline(datasetId: string, filePath: string, outputFormat: CleaningFormat = "parquet", onProgress?: (msg: string) => void): Promise<PipelineResult> {
        // ... (logging setup)
        const log = (m: string) => {
            console.error(`[Pipeline] ${m}`);
            if (onProgress) onProgress(m);
        };

        log(`Analyzing quality for ${datasetId}...`);
        const qualityReport = await this.analyzer.analyze(filePath);

        // 2. Generate Plan
        log(`Generating cleaning plan...`);
        const plan = await this.planner.generatePlan(datasetId, qualityReport);
        const rules = plan.operations;

        // If no cleaning needed, we still might need format conversion
        const needsConversion = !filePath.toLowerCase().endsWith(`.${outputFormat}`);

        if (rules.length === 0 && !needsConversion) {
            log(`No cleaning or conversion needed.`);
            return {
                initial_quality: qualityReport,
                plan,
                cleaning_result: {
                    success: true,
                    rows_affected: 0,
                    columns_affected: 0,
                    logs: ["No operations generated."]
                }
            };
        }

        // 3. Execute Plan (includes conversion if requested)
        log(`Executing ${rules.length} operations (Format: ${outputFormat})...`);
        rules.forEach(op => console.error(`  - ${op.type}: ${op.reason}`));

        const cleaningResult = await this.cleaner.clean(filePath, rules, outputFormat);

        if (cleaningResult.success) {
            log(`Cleaning complete. Output: ${cleaningResult.output_path}`);
        } else {
            log(`Cleaning failed: ${cleaningResult.error}`);
        }

        return {
            initial_quality: qualityReport,
            plan,
            cleaning_result: cleaningResult,
            final_output_path: cleaningResult.output_path
        };
    }
}
