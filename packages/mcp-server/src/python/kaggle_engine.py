import sys
import os
import json
import tempfile
from typing import Dict, Any, List
from config import get_all

try:
    from kaggle.api.kaggle_api_extended import KaggleApi
    HAS_KAGGLE = True
except Exception:
    HAS_KAGGLE = False


IMAGE_EXTENSIONS = {
    ".jpg",
    ".jpeg",
    ".png",
    ".webp",
    ".bmp",
    ".gif",
    ".tiff",
    ".tif",
    ".svg",
}


def _ensure_auth() -> Dict[str, Any]:
    if not HAS_KAGGLE:
        return {
            "ok": False,
            "error": "kaggle package not installed. Install with: pip install kaggle",
        }

    # Priority:
    # 1) secure local store (keyring or ~/.vesper/config.toml)
    # 2) existing env vars
    # 3) ~/.kaggle/kaggle.json handled by KaggleApi.authenticate()
    keys = get_all()
    if keys.get("kaggle_username") and keys.get("kaggle_key"):
        os.environ["KAGGLE_USERNAME"] = keys["kaggle_username"]
        os.environ["KAGGLE_KEY"] = keys["kaggle_key"]

    api = KaggleApi()
    try:
        api.authenticate()
    except Exception as e:
        return {
            "ok": False,
            "error": "Kaggle requires API key — run 'vespermcp config keys' (30 seconds) or provide ~/.kaggle/kaggle.json",
            "details": str(e),
        }

    return {"ok": True, "api": api}


def _dataset_to_dict(ds) -> Dict[str, Any]:
    # kaggle API object fields differ by version; use getattr defensively
    ref = getattr(ds, "ref", None) or getattr(ds, "datasetRef", None) or ""
    title = getattr(ds, "title", None) or ref
    subtitle = getattr(ds, "subtitle", None) or ""
    owner = getattr(ds, "creatorName", None) or getattr(ds, "ownerName", None) or ""
    votes = int(getattr(ds, "voteCount", 0) or 0)
    downloads = int(getattr(ds, "downloadCount", 0) or 0)
    size = int(getattr(ds, "totalBytes", 0) or 0)
    last_updated = str(getattr(ds, "lastUpdated", ""))
    tags = []
    raw_tags = getattr(ds, "tags", None)
    if raw_tags:
        for t in raw_tags:
            tags.append(getattr(t, "name", str(t)))

    return {
        "id": ref,
        "source": "kaggle",
        "name": title,
        "description": subtitle or title,
        "downloads": downloads,
        "likes": votes,
        "stars": 0,
        "tags": tags,
        "last_updated": last_updated,
        "task": "unknown",
        "domain": "unknown",
        "languages": [],
        "splits": [{"name": "data", "num_examples": 0, "size_bytes": size}],
        "license": {
            "id": "unknown",
            "name": "unknown",
            "category": "unknown",
            "usage_restrictions": [],
            "warnings": ["Kaggle license details may vary by dataset"],
        },
        "quality_score": 40,
        "quality_warnings": ["Review dataset card and competition rules before use"],
        "download_url": f"https://www.kaggle.com/datasets/{ref}",
        "format": None,
        "total_examples": 0,
        "total_size_bytes": size,
        "total_size_mb": round(size / (1024 * 1024), 2) if size else 0,
        "columns": [],
        "is_structured": False,
        "has_target_column": False,
        "is_safe_source": True,
        "has_personal_data": False,
        "is_paywalled": False,
        "is_scraped_web_data": False,
        "uses_https": True,
        "has_train_split": False,
        "has_test_split": False,
        "has_validation_split": False,
        "description_length": len(subtitle or title),
        "has_readme": True,
    }


def discover(query: str, limit: int = 20) -> Dict[str, Any]:
    auth = _ensure_auth()
    if not auth.get("ok"):
        return auth

    api: KaggleApi = auth["api"]
    try:
        desired = max(1, min(limit, 100))

        try:
            datasets = api.dataset_list(search=query, page_size=desired)
            items = [_dataset_to_dict(ds) for ds in datasets[:limit]]
            return {"ok": True, "results": items, "count": len(items)}
        except TypeError:
            pass

        collected = []
        page = 1
        while len(collected) < limit:
            page_items = api.dataset_list(search=query, page=page)
            if not page_items:
                break

            collected.extend(page_items)
            if len(page_items) < 20:
                break
            page += 1

        items = [_dataset_to_dict(ds) for ds in collected[:limit]]
        return {"ok": True, "results": items, "count": len(items)}
    except Exception as e:
        return {"ok": False, "error": f"Kaggle discover failed: {str(e)}"}


def _find_image_files(root: str) -> List[str]:
    image_files: List[str] = []
    for base, _, files in os.walk(root):
        for name in files:
            full = os.path.join(base, name)
            if os.path.splitext(name)[1].lower() in IMAGE_EXTENSIONS:
                image_files.append(full)
    image_files.sort()
    return image_files


