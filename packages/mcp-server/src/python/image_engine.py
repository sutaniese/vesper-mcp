import sys
import json
import os
from PIL import Image
import cv2
import numpy as np

def analyze_image(image_path):
    stats = {
        "path": image_path,
        "filename": os.path.basename(image_path),
        "status": "ok",
        "error": None
    }

    try:
        # 1. Basic Metadata with Pillow
        img = Image.open(image_path)
        stats["width"], stats["height"] = img.size
        stats["format"] = img.format
        stats["mode"] = img.mode
        
        # 2. Advanced Analysis with OpenCV
        cv_img = cv2.imread(image_path)
        if cv_img is None:
            stats["status"] = "corrupted"
            stats["error"] = "OpenCV failed to decode image"
            return stats

        # Blur detection (Laplacian variance)
        gray = cv2.cvtColor(cv_img, cv2.COLOR_BGR2GRAY)
        laplacian_var = cv2.Laplacian(gray, cv2.CV_64F).var()
        stats["blur_score"] = laplacian_var
        stats["is_blurry"] = laplacian_var < 100 # Rule of thumb threshold

        # Brightness
        stats["brightness"] = np.mean(gray)
        
        # Aspect Ratio
        stats["aspect_ratio"] = stats["width"] / stats["height"]

    except Exception as e:
        stats["status"] = "failed"
        stats["error"] = str(e)

    return stats

def main():
    if len(sys.argv) < 2:
        print(json.dumps({"error": "No path provided"}))
        sys.exit(1)

    input_path = sys.argv[1]
    results = []

    if os.path.isfile(input_path):
        results.append(analyze_image(input_path))
    elif os.path.isdir(input_path):
        # Analyze first 50 images for performance in this demo
        valid_exts = (".jpg", ".jpeg", ".png", ".bmp", ".webp")
        files = [os.path.join(input_path, f) for f in os.listdir(input_path) if f.lower().endswith(valid_exts)]
        for f in files[:50]:
            results.append(analyze_image(f))
    else:
        print(json.dumps({"error": "Invalid path"}))
        sys.exit(1)

    # Aggregate stats
    if not results:
        print(json.dumps({"error": "No images found"}))
        sys.exit(1)

    report = {
        "total_images": len(results),
        "corrupted_count": len([r for r in results if r["status"] == "corrupted"]),
        "failed_count": len([r for r in results if r["status"] == "failed"]),
        "average_width": np.mean([r["width"] for r in results if "width" in r]),
        "average_height": np.mean([r["height"] for r in results if "height" in r]),
        "blurry_count": len([r for r in results if r.get("is_blurry")]),
        "individual_results": results
    }

    print(json.dumps(report))

if __name__ == "__main__":
    main()
