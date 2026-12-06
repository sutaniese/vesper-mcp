import sys
import json
import argparse
import urllib.request
import urllib.parse
from datetime import datetime

# API Endpoint found in network inspection of UCI website
UCI_API_URL = "https://archive.ics.uci.edu/api/datasets/list"

def search_uci(query: str, limit: int = 10):
    """
    Search UCI datasets using their internal API.
    """
    try:
        # Fetch data dictionary from API
        # Only fetching first 100 to filter locally
        params = {
            "skip": 0,
            "take": 100,
            "sort": "desc",
            "orderBy": "NumHits",
            "search": query 
        }
        
        query_string = urllib.parse.urlencode(params)
        url = f"{UCI_API_URL}?{query_string}"
        
        req = urllib.request.Request(url)
        with urllib.request.urlopen(req) as response:
            data = json.load(response)
        
        datasets = data.get('data', [])
        if not datasets:
            datasets = []

        results = []
        count = 0
        
        # We trust the API search mostly, but can do extra filtering if needed
        # The API "search" param is supported
        
        for ds in datasets:
            # Normalize to Vesper schema
            # API fields: id, name, abstract, numHits, area, task, dateDonated
            
            metadata = {
                "id": f"uci:{ds.get('id')}", 
                "source": "uci",
                "name": ds.get('name'),
                "description": ds.get('abstract') or "No description available.",
                "downloads": ds.get('numHits') or 0,
                "likes": 0,
                "last_updated": ds.get('dateDonated') or datetime.utcnow().strftime("%Y-%m-%dT%H:%M:%SZ"),
                "quality_score": 80, 
                "license": {
                    "id": "other",
                    "category": "open", 
                    "usage_restrictions": [],
                    "warnings": []
                },
                "tags": [t for t in [ds.get('area'), ds.get('task')] if t],
                "total_examples": ds.get('numInstances'),
                "is_safe_source": True,
                "is_structured": True,
                "metadata_url": f"https://archive.ics.uci.edu/dataset/{ds.get('id')}/{ds.get('name').replace(' ', '+')}"
            }
            
            results.append(metadata)
            count += 1
            if count >= limit:
                break
                    
        return results

    except Exception as e:
        # Fallback empty or specific error
        return {"error": str(e)}

def main():
    parser = argparse.ArgumentParser(description="UCI Adapter")
    parser.add_argument("--action", required=True, choices=["search"])
    parser.add_argument("--query", required=True)
    parser.add_argument("--limit", type=int, default=10)
    
    args = parser.parse_args()
    
    if args.action == "search":
        results = search_uci(args.query, args.limit)
        # JSON dump print for stdout capture
        print(json.dumps(results))

if __name__ == "__main__":
    main()
