import sys
import json
import argparse
import tempfile
import os
import urllib.request
import urllib.error
import urllib.parse
from typing import Dict, Any, List

def _get_token() -> str:
    token = os.environ.get("DW_AUTH_TOKEN")
    if not token:
        raise ValueError("DW_AUTH_TOKEN environment variable is required for data.world")
    return token

def _dataset_to_dict(ds: Dict[str, Any]) -> Dict[str, Any]:
    owner_field = ds.get("owner", "")
    if isinstance(owner_field, dict):
        owner = owner_field.get("id") or owner_field.get("name") or ""
    else:
        owner = owner_field or ""

    id_str = ds.get("id", "")
    title = ds.get("title", "")

    if (not owner or not id_str) and isinstance(ds.get("resourceLink"), str):
        # Expected format includes /<owner>/<dataset-id>
        parts = ds["resourceLink"].strip("/").split("/")
        if len(parts) >= 2:
            owner = owner or parts[-2]
            id_str = id_str or parts[-1]

    if isinstance(id_str, str) and "/" in id_str and not owner:
        split_ref = id_str.split("/", 1)
        owner = split_ref[0]
        id_str = split_ref[1]

    if not owner and not id_str:
        owner = "unknown"
        id_str = "unknown"

    if not title:
        title = f"{owner}/{id_str}"
    
    return {
        "id": f"dataworld:{owner}/{id_str}",
        "name": title,
        "source": "dataworld",
        "description": ds.get("description", f"data.world dataset {title}"),
        "author": owner,
        "license": {
            "id": "Unknown",
            "category": "unknown",
            "commercial_use": None,
            "warnings": []
        },
        "tags": ds.get("tags", []) + ["dataworld"],
        "downloads": 0,
        "likes": 0,
        "created_at": ds.get("created", ""),
        "updated_at": ds.get("updated", ""),
        "size_bytes": 0,
        "quality_score": 0.8,
        "domain": "general",
        "is_gated": False,
        "is_nsfw": False,
        "description_length": len(ds.get("description", "")),
        "has_readme": False,
        "download_url": f"https://data.world/{owner}/{id_str}",
    }

def discover(query: str, limit: int = 20) -> Dict[str, Any]:
    try:
        token = _get_token()
        
        # data.world simple search API
        url = f"https://api.data.world/v0/search/resources?size={limit}"
        
        headers = {
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "Accept": "application/json"
        }
        
        # Search datasets and include community results to improve recall
        body = {
            "query": query,
            "category": ["dataset"],
            "includeCommunityResults": True,
        }
        
        req = urllib.request.Request(url, data=json.dumps(body).encode('utf-8'), headers=headers, method="POST")
        
        with urllib.request.urlopen(req) as response:
            data = json.loads(response.read().decode('utf-8'))
            
        records = data.get("records", [])

        # Fallback to advanced endpoint if simple search returns nothing
        if not records:
            adv_url = f"https://api.data.world/v0/search?size={limit}"
            adv_body = {
                "query": query,
                "category": ["dataset"],
            }
            adv_req = urllib.request.Request(
                adv_url,
                data=json.dumps(adv_body).encode("utf-8"),
                headers=headers,
                method="POST",
            )
            with urllib.request.urlopen(adv_req) as response:
                adv_data = json.loads(response.read().decode("utf-8"))
            records = adv_data.get("records", [])

        items = [_dataset_to_dict(r) for r in records]
        
        return {"ok": True, "results": items, "count": len(items)}
    except Exception as e:
        return {"ok": False, "error": f"data.world discover failed: {str(e)}"}

def download(dataset_ref: str, target_dir: str) -> Dict[str, Any]:
    try:
        token = _get_token()
        
        # dataset_ref is expected to be "dataworld:owner/id"
        if dataset_ref.startswith("dataworld:"):
            ref = dataset_ref.split(":", 1)[1]
        else:
            ref = dataset_ref
            
        parts = ref.split("/")
        if len(parts) != 2:
            return {"ok": False, "error": f"Invalid data.world dataset ID format. Expected owner/id, got {ref}"}
            
        owner, dataset_id = parts
        
        if not target_dir:
            target_dir = tempfile.mkdtemp(prefix="vesper_dataworld_")
            
        os.makedirs(target_dir, exist_ok=True)
        
        # First, get the dataset metadata to find the files
        url = f"https://api.data.world/v0/datasets/{owner}/{dataset_id}"
        headers = {
            "Authorization": f"Bearer {token}",
            "Accept": "application/json"
        }
        
        req = urllib.request.Request(url, headers=headers)
        with urllib.request.urlopen(req) as response:
            dataset_meta = json.loads(response.read().decode('utf-8'))
            
        files = dataset_meta.get("files", [])
        if not files:
            return {"ok": False, "error": "No files found in this dataset"}
            
        # Find the best file to download (prefer csv, parquet, jsonl)
        best_file = None
        for ext in [".parquet", ".csv", ".jsonl", ".json"]:
            for f in files:
                if f.get("name", "").lower().endswith(ext):
                    best_file = f
                    break
            if best_file:
                break
                
        if not best_file:
            best_file = files[0] # Just take the first one if no preferred format
            
        filename = best_file.get("name")
        
        # Download the file
        download_url = f"https://api.data.world/v0/file_download/{owner}/{dataset_id}/{urllib.parse.quote(filename)}"
        
        file_path = os.path.join(target_dir, filename)
        
        download_req = urllib.request.Request(download_url, headers=headers)
        with urllib.request.urlopen(download_req) as response, open(file_path, 'wb') as out_file:
            out_file.write(response.read())
            
        return {
            "ok": True, 
            "local_path": file_path, 
            "target_dir": target_dir
        }
    except Exception as e:
        return {"ok": False, "error": f"data.world download failed: {str(e)}"}

def main():
    parser = argparse.ArgumentParser(description="Vesper data.world Engine")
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
