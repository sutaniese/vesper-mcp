"""Deterministic text cleaning and splitting shared by prepare_dataset/custom_clean."""
import html
import math
import random
import re
import unicodedata
from collections import defaultdict
import polars as pl

CLEAN_KEYS = {"text_column", "label_column", "normalize_unicode", "normalize_whitespace", "decode_html_entities", "deduplicate", "drop_conflicting_labels", "require_script", "language_column", "languages", "lowercase", "script_ratio"}
SPLIT_KEYS = {"train", "val", "test", "seed", "stratify_by"}
SCRIPTS = {"cyrillic": "CYRILLIC", "latin": "LATIN", "arabic": "ARABIC", "greek": "GREEK", "hebrew": "HEBREW", "han": "CJK"}

def reject_unknown(options, allowed, context):
    if not isinstance(options, dict):
        raise ValueError(f"{context} must be an object")
    unknown = set(options) - allowed
    if unknown:
        raise ValueError(f"Unsupported {context} parameters: {', '.join(sorted(unknown))}")

def normalize_text(value, options=None):
    if value is None:
        return None
    options = options or {}
    value = str(value)
    if options.get("decode_html_entities", True):
        value = html.unescape(value)
    if options.get("normalize_unicode", True):
        value = unicodedata.normalize("NFC", value)
    if options.get("normalize_whitespace", True):
        value = re.sub(r"\s+", " ", value).strip()
    if options.get("lowercase", False):
        value = value.lower()
    return value

def normalized_key(value, lowercase=True):
    return normalize_text(value, {"lowercase": lowercase})

def script_fraction(value, script):
    value = normalize_text(value) or ""
    value = re.sub(r"https?://\S+|www\.\S+", " ", value, flags=re.I)
    value = re.sub(r"\bSKU\s*[:#-]?\s*[A-Za-z0-9_-]+", " ", value, flags=re.I)
    value = re.sub(r"(?<!\w)(?=[A-Za-z0-9_-]*[0-9])(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]+(?!\w)", " ", value)
    letters = [c for c in value if c.isalpha()]
    if not letters: return None
    return sum(SCRIPTS[script.lower()] in unicodedata.name(c, "") for c in letters) / len(letters)

def clean_text(df, options):
    reject_unknown(options, CLEAN_KEYS, "cleaning_options")
    for flag in ("normalize_unicode", "normalize_whitespace", "decode_html_entities", "deduplicate", "drop_conflicting_labels", "lowercase"):
        if flag in options and not isinstance(options[flag], bool):
            raise ValueError(f"{flag} must be boolean")
    text = options.get("text_column", "text")
    if text not in df.columns or df.schema[text] != pl.String:
        raise ValueError(f"Text column '{text}' must exist and have string type")
    label = options.get("label_column", "label")
    before = len(df)
    df = df.with_columns(pl.col(text).map_elements(lambda x: normalize_text(x, options), return_dtype=pl.String))
    removed = {}
    examples = []
    key = "__vesper_clean_key"
    if key in df.columns: raise ValueError(f"Reserved column: {key}")
    df = df.with_columns(pl.col(text).map_elements(lambda x: normalized_key(x, options.get("lowercase", True)), return_dtype=pl.String).alias(key))
    # Conflicts are removed before deduplication so one label cannot silently win.
    if options.get("drop_conflicting_labels", False):
        if label not in df.columns:
            raise ValueError(f"Label column '{label}' not found")
        conflict = df.group_by(key).agg(pl.col(label).n_unique().alias("__labels")).filter(pl.col("__labels") > 1).select(key)
        n = len(df)
        df = df.join(conflict, on=key, how="anti", join_nulls=True)
        removed["conflicting_labels"] = n - len(df)
    script = options.get("require_script")
    if script:
        if not isinstance(script, str) or script.lower() not in SCRIPTS:
            raise ValueError(f"Unsupported script: {script}. Choose {', '.join(SCRIPTS)}")
        n = len(df)
        prefix = SCRIPTS[script.lower()]
        threshold = options.get("script_ratio", .5)
        if isinstance(threshold, bool) or not isinstance(threshold, (int,float)) or not math.isfinite(threshold) or not 0 <= threshold <= 1:
            raise ValueError("script_ratio must be between 0 and 1")
        ratios = [script_fraction(value, script) for value in df[text].to_list()]
        keep = [ratio is not None and ratio >= threshold for ratio in ratios]
        examples = [{"text": str(value or "")[:200], "script_ratio": ratio, "reason": "script_filter"} for value,ratio,ok in zip(df[text].to_list(),ratios,keep) if not ok][:5]
        df = df.filter(pl.Series(keep, dtype=pl.Boolean))
        removed["script_filter"] = n - len(df)
    if "languages" in options:
        languages = options["languages"]
        column = options.get("language_column", "language")
        if not isinstance(languages, list) or not languages or not all(isinstance(x, str) for x in languages):
            raise ValueError("languages must be a non-empty array of language codes")
        if column not in df.columns:
            raise ValueError(f"Language column '{column}' not found; language filtering uses explicit language annotations")
        n = len(df)
        df = df.filter(pl.col(column).is_in(languages))
        removed["language_filter"] = n - len(df)
    elif "language_column" in options:
        raise ValueError("language_column requires languages")
    if options.get("deduplicate", True):
        n = len(df)
        df = df.unique(subset=[key], keep="first", maintain_order=True)
        removed["normalized_duplicates"] = n - len(df)
    df = df.drop(key)
    return df, {"input_rows": before, "output_rows": len(df), "removed_rows": before-len(df), "removed_by_reason": removed, **({"removed_examples": examples, "script_ratio_threshold": options.get("script_ratio", .5)} if script else {})}

def split_frame(df, config):
    reject_unknown(config, SPLIT_KEYS, "split_config")
    ratios = [config.get("train", .8), config.get("val", .1), config.get("test", .1)]
    if any(isinstance(r, bool) or not isinstance(r, (int, float)) or not math.isfinite(r) or r < 0 for r in ratios) or not math.isclose(sum(ratios), 1, abs_tol=1e-9):
        raise ValueError("train, val, test ratios must be finite, nonnegative and sum to 1")
    seed = config.get("seed", 42)
    if isinstance(seed, bool) or not isinstance(seed, int):
        raise ValueError("seed must be an integer")
    label = config.get("stratify_by", "label" if "label" in df.columns else None)
    if label is not None and (not isinstance(label, str) or label not in df.columns):
        raise ValueError(f"Stratification column '{label}' not found")
    groups = defaultdict(list)
    for i, key in enumerate(df[label].to_list() if label else [None]*len(df)):
        groups[str((type(key).__name__, key))].append(i)
    rng = random.Random(seed)
    indices = [[], [], []]
    for key in sorted(groups):
        rows = groups[key]
        rng.shuffle(rows)
        counts = [int(len(rows)*r) for r in ratios]
        # Largest remainder allocation conserves every row, including tiny strata.
        order = sorted(range(3), key=lambda j: (len(rows)*ratios[j]-counts[j], -j), reverse=True)
        for j in order[:len(rows)-sum(counts)]:
            counts[j] += 1
        offset = 0
        for j, count in enumerate(counts):
            indices[j].extend(rows[offset:offset+count])
            offset += count
    for rows in indices:
        rng.shuffle(rows)
    return {name: df[rows] if rows else df.head(0) for name, rows in zip(("train", "val", "test"), indices)}
