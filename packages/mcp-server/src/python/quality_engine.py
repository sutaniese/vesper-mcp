import sys
import json
import polars as pl
import numpy as np

def analyze_column(df, col_name, dtype):
    stats = {
        "name": col_name,
        "type": str(dtype),
        "inferred_type": str(dtype), # Default to actual
        "missing_count": 0,
        "missing_percentage": 0.0,
        "unique_count": 0,
        "is_constant": False,
        "is_mixed_type": False
    }

    try:
        col = df[col_name]
        null_count = col.null_count()
        row_count = len(col)
        
        stats["missing_count"] = null_count
        stats["missing_percentage"] = (null_count / row_count) * 100 if row_count > 0 else 0
        stats["unique_count"] = col.n_unique()
        stats["is_constant"] = stats["unique_count"] <= 1 and row_count > 0

        # Schema Inference & Validation
        is_string = dtype == pl.Utf8 or dtype == pl.Object
        
        if is_string and row_count > 0:
            # Try inferring Numeric
            # Check if majority can be cast to float
            try:
                # Use strict=False to turn non-numbers into nulls
                numeric_cast = col.str.strip_chars().cast(pl.Float64, strict=False)
                numeric_nulls = numeric_cast.null_count()
                
                # If valid numbers are significantly more than original nulls, it might be numeric
                valid_numbers = row_count - numeric_nulls
                original_valid = row_count - null_count
                
                if valid_numbers > 0 and (valid_numbers / original_valid) > 0.9:
                    stats["inferred_type"] = "Numeric (Stored as String)"
                
                # Mixed type check: If valid numbers exist but plenty of strings too
                elif valid_numbers > 0 and (valid_numbers / original_valid) < 0.9:
                    stats["is_mixed_type"] = True
            except:
                pass

        # Numeric Analysis
        if dtype in [pl.Int64, pl.Int32, pl.Float64, pl.Float32] or stats["inferred_type"].startswith("Numeric"):
            clean_col = col
            if is_string:
                 # Cast for analysis if it was inferred
                 clean_col = col.str.strip_chars().cast(pl.Float64, strict=False)
            
            clean_col = clean_col.drop_nulls()
            
            if len(clean_col) > 0:
                stats["distribution"] = {
                    "min": float(clean_col.min()),
                    "max": float(clean_col.max()),
                    "mean": float(clean_col.mean()),
                    "std": float(clean_col.std()) if len(clean_col) > 1 else 0,
                    "p25": float(clean_col.quantile(0.25)),
                    "p50": float(clean_col.median()),
                    "p75": float(clean_col.quantile(0.75))
                }

        # Categorical Analysis
        if dtype == pl.Utf8 or dtype == pl.Categorical:
            value_counts = col.value_counts(sort=True).head(5)
            # Handle different polars versions return structure for value_counts
            try:
                # Format: struct with name/counts or columns
                rows = value_counts.rows()
                top_values = {}
                for row in rows:
                    val = str(row[0]) if row[0] is not None else "null"
                    count = int(row[1])
                    top_values[val] = count
                stats["top_values"] = top_values
            except:
                pass

    except Exception as e:
        stats["error"] = str(e)

    return stats

