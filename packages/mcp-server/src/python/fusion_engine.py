import sys
import json
import os
import hashlib
import subprocess
from typing import List, Optional, Union, Dict, Any

try:
    import polars as pl
    HAS_POLARS = True
except ImportError:
    HAS_POLARS = False


def _safe_suffix(source_path: str, idx: int) -> str:
    base = os.path.basename(source_path)
    base = os.path.splitext(base)[0].replace(" ", "_")
    if not base:
        base = f"source{idx+1}"
    return base


def _load_with_polars(path: str):
    ext = os.path.splitext(path)[1].lower()
    if ext == ".csv":
        return pl.read_csv(path)
    if ext in [".parquet", ".pq"]:
        return pl.read_parquet(path)
    if ext in [".feather", ".ftr", ".arrow", ".ipc"]:
        return pl.read_ipc(path)
    if ext in [".jsonl", ".ndjson"]:
        return pl.read_ndjson(path)
    if ext == ".json":
        try:
            return pl.read_json(path)
        except Exception:
            return pl.read_ndjson(path)
    raise ValueError(f"Unsupported source format: {ext} ({path})")


def _write_with_polars(df, output_path: str, fmt: str, compression: Optional[str]):
    fmt = fmt.lower()
    comp = compression
    if comp in ["none", "None", "uncompressed"]:
        comp = None

    if fmt == "csv":
        df.write_csv(output_path)
    elif fmt == "parquet":
        df.write_parquet(output_path, compression=(compression or "snappy"))
    elif fmt == "feather":
        ipc_comp = "lz4" if compression is None else compression
        if ipc_comp == "uncompressed":
            ipc_comp = None
        df.write_ipc(output_path, compression=ipc_comp)
    elif fmt in ["arrow", "ipc"]:
        df.write_ipc(output_path, compression=comp)
    elif fmt == "jsonl":
        df.write_ndjson(output_path)
    else:
        raise ValueError(f"Unsupported output format: {fmt}")


def _ensure_parent(path: str):
    parent = os.path.dirname(path)
    if parent and not os.path.exists(parent):
        os.makedirs(parent, exist_ok=True)


def _compute_null_ratio(df) -> float:
    if len(df) == 0 or len(df.columns) == 0:
        return 0.0
    nulls = 0
    for col in df.columns:
        nulls += int(df[col].null_count())
    total_cells = len(df) * len(df.columns)
    return (nulls / total_cells) * 100 if total_cells else 0.0


def _leakage_report(df, source_col: str = "_vesper_source", id_col: Optional[str] = None) -> Dict[str, Any]:
    report = {
        "leakage_detected": False,
        "leakage_count": 0,
        "id_column": id_col,
        "warnings": []
    }

    if source_col not in df.columns:
        report["warnings"].append("Source marker column missing; leakage check skipped.")
        return report

    if id_col and id_col in df.columns:
        overlap = (
            df.group_by(id_col)
            .agg(pl.col(source_col).n_unique().alias("source_count"))
            .filter(pl.col("source_count") > 1)
        )
        overlap_count = len(overlap)
        if overlap_count > 0:
            report["leakage_detected"] = True
            report["leakage_count"] = overlap_count
            report["warnings"].append(f"Found {overlap_count} IDs appearing across multiple sources")
    else:
        # Fallback: hash rows (excluding source marker) and check if same row appears in multiple sources
        compare_cols = [c for c in df.columns if c != source_col]
        if not compare_cols:
            return report

        row_sig = df.select(compare_cols).with_columns(
            pl.concat_str([pl.col(c).cast(pl.Utf8, strict=False) for c in compare_cols], separator="||").alias("_row_sig")
        )
        tmp = row_sig.with_columns(df[source_col]).select(["_row_sig", source_col])

        overlap = (
            tmp.group_by("_row_sig")
            .agg(pl.col(source_col).n_unique().alias("source_count"))
            .filter(pl.col("source_count") > 1)
        )
        overlap_count = len(overlap)
        if overlap_count > 0:
            report["leakage_detected"] = True
            report["leakage_count"] = overlap_count
            report["warnings"].append(f"Found {overlap_count} duplicate rows across multiple sources")

    return report