def _infer_image_record(root: str, full_path: str, index: int) -> Dict[str, Any]:
    relative_path = os.path.relpath(full_path, root).replace("\\", "/")
    parent_dir = os.path.dirname(relative_path)
    parts = [part for part in parent_dir.split("/") if part and part != "."]

    split = None
    label = None
    if parts:
        first = parts[0].lower()
        if first in {"train", "test", "val", "valid", "validation"}:
            split = parts[0]
            if len(parts) > 1:
                label = parts[-1]
        else:
            label = parts[-1]

    record: Dict[str, Any] = {
        "id": index,
        "image_path": os.path.abspath(full_path),
        "relative_path": relative_path,
        "file_name": os.path.basename(full_path),
        "extension": os.path.splitext(full_path)[1].lower().lstrip("."),
    }
    if split:
        record["split"] = split
    if label:
        record["label"] = label
    return record


def _write_image_manifest(root: str, image_files: List[str]) -> str:
    manifest_path = os.path.join(root, "_vesper_image_manifest.jsonl")
    with open(manifest_path, "w", encoding="utf-8") as handle:
        for index, full_path in enumerate(image_files):
            handle.write(json.dumps(_infer_image_record(root, full_path, index), ensure_ascii=False) + "\n")
    return manifest_path


def _pick_best_file(root: str) -> Dict[str, Any]:
    candidates: List[str] = []
    for base, _, files in os.walk(root):
        for name in files:
            full = os.path.join(base, name)
            lower = name.lower()
            if lower.endswith((".parquet", ".csv", ".jsonl", ".json", ".feather", ".arrow")):
                candidates.append(full)

    if not candidates:
        image_files = _find_image_files(root)
        if image_files:
            manifest_path = _write_image_manifest(root, image_files)
            return {
                "local_path": manifest_path,
                "dataset_kind": "image-manifest",
                "image_count": len(image_files),
            }
        raise RuntimeError("No suitable data file found after download")

    # prioritize common tabular formats
    priorities = [".parquet", ".csv", ".jsonl", ".json", ".feather", ".arrow"]
    for ext in priorities:
        for c in candidates:
            if c.lower().endswith(ext):
                return {"local_path": c, "dataset_kind": "tabular", "image_count": 0}
    return {"local_path": candidates[0], "dataset_kind": "tabular", "image_count": 0}


def download(dataset_ref: str, target_dir: str) -> Dict[str, Any]:
    auth = _ensure_auth()
    if not auth.get("ok"):
        return auth

    api: KaggleApi = auth["api"]

    if not target_dir:
        target_dir = tempfile.mkdtemp(prefix="vesper_kaggle_")

    os.makedirs(target_dir, exist_ok=True)

    try:
        if "kaggle.com/datasets/" in dataset_ref:
            dataset_ref = dataset_ref.split("kaggle.com/datasets/")[1].lstrip("/")

        # unzip in place, remove zip for convenience
        api.dataset_download_files(dataset_ref, path=target_dir, unzip=True, quiet=True)
        artifact = _pick_best_file(target_dir)
        return {
            "ok": True,
            "dataset_id": dataset_ref,
            "target_dir": target_dir,
            "local_path": artifact["local_path"],
            "dataset_kind": artifact["dataset_kind"],
            "image_count": artifact.get("image_count", 0),
        }
    except Exception as e:
        msg = str(e)
        if "401" in msg or "Unauthorized" in msg:
            return {"ok": False, "error": "Invalid Kaggle credentials (401). Run 'vespermcp config kaggle' again."}
        if "429" in msg or "Too Many Requests" in msg:
            return {"ok": False, "error": "Kaggle rate limit reached. Please retry later."}
        return {"ok": False, "error": f"Kaggle download failed: {msg}"}


def main():
    if len(sys.argv) < 2:
        print(json.dumps({"ok": False, "error": "Usage: kaggle_engine.py <discover|download> ..."}))
        sys.exit(1)

    command = sys.argv[1]

    if command == "discover":
        if len(sys.argv) < 3:
            print(json.dumps({"ok": False, "error": "Usage: kaggle_engine.py discover <query> [limit]"}))
            sys.exit(1)
        query = sys.argv[2]
        limit = int(sys.argv[3]) if len(sys.argv) > 3 else 20
        print(json.dumps(discover(query, limit)))
        return

    if command == "download":
        if len(sys.argv) < 3:
            print(json.dumps({"ok": False, "error": "Usage: kaggle_engine.py download <dataset_ref> [target_dir]"}))
            sys.exit(1)
        dataset_ref = sys.argv[2]
        target_dir = sys.argv[3] if len(sys.argv) > 3 else ""
        print(json.dumps(download(dataset_ref, target_dir)))
        return

    print(json.dumps({"ok": False, "error": f"Unknown command: {command}"}))
    sys.exit(1)


if __name__ == "__main__":
    main()