def main():
    if len(sys.argv) < 2:
        print(json.dumps({"error": "No file path provided"}))
        sys.exit(1)

    file_path = sys.argv[1]
    
    try:
        # Robust file reading with extension detection
        file_path_lower = file_path.lower()
        if file_path_lower.endswith(".csv"):
            df = pl.read_csv(file_path, n_rows=10000)
        elif file_path_lower.endswith(".tsv"):
            df = pl.read_csv(file_path, separator="\t", n_rows=10000)
        elif file_path_lower.endswith(".txt"):
            sep = ","
            try:
                with open(file_path, "r", encoding="utf-8", errors="ignore") as fh:
                    first_line = fh.readline()
                    if "\t" in first_line:
                        sep = "\t"
            except Exception:
                sep = ","
            df = pl.read_csv(file_path, separator=sep, n_rows=10000)
        elif file_path_lower.endswith(".parquet"):
            try:
                # Try scanning first (faster for large files)
                df = pl.scan_parquet(file_path).limit(10000).collect()
            except:
                df = pl.read_parquet(file_path)
                if len(df) > 10000: df = df.head(10000)
        elif file_path_lower.endswith(".jsonl") or file_path_lower.endswith(".ndjson"):
            # Explicit NDJSON
            df = pl.scan_ndjson(file_path).limit(10000).collect()
        elif file_path_lower.endswith(".json"):
            # Ambiguous .json: Try standard JSON first, then NDJSON fallback
            try:
                # read_json reads standard JSON array [{}, {}]
                df = pl.read_json(file_path)
                if len(df) > 10000: df = df.head(10000)
            except Exception:
                try:
                     # Fallback to NDJSON (common for large datasets mislabeled as .json)
                     df = pl.scan_ndjson(file_path).limit(10000).collect()
                except Exception as e:
                     print(json.dumps({"error": f"Failed to read JSON: {str(e)}"}))
                     sys.exit(1)
        else:
            print(json.dumps({"error": f"Unsupported file extension: {file_path}"}))
            sys.exit(1)

        row_count = len(df)
        column_count = len(df.columns)
        
        # Duplicate detection (exact)
        # NOTE: Some Polars versions can panic on is_duplicated() for nested/null rows.
        # Use a Python fallback that is slower but robust for the 10k sampled rows.
        duplicate_count = 0
        try:
            seen = set()
            for row in df.to_dicts():
                row_key = json.dumps(row, sort_keys=True, default=str)
                if row_key in seen:
                    duplicate_count += 1
                else:
                    seen.add(row_key)
        except Exception:
            duplicate_count = 0
        
        columns_stats = []
        text_cols = []
        for col in df.columns:
            stats = analyze_column(df, col, df.schema[col])
            columns_stats.append(stats)
            # Check for String type (Polars can return 'String' or 'Utf8' depending on version)
            dtype_str = stats["type"]
            if ("String" in dtype_str or "Utf8" in dtype_str) and stats["unique_count"] > 1:
                text_cols.append(col)

        report = {
            "row_count": row_count,
            "column_count": column_count,
            "duplicate_rows": int(duplicate_count),
            "duplicate_percentage": (duplicate_count / row_count * 100) if row_count > 0 else 0,
            "columns": columns_stats,
            "warnings": [],
            "schema_warnings": [],
            "overall_score": 100 
        }

        # Integrity Check 1: Text Duplicates (Fuzzyish Proxy)
        # If duplicated rows are 0, check if main text content is duplicated
        if duplicate_count == 0 and len(text_cols) > 0:
            # Pick longest text column as likely "content"
            # In real impl, we'd use heuristics. For now, first text col.
            target_col = text_cols[0]
            try:
                text_dupes = df.select(pl.col(target_col)).is_duplicated().sum()
                if text_dupes > 0:
                    report["text_duplicates"] = int(text_dupes)
                    if text_dupes > (row_count * 0.2):
                        report["warnings"].append(f"High text duplication in '{target_col}' ({text_dupes} rows)")
            except Exception:
                # Skip text duplicate warning if backend cannot compute duplicates for this dtype
                pass

        # Integrity Check 2: Contamination / Leakage (Basic)
        # (Skipping correlation for now)

        report["class_imbalance_warnings"] = []
        report["pii_warnings"] = []
        
        # PII Patterns (Regex)
        import re
        pii_patterns = {
            "Email": r'[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}',
            "Phone": r'\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}', # Basic US-ish pattern
            "SSN": r'\d{3}-\d{2}-\d{4}',
            "IPv4": r'\b(?:\d{1,3}\.){3}\d{1,3}\b'
        }

        # Bias & PII Analysis
        for col_name, stats in zip(df.columns, columns_stats):
            # Class Imbalance
            if stats["unique_count"] > 1 and stats["unique_count"] < 50:
                 try:
                     col = df[col_name]
                     top_val_count = col.value_counts().sort("count", descending=True).row(0)[1]
                     total = len(col)
                     if total > 0:
                         ratio = top_val_count / total
                         if ratio > 0.9:
                             report["class_imbalance_warnings"].append(f"Severe imbalance in '{col_name}': Top class is {(ratio*100):.1f}% of data")
                 except:
                     pass
            
            # PII Detection (on Text Columns only)
            if ("String" in stats["type"] or "Utf8" in stats["type"]):
                try:
                    # Sample for performance (check first 1000 non-null values)
                    sample_text = df[col_name].drop_nulls().head(1000).to_list()
                    # Join a subset to regex against (faster than row-by-row for simple checks)
                    combined_text = " ".join([str(x) for x in sample_text])
                    
                    for pii_type, pattern in pii_patterns.items():
                        if re.search(pattern, combined_text):
                            # Ensure we don't flag column names like "email_address" but actual content
                            # Double check with a strict count if trigger found
                            matches = len(re.findall(pattern, combined_text))
                            if matches > 0:
                                report["pii_warnings"].append(f"Potential {pii_type} detected in column '{col_name}' ({matches} matches in sample)")
                except:
                    pass

        # Basic warnings
        if report["duplicate_percentage"] > 10:
            report["warnings"].append("High duplication rate (>10%)")
        if row_count < 50:
            report["warnings"].append("Dataset is very small (<50 rows)")

        # Schema warnings
        for col in columns_stats:
            if "Numeric" in col.get("inferred_type", "") and "Utf8" in col.get("type", ""):
                 report["schema_warnings"].append(f"Column '{col['name']}' looks Numeric but is stored as String")
            if col.get("is_mixed_type"):
                 report["schema_warnings"].append(f"Column '{col['name']}' likely contains mixed types (numbers and strings)")

        print(json.dumps(report))

    except Exception as e:
        print(json.dumps({"error": f"Analysis failed: {str(e)}"}))
        sys.exit(1)

if __name__ == "__main__":
    main()
