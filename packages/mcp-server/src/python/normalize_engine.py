"""
Normalize any supported dataset file to parquet format.
Usage: normalize_engine.py <input_path> <output_path>
Outputs JSON: {"ok": true, "output_path": "...", "rows": N} or {"ok": false, "error": "..."}
"""
import sys
import json
import os

try:
    import polars as pl
except Exception:
    print(json.dumps({"ok": False, "error": "polars is required"}))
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
        # Try NDJSON
        if "\n" in raw and raw.split("\n")[0].strip().startswith("{"):
            return pl.read_ndjson(src)
        # Try wrapper object
        obj = json.loads(raw)
        if isinstance(obj, dict):
            for key in ("data", "rows", "items", "records", "results", "entries", "samples"):
                if key in obj and isinstance(obj[key], list):
                    return pl.DataFrame(obj[key])
            # Last resort - take first list value
            for v in obj.values():
                if isinstance(v, list) and len(v) > 0 and isinstance(v[0], dict):
                    return pl.DataFrame(v)
        return pl.read_json(src)
    if ext == ".txt":
        return pl.read_csv(src, infer_schema_length=10000)

    # Fallback: try csv
    return pl.read_csv(src, infer_schema_length=10000)


def normalize(input_path: str, output_path: str):
    df = _load(input_path)
    os.makedirs(os.path.dirname(output_path), exist_ok=True)
    df.write_parquet(output_path)
    return df.height


def main():
    if len(sys.argv) < 3:
        print(json.dumps({"ok": False, "error": "Usage: normalize_engine.py <input> <output>"}))
        sys.exit(1)

    input_path = sys.argv[1]
    output_path = sys.argv[2]

    if not os.path.exists(input_path):
        print(json.dumps({"ok": False, "error": f"File not found: {input_path}"}))
        sys.exit(1)

    try:
        rows = normalize(input_path, output_path)
        print(json.dumps({"ok": True, "output_path": output_path, "rows": rows}))
    except Exception as e:
        print(json.dumps({"ok": False, "error": str(e)}))
        sys.exit(1)


if __name__ == "__main__":
    main()
