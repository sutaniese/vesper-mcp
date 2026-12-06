"""
Convert a dataset file between formats (CSV, Parquet, JSON, JSONL).
Usage: convert_engine.py <input_path> <output_path>
Outputs JSON: {"ok": true, "output_path": "...", "rows": N, "columns": N} or {"ok": false, "error": "..."}
"""
import sys
import json
import os

try:
    import polars as pl
except Exception:
    print(json.dumps({"ok": False, "error": "polars is required. Install with: pip install polars"}))
    sys.exit(1)


def _load(src: str) -> pl.DataFrame:
    ext = os.path.splitext(src)[1].lower()
    if ext == ".csv":
        return pl.read_csv(src, infer_schema_length=10000)
    if ext in (".tsv", ".tab"):
        return pl.read_csv(src, separator="\t", infer_schema_length=10000)
    if ext in (".parquet", ".pq"):
        return pl.read_parquet(src)
    if ext in (".feather", ".ftr", ".arrow", ".ipc"):
        return pl.read_ipc(src)
    if ext in (".jsonl", ".ndjson"):
        return pl.read_ndjson(src)
    if ext == ".json":
        raw = open(src, "r", encoding="utf-8").read().strip()
        if raw.startswith("["):
            return pl.read_json(src)
        if "\n" in raw and raw.split("\n")[0].strip().startswith("{"):
            return pl.read_ndjson(src)
        obj = json.loads(raw)
        if isinstance(obj, dict):
            for key in ("data", "rows", "items", "records", "results", "entries", "samples"):
                if key in obj and isinstance(obj[key], list):
                    return pl.DataFrame(obj[key])
            for v in obj.values():
                if isinstance(v, list) and len(v) > 0 and isinstance(v[0], dict):
                    return pl.DataFrame(v)
        return pl.read_json(src)
    # Fallback: try csv
    return pl.read_csv(src, infer_schema_length=10000)


def _write(df: pl.DataFrame, dst: str) -> None:
    ext = os.path.splitext(dst)[1].lower()
    os.makedirs(os.path.dirname(dst) or ".", exist_ok=True)
    if ext in (".parquet", ".pq"):
        df.write_parquet(dst)
    elif ext == ".csv":
        df.write_csv(dst)
    elif ext == ".json":
        df.write_json(dst, row_oriented=True)
    elif ext in (".jsonl", ".ndjson"):
        df.write_ndjson(dst)
    else:
        raise ValueError(f"Unsupported output format: {ext}")


def main():
    if len(sys.argv) < 3:
        print(json.dumps({"ok": False, "error": "Usage: convert_engine.py <input> <output>"}))
        sys.exit(1)

    input_path = sys.argv[1]
    output_path = sys.argv[2]

    if not os.path.exists(input_path):
        print(json.dumps({"ok": False, "error": f"File not found: {input_path}"}))
        sys.exit(1)

    try:
        df = _load(input_path)
        _write(df, output_path)
        size_mb = round(os.path.getsize(output_path) / (1024 * 1024), 2)
        print(json.dumps({
            "ok": True,
            "output_path": output_path,
            "rows": df.height,
            "columns": df.width,
            "size_mb": size_mb,
        }))
    except Exception as e:
        print(json.dumps({"ok": False, "error": str(e)}))
        sys.exit(1)


if __name__ == "__main__":
    main()
