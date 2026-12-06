import sys
import json
import polars as pl
from text_pipeline import clean_text, normalize_text, reject_unknown

# --- Operations Library ---

def op_remove_duplicates(df, params):
    if params.get("normalize_text", False):
        text = params.get("text_column", "text")
        if text not in df.columns:
            raise ValueError(f"Text column '{text}' not found")
        df = df.with_columns(pl.col(text).map_elements(normalize_text, return_dtype=pl.String))
        params = {**params, "subset": [text]}
    subset = params.get("subset", None) # List of cols or None
    before = len(df)
    if subset:
        df = df.unique(subset=subset, keep="first", maintain_order=True)
    else:
        df = df.unique(keep="first", maintain_order=True)
    return df, {"rows_removed": before - len(df)}

def op_drop_columns(df, params):
    cols = params.get("columns", [])
    before = len(df.columns)
    missing = set(cols) - set(df.columns)
    if missing:
        raise ValueError(f"Columns not found: {sorted(missing)}")
    cols_to_drop = cols
    df = df.drop(cols_to_drop)
    return df, {"columns_dropped": len(cols_to_drop)}

def op_fill_missing(df, params):
    col = params["column"]
    method = params.get("method", "mean") # mean, median, mode, constant
    value = params.get("value", None)
    
    if col not in df.columns:
        return df, {"error": f"Column {col} not found"}

    affected = df[col].null_count()
    
    if method == "constant":
        df = df.with_columns(pl.col(col).fill_null(value))
    elif method == "mean":
        mean_val = df[col].mean()
        df = df.with_columns(pl.col(col).fill_null(mean_val))
    elif method == "mode":
        df = df.with_columns(pl.col(col).fill_null(df[col].mode().first()))
    elif method == "median":
        median_val = df[col].median()
        df = df.with_columns(pl.col(col).fill_null(median_val))
    
    return df, {"rows_imputed": affected}

def op_fix_types(df, params):
    col = params["column"]
    target_type = params["type"] # "int", "float", "string", "date"
    
    if col not in df.columns:
        return df, {"error": f"Column {col} not found"}

    try:
        if target_type == "int":
            df = df.with_columns(pl.col(col).cast(pl.Int64, strict=False))
        elif target_type == "float":
            df = df.with_columns(pl.col(col).cast(pl.Float64, strict=False))
        elif target_type == "string":
            df = df.with_columns(pl.col(col).cast(pl.Utf8))
        elif target_type == "date":
             df = df.with_columns(pl.col(col).str.to_date(strict=False))
        
        return df, {"status": "Converted"}
    except Exception as e:
        return df, {"error": str(e)}

def op_remove_outliers(df, params):
    col = params["column"]
    method = params.get("method", "iqr")
    threshold = params.get("threshold", 1.5)
    
    if col not in df.columns:
        return df, {"error": f"Column {col} not found"}

    before = len(df)
    
    if method == "iqr":
        q1 = df[col].quantile(0.25)
        q3 = df[col].quantile(0.75)
        iqr = q3 - q1
        lower = q1 - (threshold * iqr)
        upper = q3 + (threshold * iqr)
        
        df = df.filter((pl.col(col) >= lower) & (pl.col(col) <= upper))
    
    return df, {"rows_removed": before - len(df)}

def op_encode_categories(df, params):
    col = params["column"]
    method = params.get("method", "label") # label, onehot
    
    if col not in df.columns:
        return df, {"error": f"Column {col} not found"}

    if method == "label":
        # Polars dense_rank acts similar to label encoding
        df = df.with_columns(pl.col(col).rank("dense").alias(f"{col}_encoded"))
    elif method == "onehot":
        dummies = df[col].to_dummies()
        df = pl.concat([df, dummies], how="horizontal")
    
    return df, {"status": f"Encoded using {method}"}

# --- Registry ---

OPERATIONS = {
    "CleanText": clean_text,
    "NormalizeText": lambda df, params: clean_text(df, {**params, "deduplicate": False}),
    "RemoveDuplicates": op_remove_duplicates,
    "DropColumns": op_drop_columns,
    "FillMissing": op_fill_missing,
    "FixTypes": op_fix_types,
    "RemoveOutliers": op_remove_outliers,
    "EncodeCategories": op_encode_categories
}

