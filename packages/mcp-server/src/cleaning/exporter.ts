import { CleaningPlan, CleaningOperation } from "./types.js";

export class ScriptGenerator {

    /**
     * Generate a standalone Python script for the cleaning plan
     */
    generatePythonScript(plan: CleaningPlan, inputPath: string): string {
        const timestamp = new Date().toISOString().split('T')[0];

        let script = `"""
Vesper Auto-Cleaning Script
Generated: ${timestamp}
Dataset ID: ${plan.dataset_id}
"""

import polars as pl
import numpy as np

def clean_dataset(file_path):
    print(f"Loading {file_path}...")
    
    # Load Data
    if file_path.endswith(".csv"):
        df = pl.read_csv(file_path)
    elif file_path.endswith(".parquet"):
        df = pl.read_parquet(file_path)
    else:
        raise ValueError("Unsupported format")

    print(f"Initial shape: {df.shape}")

`;

        // Generate code for each operation
        plan.operations.forEach((op, index) => {
            script += `    # Step ${index + 1}: ${op.type}\n`;
            script += `    # Reason: ${op.reason}\n`;
            script += this.generateOpCode(op);
            script += `    print(f"After Step ${index + 1} (${op.type}): {df.shape}")\n\n`;
        });

        script += `    # Save Output
    output_path = file_path.replace(".csv", "_cleaned_repro.csv").replace(".parquet", "_cleaned_repro.parquet")
    if file_path.endswith(".csv"):
        df.write_csv(output_path)
    else:
        df.write_parquet(output_path)
        
    print(f"Done! Saved to {output_path}")

if __name__ == "__main__":
    # Default input path from generation time, can be overridden
    INPUT_PATH = r"${inputPath}"
    clean_dataset(INPUT_PATH)
`;
        return script;
    }

    private generateOpCode(op: CleaningOperation): string {
        const p = op.params;

        switch (op.type) {
            case "RemoveDuplicates":
                return `    df = df.unique()\n`;

            case "DropColumns":
                return `    cols_to_drop = ${JSON.stringify(p.columns)}\n    existing_cols = [c for c in cols_to_drop if c in df.columns]\n    if existing_cols:\n        df = df.drop(existing_cols)\n`;

            case "FillMissing":
                if (p.method === "constant") {
                    const val = typeof p.value === 'string' ? `"${p.value}"` : p.value;
                    return `    df = df.with_columns(pl.col("${p.column}").fill_null(${val}))\n`;
                } else if (p.method === "mean") {
                    return `    mean_val = df["${p.column}"].mean()\n    df = df.with_columns(pl.col("${p.column}").fill_null(mean_val))\n`;
                } else if (p.method === "median") {
                    return `    median_val = df["${p.column}"].median()\n    df = df.with_columns(pl.col("${p.column}").fill_null(median_val))\n`;
                }
                return `    # Unknown fill method for ${p.column}\n`;

            case "FixTypes":
                if (p.type === "float") return `    df = df.with_columns(pl.col("${p.column}").cast(pl.Float64, strict=False))\n`;
                if (p.type === "int") return `    df = df.with_columns(pl.col("${p.column}").cast(pl.Int64, strict=False))\n`;
                if (p.type === "string") return `    df = df.with_columns(pl.col("${p.column}").cast(pl.Utf8))\n`;
                return `    # Unknown type conversion for ${p.column}\n`;

            case "RemoveOutliers":
                // IQR implementation inline
                return `    q1 = df["${p.column}"].quantile(0.25)\n    q3 = df["${p.column}"].quantile(0.75)\n    iqr = q3 - q1\n    lower = q1 - (1.5 * iqr)\n    upper = q3 + (1.5 * iqr)\n    df = df.filter((pl.col("${p.column}") >= lower) & (pl.col("${p.column}") <= upper))\n`;

            default:
                return `    # Operation ${op.type} not fully supported in export yet\n`;
        }
    }
}
