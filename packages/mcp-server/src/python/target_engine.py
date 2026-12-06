import sys
import json
import pandas as pd
import numpy as np

# Common names for target variables in datasets
TARGET_CANDIDATES = [
    'target', 'label', 'class', 'outcome', 'y', 
    'price', 'saleprice', 'sales', 'cost', 'value', 'total',
    'diagnosis', 'species', 'churn', 'survived', 'credit_risk'
]

def load_data(file_path):
    if file_path.endswith('.csv'):
        return pd.read_csv(file_path)
    elif file_path.endswith('.parquet'):
        return pd.read_parquet(file_path)
    else:
        raise ValueError("Unsupported file format")

def detect_target(file_path):
    try:
        df = load_data(file_path)
        columns = [c.lower() for c in df.columns]
        candidates = []

        # 1. Exact Name Match
        for col_original in df.columns:
            col_lower = col_original.lower()
            confidence = 0.0
            reasons = []

            if col_lower in TARGET_CANDIDATES:
                confidence += 0.6
                reasons.append(f"Matches common target name '{col_lower}'")
                
                # Boost if exact match 'target' or 'label'
                if col_lower in ['target', 'label', 'class']:
                    confidence += 0.2

            # 2. Position Heuristic (Last column is often target)
            if col_original == df.columns[-1]:
                confidence += 0.3
                reasons.append("Is the last column")

            # 3. Completeness
            missing_rate = df[col_original].isnull().mean()
            if missing_rate > 0.5:
                confidence -= 0.5
                reasons.append(f"High missing rate ({missing_rate:.1%})")
            elif missing_rate > 0:
                confidence -= 0.1
                reasons.append(f"Has missing values ({missing_rate:.1%})")

            # 4. Cardinality / Unique Values
            # If regression-like (many unique numeric values) or class-like (few unique values)
            # This is hard to score generally, but extremes are bad for targets (e.g. all unique = ID usually)
            n_unique = df[col_original].nunique()
            if n_unique == len(df):
                confidence -= 0.8
                reasons.append("All values are unique (likely ID)")
            
            if confidence > 0.3:
                candidates.append({
                    "column": col_original,
                    "confidence": min(confidence, 1.0),
                    "reason": reasons
                })

        # Sort by confidence
        candidates.sort(key=lambda x: x['confidence'], reverse=True)

        best_target = None
        best_conf = 0.0
        
        if candidates:
            best_target = candidates[0]['column']
            best_conf = candidates[0]['confidence']

        return {
            "target_column": best_target,
            "confidence": best_conf,
            "candidates": candidates,
            "is_unified": False # Wrapper will handle unification logic
        }

    except Exception as e:
        return {"error": str(e)}

def validate_target(file_path, target_column):
    try:
        df = load_data(file_path)
        if target_column not in df.columns:
            return {"error": f"Column '{target_column}' not found in dataset."}

        series = df[target_column]
        total_rows = len(df)
        missing_count = series.isnull().sum()
        
        # Determine type
        is_numeric = pd.api.types.is_numeric_dtype(series)
        n_unique = series.nunique()
        
        problem_type = "unknown"
        if is_numeric and n_unique > 20:
             problem_type = "regression"
        elif n_unique < 50: # String or few numeric values
             problem_type = "classification"
        else:
             # Heuristic fallback
             problem_type = "regression" if is_numeric else "classification"

        warnings = []
        if missing_count > 0:
            warnings.append(f"Target has {missing_count} missing values.")
        
        # Imbalance check for classification
        if problem_type == "classification":
            counts = series.value_counts(normalize=True)
            if counts.iloc[0] > 0.9: # Dominant class > 90%
                warnings.append(f"Highly imbalanced target: Class '{counts.index[0]}' is {counts.iloc[0]:.1%}")

        return {
            "valid": True,
            "problem_type": problem_type,
            "missing_count": int(missing_count),
            "total_rows": total_rows,
            "warnings": warnings
        }

    except Exception as e:
        return {"error": str(e)}

if __name__ == "__main__":
    if len(sys.argv) < 3:
        print(json.dumps({"error": "Usage: target_engine.py <action> <file_path> [args]"}));
        sys.exit(1)

    action = sys.argv[1]
    file_path = sys.argv[2]
    
    result = {}
    if action == "detect":
        result = detect_target(file_path)
    elif action == "validate":
        target_col = sys.argv[3] if len(sys.argv) > 3 else None
        if target_col:
            result = validate_target(file_path, target_col)
        else:
            result = {"error": "Target column required for validation"}
    else:
        result = {"error": f"Unknown action: {action}"}

    print(json.dumps(result))
