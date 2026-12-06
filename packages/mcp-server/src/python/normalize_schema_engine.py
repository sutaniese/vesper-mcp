"""
Normalize schema for semi-structured JSON/JSONL exports so they can be converted to Parquet safely.

Usage:
  normalize_schema_engine.py <input_path> <output_path> [options_json]

options_json (optional):
  {
    "flatten_metadata_json": true,
    "max_keys": 200,
    "extras_mode": "blob" | "drop"
  }

Outputs JSON:
  {"ok": true, "output_path": "...", "rows": N, "columns": M, "flattened_keys": K, "extras_mode": "..."}
or {"ok": false, "error": "..."}
"""

import sys
import json
import os
import re
from typing import Any, Dict, List, Tuple


def _safe_col(name: str) -> str:
    s = str(name or "").strip()
    s = re.sub(r"[^a-zA-Z0-9_]", "_", s)
    s = re.sub(r"_+", "_", s).strip("_")
    if not s:
        return "unknown"
    if len(s) > 64:
        s = s[:64]
    return s


def _coerce_cell(v: Any) -> Any:
    if v is None:
        return None
    if isinstance(v, (str, int, float, bool)):
        return v
    # Keep nested values as JSON strings so downstream Parquet has stable scalar columns.
    try:
        return json.dumps(v, ensure_ascii=False)
    except Exception:
        return str(v)


def _load_records(src: str) -> List[Dict[str, Any]]:
    ext = os.path.splitext(src)[1].lower()
    if ext in (".jsonl", ".ndjson"):
        rows: List[Dict[str, Any]] = []
        with open(src, "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                obj = json.loads(line)
                if isinstance(obj, dict):
                    rows.append(obj)
        return rows

    raw = open(src, "r", encoding="utf-8").read().strip()
    if not raw:
        return []
    obj = json.loads(raw)

    if isinstance(obj, list):
        return [r for r in obj if isinstance(r, dict)]
    if isinstance(obj, dict):
        for key in ("results", "rows", "items", "records", "data", "entries", "samples"):
            v = obj.get(key)
            if isinstance(v, list) and (len(v) == 0 or isinstance(v[0], dict)):
                return [r for r in v if isinstance(r, dict)]
        # Sometimes the dict itself is the record
        return [obj]

    return []


def _gather_flat_keys(records: List[Dict[str, Any]], max_keys: int) -> List[str]:
    keys: List[str] = []
    seen = set()
    for r in records:
        mj = r.get("metadata_json")
        if not isinstance(mj, dict):
            continue
        for k in mj.keys():
            col = f"metadata__{_safe_col(k)}"
            if col in seen:
                continue
            seen.add(col)
            keys.append(col)
            if len(keys) >= max_keys:
                return keys
    return keys


def _normalize_records(
    records: List[Dict[str, Any]],
    flat_keys: List[str],
    extras_mode: str,
) -> Tuple[List[Dict[str, Any]], int]:
    flat_set = set(flat_keys)
    extras_count = 0
    out: List[Dict[str, Any]] = []

    for r in records:
        base: Dict[str, Any] = {}
        # Keep top-level stable fields as-is.
        for k in (
            "source_type",
            "source_url",
            "content",
            "quality_score",
            "collected_at",
            "content_type",
        ):
            if k in r:
                base[k] = _coerce_cell(r.get(k))

        # Preserve source_chain as a JSON string (it is nested).
        if "source_chain" in r:
            base["source_chain"] = _coerce_cell(r.get("source_chain"))

        mj = r.get("metadata_json")
        extras: Dict[str, Any] = {}
        if isinstance(mj, dict):
            for k, v in mj.items():
                col = f"metadata__{_safe_col(k)}"
                if col in flat_set:
                    base[col] = _coerce_cell(v)
                else:
                    extras[k] = v

        # Fill missing flattened keys with nulls for uniform schema.
        for col in flat_keys:
            if col not in base:
                base[col] = None

        if extras:
            extras_count += 1
            if extras_mode == "blob":
                base["metadata_json_blob"] = _coerce_cell(extras)
            # extras_mode == "drop" => ignore
        else:
            if extras_mode == "blob":
                base["metadata_json_blob"] = None

        out.append(base)

    return out, extras_count


def main():
    if len(sys.argv) < 3:
        print(json.dumps({"ok": False, "error": "Usage: normalize_schema_engine.py <input> <output> [options_json]"}))
        sys.exit(1)

    input_path = sys.argv[1]
    output_path = sys.argv[2]
    options_raw = sys.argv[3] if len(sys.argv) >= 4 else "{}"

    if not os.path.exists(input_path):
        print(json.dumps({"ok": False, "error": f"File not found: {input_path}"}))
        sys.exit(1)

    try:
        options = json.loads(options_raw) if options_raw else {}
    except Exception:
        options = {}

    flatten_metadata_json = options.get("flatten_metadata_json", True) is True
    max_keys = int(options.get("max_keys", 200) or 200)
    max_keys = max(0, min(2000, max_keys))
    extras_mode = str(options.get("extras_mode", "blob") or "blob").lower()
    if extras_mode not in ("blob", "drop"):
        extras_mode = "blob"

    try:
        records = _load_records(input_path)
        if not records:
            os.makedirs(os.path.dirname(output_path) or ".", exist_ok=True)
            with open(output_path, "w", encoding="utf-8") as f:
                f.write("")
            print(json.dumps({"ok": True, "output_path": output_path, "rows": 0, "columns": 0, "flattened_keys": 0, "extras_mode": extras_mode}))
            return

        flat_keys: List[str] = []
        if flatten_metadata_json and max_keys > 0:
            flat_keys = _gather_flat_keys(records, max_keys)

        normalized, extras_rows = _normalize_records(records, flat_keys, extras_mode)

        ext = os.path.splitext(output_path)[1].lower()
        os.makedirs(os.path.dirname(output_path) or ".", exist_ok=True)
        if ext in (".jsonl", ".ndjson"):
            with open(output_path, "w", encoding="utf-8") as f:
                for r in normalized:
                    f.write(json.dumps(r, ensure_ascii=False) + "\n")
        elif ext == ".json":
            with open(output_path, "w", encoding="utf-8") as f:
                json.dump(normalized, f, ensure_ascii=False)
        else:
            raise ValueError(f"Unsupported output format: {ext}. Use .jsonl or .json")

        columns = len(normalized[0].keys()) if normalized else 0
        print(json.dumps({
            "ok": True,
            "output_path": output_path,
            "rows": len(normalized),
            "columns": columns,
            "flattened_keys": len(flat_keys),
            "extras_mode": extras_mode,
            "extras_rows": extras_rows,
        }))
    except Exception as e:
        print(json.dumps({"ok": False, "error": str(e)}))
        sys.exit(1)


if __name__ == "__main__":
    main()

