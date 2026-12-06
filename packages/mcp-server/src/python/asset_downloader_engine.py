import argparse
import asyncio
import json
import os
import sys
import warnings
from pathlib import Path
from typing import Any, Dict

# Suppress noisy HF warnings
warnings.filterwarnings("ignore", message=".*trust_remote_code.*")
warnings.filterwarnings("ignore", message=".*legacy.*")

CURRENT_DIR = Path(__file__).resolve().parent
if str(CURRENT_DIR) not in sys.path:
    sys.path.insert(0, str(CURRENT_DIR))

from vesper.core.asset_downloader import AssetDownloader
from vesper.core.download_recipe import build_download_recipe, save_recipe, get_download_recipe


def _print(payload: Dict[str, Any]) -> None:
    print(json.dumps(payload, ensure_ascii=False))


async def _run_download(args: argparse.Namespace) -> Dict[str, Any]:
    payload = json.loads(args.payload)
    output_root = payload.get("output_root") or str(Path.home() / ".vesper" / "data" / "assets")
    output_dir = payload.get("output_dir")
    workers = int(payload.get("workers") or 8)
    recipes_dir = payload.get("recipes_dir")

    # Auto-set HF token from payload if provided
    token = payload.get("token") or payload.get("hf_token")
    if token:
        os.environ["HF_TOKEN"] = str(token)

    downloader = AssetDownloader(output_root=output_root, workers=workers, recipes_dir=recipes_dir)

    result = await downloader.download_assets(
        dataset_id=str(payload.get("dataset_id")),
        source=payload.get("source"),
        repo_id=payload.get("repo_id"),
        kaggle_ref=payload.get("kaggle_ref"),
        urls=payload.get("urls"),
        output_format=payload.get("output_format", "webdataset"),
        output_dir=str(output_dir) if output_dir else None,
        max_items=payload.get("max_items"),
        image_column=payload.get("image_column"),
    )
    return {"ok": True, "result": result}


def main() -> None:
    parser = argparse.ArgumentParser(description="Vesper Smart Asset Downloader Engine")
    parser.add_argument("action", choices=["download", "build_recipe", "get_recipe"])
    parser.add_argument("payload", help="JSON payload")
    args = parser.parse_args()

    try:
        if args.action == "download":
            response = asyncio.run(_run_download(args))
            _print(response)
            return

        payload = json.loads(args.payload)
        if args.action == "build_recipe":
            recipe = build_download_recipe(payload)
            saved = save_recipe(recipe, payload.get("recipes_dir"))
            _print({"ok": True, "recipe": recipe, "saved_to": saved})
            return

        if args.action == "get_recipe":
            dataset_id = str(payload.get("dataset_id"))
            recipe = get_download_recipe(dataset_id, payload.get("recipes_dir"))
            _print({"ok": True, "recipe": recipe})
            return

        _print({"ok": False, "error": f"Unknown action: {args.action}"})
    except Exception as e:
        error_msg = str(e)
        # Provide actionable error messages
        if "401" in error_msg or "403" in error_msg or "Unauthorized" in error_msg:
            error_msg = (
                "Authentication required. This dataset may be gated/private. "
                "Use configure_keys tool to set HF_TOKEN, then retry."
            )
        elif "No image column" in error_msg:
            error_msg += " Hint: specify image_column parameter with the name of the column containing images."
        _print({"ok": False, "error": error_msg})


if __name__ == "__main__":
    main()