def _run_quality_engine(output_path: str) -> Dict[str, Any]:
    # Reuse existing quality engine script (same folder)
    try:
        script_dir = os.path.dirname(os.path.abspath(__file__))
        quality_script = os.path.join(script_dir, "quality_engine.py")
        cmd = [sys.executable, quality_script, output_path]
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=300)
        if proc.returncode != 0:
            return {"error": f"quality_engine failed: {proc.stderr.strip()}"}
        return json.loads(proc.stdout)
    except Exception as e:
        return {"error": str(e)}


def _concat_polars(dfs, source_names: List[str]):
    # Schema alignment by union columns
    all_cols = []
    col_set = set()
    for df in dfs:
        for col in df.columns:
            if col not in col_set:
                all_cols.append(col)
                col_set.add(col)
    if "_vesper_source" not in col_set:
        all_cols.append("_vesper_source")

    aligned = []
    for i, df in enumerate(dfs):
        tmp = df
        if "_vesper_source" not in tmp.columns:
            tmp = tmp.with_columns(pl.lit(source_names[i]).alias("_vesper_source"))
        missing = [c for c in all_cols if c not in tmp.columns]
        for m in missing:
            tmp = tmp.with_columns(pl.lit(None).alias(m))
        tmp = tmp.select(all_cols)
        aligned.append(tmp)

    return pl.concat(aligned, how="vertical_relaxed")


def _join_polars(dfs, source_names: List[str], join_on: List[str], how: str):
    if len(dfs) < 2:
        raise ValueError("Join strategy requires at least 2 sources")

    conflict_renames = []
    left = dfs[0]
    if "_vesper_source" not in left.columns:
        left = left.with_columns(pl.lit(source_names[0]).alias("_vesper_source"))

    for i in range(1, len(dfs)):
        right = dfs[i]
        if "_vesper_source" not in right.columns:
            right = right.with_columns(pl.lit(source_names[i]).alias("_vesper_source"))

        overlaps = [
            c for c in right.columns
            if c in left.columns and c not in join_on
        ]
        rename_map = {}
        suffix = _safe_suffix(source_names[i], i)
        for c in overlaps:
            new_name = f"{c}_{suffix}"
            rename_map[c] = new_name
            conflict_renames.append({"source": source_names[i], "from": c, "to": new_name})

        if rename_map:
            right = right.rename(rename_map)

        left = left.join(right, on=join_on, how=how, coalesce=True)

    return left, conflict_renames


