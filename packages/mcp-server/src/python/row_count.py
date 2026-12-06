import sys
import json
import os

try:
    import polars as pl
except Exception:
    print(json.dumps({"ok": False, "error": "polars is required"}))
    sys.exit(1)


def count_rows(path: str) -> int:
    ext = os.path.splitext(path)[1].lower()

    if ext == ".csv":
        # Faster than full read for large csv
        return int(pl.scan_csv(path).select(pl.len()).collect().item())
    if ext in [".parquet", ".pq"]:
        return int(pl.scan_parquet(path).select(pl.len()).collect().item())
    if ext in [".feather", ".ftr", ".arrow", ".ipc"]:
        return int(pl.scan_ipc(path).select(pl.len()).collect().item())
    if ext in [".jsonl", ".ndjson"]:
        return int(pl.scan_ndjson(path).select(pl.len()).collect().item())
    if ext == ".json":
        # fallback to eager for plain JSON arrays
        try:
            return int(pl.read_json(path).height)
        except Exception:
            return int(pl.scan_ndjson(path).select(pl.len()).collect().item())

    # unknown extension fallback
    return int(pl.read_csv(path).height)


def main():
    if len(sys.argv) < 2:
        print(json.dumps({"ok": False, "error": "Usage: row_count.py <file_path>"}))
        sys.exit(1)

    p = sys.argv[1]
    if not os.path.exists(p):
        print(json.dumps({"ok": False, "error": f"File not found: {p}"}))
        sys.exit(1)

    try:
        rows = count_rows(p)
        print(json.dumps({"ok": True, "rows": rows}))
    except Exception as e:
        print(json.dumps({"ok": False, "error": str(e)}))
        sys.exit(1)


if __name__ == "__main__":
    main()
