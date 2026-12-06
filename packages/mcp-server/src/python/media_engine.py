import sys
import json
import os
import cv2
import numpy as np

# Audio analysis depends on librosa/soundfile. Fallback if not available.
try:
    import librosa
    AUDIO_SUPPORT = True
except ImportError:
    AUDIO_SUPPORT = False

def analyze_audio(path):
    if not AUDIO_SUPPORT:
        return {"status": "error", "error": "librosa not installed"}
    
    try:
        # Load audio (mono, default sr)
        y, sr = librosa.load(path, sr=None)
        duration = librosa.get_duration(y=y, sr=sr)
        
        # Audio metrics
        rms = librosa.feature.rms(y=y)
        avg_rms = float(np.mean(rms))
        
        return {
            "status": "ok",
            "type": "audio",
            "filename": os.path.basename(path),
            "sample_rate": int(sr),
            "duration": float(duration),
            "avg_volume_rms": avg_rms,
            "is_silent": avg_rms < 0.001
        }
    except Exception as e:
        return {"status": "error", "error": str(e)}

def analyze_video(path):
    try:
        cap = cv2.VideoCapture(path)
        if not cap.isOpened():
            return {"status": "error", "error": "Could not open video file"}
        
        width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
        height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
        fps = cap.get(cv2.CAP_PROP_FPS)
        frame_count = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
        duration = frame_count / fps if fps > 0 else 0
        
        # Check integrity by reading a few frames
        test_frame_indices = [0, frame_count // 2, frame_count - 1] if frame_count > 0 else []
        failed_frames = 0
        
        for idx in test_frame_indices:
            cap.set(cv2.CAP_PROP_POS_FRAMES, idx)
            ret, frame = cap.read()
            if not ret or frame is None:
                failed_frames += 1
        
        cap.release()
        
        return {
            "status": "ok",
            "type": "video",
            "filename": os.path.basename(path),
            "width": width,
            "height": height,
            "fps": float(fps),
            "duration": float(duration),
            "frame_count": frame_count,
            "corruption_risk": "high" if failed_frames > 0 else "low"
        }
    except Exception as e:
        return {"status": "error", "error": str(e)}

def main():
    if len(sys.argv) < 2:
        print(json.dumps({"error": "No path provided"}))
        sys.exit(1)

    input_path = sys.argv[1]
    results = []

    # Supported extensions
    AUDIO_EXTS = (".wav", ".mp3", ".flac", ".ogg", ".m4a")
    VIDEO_EXTS = (".mp4", ".avi", ".mkv", ".mov", ".wmv")

    if os.path.isfile(input_path):
        ext = os.path.splitext(input_path.lower())[1]
        if ext in AUDIO_EXTS:
            results.append(analyze_audio(input_path))
        elif ext in VIDEO_EXTS:
            results.append(analyze_video(input_path))
        else:
            results.append({"status": "error", "error": f"Unsupported file type: {ext}"})
    elif os.path.isdir(input_path):
        files = [os.path.join(input_path, f) for f in os.listdir(input_path)]
        for f in files[:50]: # Limit for demo
            ext = os.path.splitext(f.lower())[1]
            if ext in AUDIO_EXTS:
                results.append(analyze_audio(f))
            elif ext in VIDEO_EXTS:
                results.append(analyze_video(f))
    else:
        print(json.dumps({"error": "Invalid path"}))
        sys.exit(1)

    # Filtering failed results for report aggregation
    ok_results = [r for r in results if r.get("status") == "ok"]
    
    report = {
        "total_files": len(results),
        "ok_files": len(ok_results),
        "failed_files": len(results) - len(ok_results),
        "details": results
    }
    
    # Calculate some averages if files were found
    if ok_results:
        audio_files = [r for r in ok_results if r["type"] == "audio"]
        video_files = [r for r in ok_results if r["type"] == "video"]
        
        if audio_files:
            report["avg_audio_duration"] = float(np.mean([r["duration"] for r in audio_files]))
        if video_files:
            report["avg_video_duration"] = float(np.mean([r["duration"] for r in video_files]))
            report["avg_fps"] = float(np.mean([r["fps"] for r in video_files]))

    print(json.dumps(report))

if __name__ == "__main__":
    main()
