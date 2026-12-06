import sys
import json
import argparse
import tempfile
import os
from typing import Dict, Any, List

try:
    import openml
except ImportError:
    openml = None

def _ensure_openml() -> Dict[str, Any]:
    if openml is None:
        return {"ok": False, "error": "openml package is not installed. Run 'pip install openml'"}
    return {"ok": True}

def _dataset_to_dict(ds: Dict[str, Any]) -> Dict[str, Any]:
    # OpenML dataset dict from list_datasets
    did = ds.get("did", "")
    name = ds.get("name", f"dataset_{did}")
    version = ds.get("version", "1")
    status = ds.get("status", "active")
    format = ds.get("format", "unknown")
    
    # Map to Vesper DatasetMetadata format
    return {
        "id": f"openml:{did}",
        "name": name,
        "source": "openml",
        "description": f"OpenML Dataset {name} (ID: {did}, Version: {version}, Format: {format}, Status: {status})",
        "author": "OpenML Community",
        "license": "Public",
        "tags": ["openml", format.lower()],
        "downloads": ds.get("NumberOfDownloads", 0),
        "likes": ds.get("NumberOfLikes", 0),
        "created_at": ds.get("upload_date", ""),
        "updated_at": ds.get("upload_date", ""),
        "size_bytes": 0, # Not always available in list
        "quality_score": 0.8, # Default good score for OpenML
        "domain": "machine_learning",
        "is_gated": False,
        "is_nsfw": False,
        "description_length": 100,
        "has_readme": False,
    }

def discover(query: str, limit: int = 20) -> Dict[str, Any]:
    check = _ensure_openml()
    if not check.get("ok"):
        return check

    try:
        # OpenML list_datasets doesn't have a direct text search in the python API easily exposed without downloading all.
        # But we can filter by tag or just get a list and filter locally if needed, or use the REST API directly.
        # Actually, openml.datasets.list_datasets() returns a dict of datasets.
        # We can fetch a larger batch and filter by name/keyword.
        
        # Fetching a batch of datasets
        datasets = openml.datasets.list_datasets(output_format='dataframe')
        
        if query:
            # Simple case-insensitive search in name
            mask = datasets['name'].str.contains(query, case=False, na=False)
            filtered = datasets[mask]
        else:
            filtered = datasets
            
        # Sort by NumberOfDownloads if available, else just take top
        if 'NumberOfDownloads' in filtered.columns:
            filtered = filtered.sort_values('NumberOfDownloads', ascending=False)
            
        top_k = filtered.head(limit)
        
        # Convert to list of dicts
        records = top_k.to_dict(orient='records')
        items = [_dataset_to_dict(r) for r in records]
        
        return {"ok": True, "results": items, "count": len(items)}
    except Exception as e:
        return {"ok": False, "error": f"OpenML discover failed: {str(e)}"}

def download(dataset_ref: str, target_dir: str) -> Dict[str, Any]:
    check = _ensure_openml()
    if not check.get("ok"):
        return check

    try:
        # dataset_ref is expected to be "openml:ID"
        if dataset_ref.startswith("openml:"):
            did_str = dataset_ref.split(":")[1]
        else:
            did_str = dataset_ref
            
        did = int(did_str)
        
        if not target_dir:
            target_dir = tempfile.mkdtemp(prefix="vesper_openml_")
            
        os.makedirs(target_dir, exist_ok=True)
        
        # Get the dataset
        dataset = openml.datasets.get_dataset(did, download_data=True, download_qualities=False, download_features_meta_data=False)
        
        # Get the pandas dataframe
        X, y, categorical_indicator, attribute_names = dataset.get_data(
            dataset_format="dataframe"
        )
        
        # If there's a target column (y), we might want to join it back if it was separated
        # get_data() can return X and y separately if target is specified, but usually X contains everything if target=None
        # Let's just get everything
        df, _, _, _ = dataset.get_data(target=None, dataset_format="dataframe")
        
        # Save to parquet in the target directory
        safe_name = "".join([c if c.isalnum() else "_" for c in dataset.name])
        file_path = os.path.join(target_dir, f"{safe_name}_{did}.parquet")
        
        df.to_parquet(file_path, index=False)
        
        return {
            "ok": True, 
            "local_path": file_path, 
            "target_dir": target_dir
        }
    except Exception as e:
        return {"ok": False, "error": f"OpenML download failed: {str(e)}"}

def main():
    parser = argparse.ArgumentParser(description="Vesper OpenML Engine")
    parser.add_argument("action", choices=["discover", "download"])
    parser.add_argument("arg1", help="Query for discover, Dataset ID for download")
    parser.add_argument("arg2", nargs="?", help="Limit for discover, Target Dir for download")

    args = parser.parse_args()

    if args.action == "discover":
        limit = int(args.arg2) if args.arg2 else 20
        result = discover(args.arg1, limit)
        print(json.dumps(result))
    elif args.action == "download":
        result = download(args.arg1, args.arg2)
        print(json.dumps(result))

if __name__ == "__main__":
    main()
