import { QualityReport, ColumnStats } from "../quality/types.js";
import { CleaningPlan, CleaningOperation, OperationType } from "./types.js";
import { RuleSet } from "./rules.js";
import { CacheService } from "../cache/service.js";
import { TargetDetector } from "../preparation/target-detector.js";
import path from "path";

export class CleaningPlanner {
    private targetDetector: TargetDetector;

    constructor(private cache?: CacheService, buildDir: string = process.cwd()) {
        this.targetDetector = new TargetDetector(buildDir);
    }

    /**
     * Generate a cleaning plan based on the quality report and optional custom rules
     */
    async generatePlan(datasetId: string, report: QualityReport, ruleSet?: RuleSet, targetInfo?: { target: string, confidence: number }): Promise<CleaningPlan> {
        if (this.cache) {
            const cached = await this.cache.getPlan(datasetId, { report, ruleSet });
            if (cached) {
                console.error(`[CleaningPlanner] Cache hit for ${datasetId}`);
                return cached;
            }
        }

        const ops: CleaningOperation[] = [];
        let estimatedRowsSaved = 0;
        let estimatedColsSaved = 0;

        // 1. Remove Duplicates (Global)
        if (report.duplicate_rows > 0) {
            ops.push({
                type: "RemoveDuplicates",
                params: {},
                reason: `Found ${report.duplicate_rows} exact duplicate rows`
            });
            estimatedRowsSaved += report.duplicate_rows;
        }

        // 2. Column-level operations
        for (const col of report.columns) {
            // A. Drop Empty / Useless Columns
            if (col.missing_percentage > 90 || col.is_constant) {
                ops.push({
                    type: "DropColumns",
                    params: { columns: [col.name] },
                    reason: col.is_constant ? "Column is constant (zero variance)" : `High missing values (${col.missing_percentage.toFixed(1)}%)`
                });
                estimatedColsSaved++;
                continue;
            }

            // B. Fix Types
            if (this.shouldFixType(col)) {
                const targetType = col.inferred_type.toLowerCase().includes("numeric") ? "float" : "string";
                ops.push({
                    type: "FixTypes",
                    params: { column: col.name, type: targetType },
                    reason: `Inferred type is ${col.inferred_type} but stored as ${col.type}`
                });
            }

            // C. Impute Missing Values
            if (col.missing_count > 0) {
                let method = "constant";
                let value: any = "unknown";

                if (col.inferred_type.includes("Numeric") || col.type.includes("Int") || col.type.includes("Float")) {
                    method = "median";
                    value = 0;
                } else {
                    method = "constant";
                    value = "missing";
                }

                ops.push({
                    type: "FillMissing",
                    params: { column: col.name, method, value },
                    reason: `${col.missing_count} missing values`
                });
            }
        }

        // 3. Target Unification
        if (targetInfo && targetInfo.target !== "target" && targetInfo.confidence > 0.7) {
            ops.push({
                type: "RenameTarget",
                params: { old_name: targetInfo.target, new_name: "target" },
                reason: `Detected target '${targetInfo.target}' with high confidence (${targetInfo.confidence.toFixed(2)})`
            });
            estimatedColsSaved++; // Logic fix: effectively "saving" a column by standardizing it
        }

        // 4. Apply Custom Rules
        if (ruleSet) {
            for (const rule of ruleSet.rules) {
                const targets = rule.condition.column === "*"
                    ? report.columns.map(c => c.name)
                    : [rule.condition.column];

                for (const targetCol of targets) {
                    const colStats = report.columns.find(c => c.name === targetCol);
                    if (!colStats) continue;

                    ops.push({
                        type: rule.action.type as OperationType,
                        params: { ...rule.action.params, column: targetCol },
                        reason: `Custom Rule: ${rule.name} - ${rule.description}`
                    });
                }
            }
        }

        const plan: CleaningPlan = {
            dataset_id: datasetId,
            operations: ops,
            estimated_impact: {
                rows_saved: estimatedRowsSaved,
                columns_saved: estimatedColsSaved,
                quality_score_improvement: 10 + (ops.length * 5)
            }
        };

        if (this.cache) {
            await this.cache.savePlan(datasetId, { report, ruleSet }, plan);
        }

        return plan;
    }

    async generateRules(datasetId: string, report: QualityReport, ruleSet?: RuleSet, targetInfo?: { target: string, confidence: number }): Promise<CleaningOperation[]> {
        const plan = await this.generatePlan(datasetId, report, ruleSet, targetInfo);
        return plan.operations;
    }

    private shouldFixType(col: ColumnStats): boolean {
        if (col.inferred_type && col.inferred_type.includes("Numeric") && (col.type.includes("String") || col.type.includes("Utf8"))) {
            return true;
        }
        return false;
    }

    private isNumeric(col: ColumnStats): boolean {
        const t = col.type.toLowerCase();
        return t.includes("int") || t.includes("float") || t.includes("numeric");
    }
}