def fuse_datasets(
    sources: List[Union[str, Any]],
    strategy: str = "concat",
    join_on: Optional[Union[str, List[str]]] = None,
    how: str = "inner",
    dedup: bool = True,
    run_quality_after: bool = True,
    leakage_check: bool = True,
    output_path: Optional[str] = None,
    output_format: str = "feather",
    compression: Optional[str] = "lz4",
    preview: bool = True,
    preview_rows: int = 500,
    id_column: Optional[str] = None,
    **kwargs,
):
    if not HAS_POLARS:
        return {"error": "Polars is required for dataset fusion. Install with: pip install polars"}

    if not sources or len(sources) < 2:
        return {"error": "Need at least 2 sources to fuse"}

    source_paths: List[str] = []
    source_names: List[str] = []

    for i, src in enumerate(sources):
        if isinstance(src, str):
            source_paths.append(src)
            source_names.append(src)
        elif isinstance(src, dict):
            p = src.get("path") or src.get("local_path")
            if not p:
                return {"error": f"Source {i} missing path"}
            source_paths.append(p)
            source_names.append(src.get("name") or p)
        else:
            return {"error": f"Unsupported source type at index {i}"}

    for p in source_paths:
        if not os.path.exists(p):
            return {"error": f"Source not found: {p}"}

    if output_path is None:
        ext_map = {
            "feather": ".feather",
            "parquet": ".parquet",
            "csv": ".csv",
            "jsonl": ".jsonl",
            "arrow": ".arrow",
            "ipc": ".arrow"
        }
        ext = ext_map.get(output_format, ".feather")
        output_path = os.path.abspath(f"fused_dataset{ext}")

    _ensure_parent(output_path)

    try:
        dfs = [_load_with_polars(p) for p in source_paths]
    except Exception as e:
        return {"error": f"Failed to load sources: {str(e)}"}

    rows_before = sum(len(df) for df in dfs)
    null_before = sum(_compute_null_ratio(df) for df in dfs) / len(dfs)

    strategy = (strategy or "concat").lower()
    how = (how or "inner").lower()
    conflict_renames = []

    try:
        if strategy == "concat":
            fused = _concat_polars(dfs, source_names)
        elif strategy == "join":
            if not join_on:
                return {"error": "join_on is required when strategy='join'"}
            join_keys = [join_on] if isinstance(join_on, str) else list(join_on)
            for key in join_keys:
                for idx, df in enumerate(dfs):
                    if key not in df.columns:
                        return {"error": f"Join key '{key}' missing in source {source_paths[idx]}"}
            fused, conflict_renames = _join_polars(dfs, source_names, join_keys, how)
        else:
            return {"error": f"Unknown strategy: {strategy}. Use concat or join."}

        duplicates_removed = 0
        if dedup:
            before = len(fused)
            fused = fused.unique(maintain_order=True)
            duplicates_removed = before - len(fused)

        leakage = None
        if leakage_check:
            leakage = _leakage_report(fused, source_col="_vesper_source", id_col=id_column)

        _write_with_polars(fused, output_path, output_format, compression)

        preview_path = None
        if preview:
            preview_path = os.path.splitext(output_path)[0] + "_preview.csv"
            fused.head(min(preview_rows, len(fused))).write_csv(preview_path)

        quality_report = None
        if run_quality_after:
            quality_report = _run_quality_engine(output_path)

        rows_after = len(fused)
        null_after = _compute_null_ratio(fused)

        return {
            "success": True,
            "output_path": output_path,
            "preview_path": preview_path,
            "stats": {
                "sources_count": len(source_paths),
                "rows_before": rows_before,
                "rows_after": rows_after,
                "columns_after": len(fused.columns),
                "duplicates_removed": duplicates_removed,
                "null_ratio_before": round(null_before, 3),
                "null_ratio_after": round(null_after, 3),
                "null_delta": round(null_after - null_before, 3),
                "conflict_renames": conflict_renames,
            },
            "quality_report": quality_report,
            "leakage_report": leakage,
        }

    except Exception as e:
        return {"error": f"Fusion failed: {str(e)}"}


def main():
    if len(sys.argv) < 3:
        print(json.dumps({
            "error": "Usage: fusion_engine.py <sources_json> <output_path> [config_json]"
        }))
        sys.exit(1)

    try:
        sources = json.loads(sys.argv[1])
        output_path = sys.argv[2]
        config = {}
        if len(sys.argv) > 3:
            config = json.loads(sys.argv[3])

        result = fuse_datasets(
            sources=sources,
            output_path=output_path,
            strategy=config.get("strategy", "concat"),
            join_on=config.get("join_on"),
            how=config.get("how", "inner"),
            dedup=config.get("dedup", True),
            run_quality_after=config.get("run_quality_after", True),
            leakage_check=config.get("leakage_check", True),
            output_format=config.get("output_format", "feather"),
            compression=config.get("compression", "lz4"),
            preview=config.get("preview", True),
            preview_rows=config.get("preview_rows", 500),
            id_column=config.get("id_column"),
        )

        print(json.dumps(result))
    except Exception as e:
        print(json.dumps({"error": str(e)}))
        sys.exit(1)


if __name__ == "__main__":
    main()
