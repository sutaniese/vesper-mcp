import sys
import json
import argparse
import urllib.request
import urllib.parse
import os
from datetime import datetime

GITHUB_API_URL = "https://api.github.com/search/repositories"

def search_github(query: str, limit: int = 10):
    """
    Search GitHub for dataset repositories.
    """
    try:
        # Construct refined query:
        # User query + (topic:dataset OR topic:data)
        # We also filter for repositories with > 5 stars to ensure some relevance
        refined_query = f"{query} topic:dataset stars:>5"
        
        params = {
            "q": refined_query,
            "sort": "stars",
            "order": "desc",
            "per_page": limit
        }
        
        query_string = urllib.parse.urlencode(params)
        url = f"{GITHUB_API_URL}?{query_string}"
        
        req = urllib.request.Request(url)
        
        # Add User-Agent (Required by GitHub)
        req.add_header("User-Agent", "Vesper-Dataset-Search")
        
        # Add Authorization if token exists
        token = os.environ.get("GITHUB_TOKEN")
        if token:
            req.add_header("Authorization", f"token {token}")
        
        with urllib.request.urlopen(req) as response:
            data = json.load(response)
        
        items = data.get('items', [])
        results = []
        
        for item in items:
            # Map GitHub fields to Vesper schema
            # repo: owner/name
            repo_id = item.get("full_name")
            
            # Simple licensing map
            license_info = item.get("license") or {}
            license_key = license_info.get("key", "unknown")
            license_category = "safe" if license_key in ["mit", "apache-2.0", "cc0-1.0", "bsd-3-clause"] else "unknown"
            
            metadata = {
                "id": f"github:{repo_id}", 
                "source": "github",
                "name": item.get("name"),
                "description": item.get("description") or "No description provided.",
                "downloads": item.get("forks_count") * 10, # Proxy estimation
                "likes": item.get("stargazers_count"),
                "stars": item.get("stargazers_count"),
                "last_updated": item.get("updated_at"),
                "quality_score": min(100, 50 + (item.get("stargazers_count", 0))), # Rough heuristic
                "license": {
                    "id": license_key,
                    "name": license_info.get("name", "Unknown"),
                    "category": license_category,
                    "usage_restrictions": [],
                    "warnings": []
                },
                "tags": item.get("topics", []),
                "total_examples": 0, # Unknown without drilling deeper
                "is_safe_source": True, # GitHub is generally safe code, content varies
                "is_structured": False, # Often contains code + data
                "metadata_url": item.get("html_url"),
                "domain": "general"
            }
            
            results.append(metadata)
            
        return results

    except urllib.error.HTTPError as e:
        if e.code == 403:
            return {"error": "Rate limit exceeded. Set GITHUB_TOKEN environment variable."}
        return {"error": f"HTTP Error {e.code}: {e.reason}"}
    except Exception as e:
        return {"error": str(e)}

def main():
    parser = argparse.ArgumentParser(description="GitHub Adapter")
    parser.add_argument("--action", required=True, choices=["search"])
    parser.add_argument("--query", required=True)
    parser.add_argument("--limit", type=int, default=10)
    
    args = parser.parse_args()
    
    if args.action == "search":
        results = search_github(args.query, args.limit)
        print(json.dumps(results))

if __name__ == "__main__":
    main()
