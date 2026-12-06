import sys
import json
import argparse
import urllib.request
import urllib.parse
from datetime import datetime

# NASA Data Portal uses Socrata
NASA_API_URL = "https://api.us.socrata.com/api/catalog/v1"
NASA_DOMAIN = "data.nasa.gov"

def search_nasa(query: str, limit: int = 10):
    """
    Search NASA data portal.
    """
    try:
        params = {
            "q": query,
            "limit": limit,
            "domains": NASA_DOMAIN,
            "search_context": NASA_DOMAIN
        }
        
        query_string = urllib.parse.urlencode(params)
        url = f"{NASA_API_URL}?{query_string}"
        
        req = urllib.request.Request(url)
        with urllib.request.urlopen(req) as response:
            data = json.load(response)
        
        results = []
        # Socrata catalog results are in 'results'
        items = data.get('results', [])
        
        for item in items:
            ds = item.get('resource', {})
            
            metadata = {
                "id": f"nasa:{ds.get('id')}", 
                "source": "nasa",
                "name": ds.get('name'),
                "description": ds.get('description') or "No description available.",
                "downloads": ds.get('download_count', 0),
                "likes": ds.get('view_count', 0) // 10,
                "last_updated": ds.get('updatedAt') or datetime.utcnow().strftime("%Y-%m-%dT%H:%M:%SZ"),
                "quality_score": 90,
                "license": {
                    "id": "public_domain",
                    "name": "Public Domain",
                    "category": "safe",
                    "usage_restrictions": [],
                    "warnings": []
                },
                "tags": ds.get('tags', []),
                "total_examples": 0,
                "is_safe_source": True,
                "is_structured": True,
                "metadata_url": f"https://data.nasa.gov/d/{ds.get('id')}",
                "domain": "science"
            }
            
            results.append(metadata)
                    
        return results

    except Exception as e:
        return {"error": str(e)}

def main():
    parser = argparse.ArgumentParser(description="NASA Adapter")
    parser.add_argument("--action", required=True, choices=["search"])
    parser.add_argument("--query", required=True)
    parser.add_argument("--limit", type=int, default=10)
    
    args = parser.parse_args()
    
    if args.action == "search":
        results = search_nasa(args.query, args.limit)
        print(json.dumps(results))

if __name__ == "__main__":
    main()