def main():
    if len(sys.argv) < 3:
        print(json.dumps({"error": "Usage: cleaner.py <file_path> <operations_json>"}), file=sys.stderr)
        sys.exit(1)

    file_path = sys.argv[1]
    ops_json = sys.argv[2]
    
    try:
        operations = json.loads(ops_json)
        
        # Load Data
        file_path_lower = file_path.lower()
        if file_path_lower.endswith(".csv"):
            df = pl.read_csv(file_path)
        elif file_path_lower.endswith(".parquet"):
            df = pl.read_parquet(file_path)
        elif file_path_lower.endswith(".jsonl") or file_path_lower.endswith(".ndjson"):
            # Explicit NDJSON
            df = pl.read_ndjson(file_path)
        elif file_path_lower.endswith(".json"):
            # Ambiguous .json
            try:
                df = pl.read_json(file_path)
            except Exception:
                try:
                     df = pl.read_ndjson(file_path)
                except Exception as e:
                     raise ValueError(f"Failed to read JSON: {str(e)}")
        else:
            raise ValueError(f"Unsupported format: {file_path}")

        logs = []
        total_rows_affected = 0

        from text_pipeline import CLEAN_KEYS
        allowed_params = {
            "CleanText": CLEAN_KEYS, "NormalizeText": CLEAN_KEYS,
            "RemoveDuplicates": {"subset", "normalize_text", "text_column"},
            "DropColumns": {"columns"}, "FillMissing": {"column", "method", "value"},
            "FixTypes": {"column", "type"}, "RemoveOutliers": {"column", "method", "threshold"},
            "EncodeCategories": {"column", "method"}, "RenameTarget": {"old_name", "new_name"},
        }
        before_rows = len(df)
        report = []
        for op in operations:
            reject_unknown(op, {"type", "params", "reason"}, "operation")
            op_type = op["type"]
            if op_type not in allowed_params:
                raise ValueError(f"Unsupported cleaning operation: {op_type}")
            params = op.get("params", {})
            reject_unknown(params, allowed_params[op_type], op_type)
            enums = {"FillMissing": ("method", {"constant", "mean", "median", "mode"}), "FixTypes": ("type", {"int", "float", "string", "date"}), "RemoveOutliers": ("method", {"iqr"}), "EncodeCategories": ("method", {"label", "onehot"})}
            if op_type in enums:
                key, choices = enums[op_type]
                if key in params and params[key] not in choices:
                    raise ValueError(f"Unsupported {op_type}.{key}: {params[key]}")
            for key in ("column", "old_name"):
                if key in params and params[key] not in df.columns:
                    raise ValueError(f"Column '{params[key]}' not found")
            if op_type == "RenameTarget":
                df = df.rename({params["old_name"]: params.get("new_name", "target")})
                stats = {"columns_renamed": 1}
            else:
                df, stats = OPERATIONS[op_type](df, params)
            if "error" in stats:
                raise ValueError(stats["error"])
            report.append({"operation": op_type, **stats})
            logs.append(f"Executed {op_type}: {stats}")
        total_rows_affected = before_rows - len(df)

        # Save Result (overwrite or new file)
        # Save Result (overwrite or new file)
        output_format = sys.argv[3] if len(sys.argv) > 3 else None
        
        if not output_format:
            # Legacy logic: preserve CSV or default to parquet
            if file_path_lower.endswith(".csv"):
                output_format = "csv"
            else:
                output_format = "parquet"

        if output_format not in ("csv", "parquet"):
            raise ValueError(f"Unsupported output format: {output_format}")

        base_name = file_path.rsplit(".", 1)[0]
        if base_name.endswith("_cleaned"):
            base_name = base_name[:-8]
        if output_format == "csv":
            output_path = f"{base_name}_cleaned.csv"
            # Stringify ANY column that might not be CSV-safe (List, Struct, Object, etc.)
            for col in df.columns:
                dtype = df.schema[col]
                # Only keep simple types; stringify everything else for CSV
                is_simple = (
                    dtype.is_numeric() or 
                    dtype.is_temporal() or 
                    str(dtype).lower() in ["string", "utf8", "boolean", "bool"]
                )
                if not is_simple:
                    # Use a robust helper for clean JSON serialization
                    def safe_serialize(val):
                        try:
                            # Handle Polars nested types (convert to Python list/dict first)
                            if hasattr(val, "to_list"):
                                return json.dumps(val.to_list())
                            if hasattr(val, "to_dict"):
                                return json.dumps(val.to_dict())
                            return json.dumps(val)
                        except:
                            return str(val)
                    df = df.with_columns(pl.col(col).map_elements(safe_serialize, return_dtype=pl.Utf8))
            df.write_csv(output_path)
        else:
            output_path = f"{base_name}_cleaned.parquet"
            df.write_parquet(output_path)

        print(json.dumps({
            "success": True,
            "output_path": output_path,
            "rows_affected": total_rows_affected,
            "report": {"input_rows": before_rows, "output_rows": len(df), "removed_rows": total_rows_affected, "operations": report},
            "logs": logs
        }, default=str))

    except Exception as e:
        print(json.dumps({"success": False, "error": str(e)}, default=str))
        sys.exit(1)

if __name__ == "__main__":
    main()
