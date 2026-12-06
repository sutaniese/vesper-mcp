import sys
import json
import polars as pl
import numpy as np
from sklearn.model_selection import train_test_split

def execute_split(file_path, config):
    # Load Data
    if file_path.endswith(".csv"):
        df = pl.read_csv(file_path)
    elif file_path.endswith(".parquet"):
        df = pl.read_parquet(file_path)
    else:
        raise ValueError("Unsupported format")

    train_ratio = config["ratios"]["train"]
    val_ratio = config["ratios"]["val"]
    test_ratio = config["ratios"]["test"]
    holdout_ratio = config["ratios"].get("holdout", 0)
    seed = config.get("random_seed", 42)
    shuffle = config.get("shuffle", True)
    
    # Strategy
    strategy = config["type"]
    target_col = config.get("target_column", None)
    time_col = config.get("time_column", None)

    train_df, val_df, test_df, holdout_df = None, None, None, None

    # --- 1. RANDOM / STRATIFIED SPLIT ---
    if strategy in ["random", "stratified"]:
        if strategy == "random":
            if shuffle:
                df = df.sample(fraction=1.0, seed=seed, shuffle=True)
            
            n = len(df)
            n_train = int(n * train_ratio)
            n_val = int(n * val_ratio)
            n_test = int(n * test_ratio)
            
            train_df = df.slice(0, n_train)
            val_df = df.slice(n_train, n_val)
            test_df = df.slice(n_train + n_val, n_test)
            holdout_df = df.slice(n_train + n_val + n_test, n - (n_train + n_val + n_test))

        elif strategy == "stratified":
            if not target_col or target_col not in df.columns:
                return {"error": f"Target column '{target_col}' not found needed for stratification"}
            
            y = df[target_col].to_list()
            indices = np.arange(len(df))
            
            # Split 1: Train vs Others
            others_ratio = val_ratio + test_ratio + holdout_ratio
            if others_ratio == 0:
                 train_idx, others_idx = indices, []
            else:
                 train_idx, others_idx = train_test_split(indices, test_size=others_ratio, stratify=y, random_state=seed, shuffle=True)
            
            train_df = df[train_idx]
            
            if len(others_idx) > 0:
                y_others = [y[i] for i in others_idx]
                
                # Split 2: Val vs (Test + Holdout)
                test_holdout_ratio = (test_ratio + holdout_ratio) / others_ratio
                if test_holdout_ratio > 0 and test_holdout_ratio < 1:
                    val_idx, test_holdout_idx = train_test_split(others_idx, test_size=test_holdout_ratio, stratify=y_others, random_state=seed, shuffle=True)
                    val_df = df[val_idx]
                    
                    if len(test_holdout_idx) > 0:
                        y_th = [y[i] for i in test_holdout_idx]
                        relative_holdout_ratio = holdout_ratio / (test_ratio + holdout_ratio)
                        
                        if relative_holdout_ratio > 0 and relative_holdout_ratio < 1:
                            test_idx, holdout_idx = train_test_split(test_holdout_idx, test_size=relative_holdout_ratio, stratify=y_th, random_state=seed, shuffle=True)
                            test_df = df[test_idx]
                            holdout_df = df[holdout_idx]
                        elif relative_holdout_ratio >= 1:
                            test_df = df.slice(0, 0)
                            holdout_df = df[test_holdout_idx]
                        else:
                            test_df = df[test_holdout_idx]
                            holdout_df = df.slice(0, 0)
                elif test_holdout_ratio >= 1:
                    val_df = df.slice(0, 0)
                    # Chained split for Test/Holdout
                    y_th = y_others
                    relative_holdout_ratio = holdout_ratio / (test_ratio + holdout_ratio)
                    if relative_holdout_ratio > 0 and relative_holdout_ratio < 1:
                        test_idx, holdout_idx = train_test_split(others_idx, test_size=relative_holdout_ratio, stratify=y_th, random_state=seed, shuffle=True)
                        test_df = df[test_idx]
                        holdout_df = df[holdout_idx]
                    else:
                        test_df = df[others_idx]
                        holdout_df = df.slice(0, 0)
                else:
                    val_df = df[others_idx]
                    test_df = df.slice(0, 0)
                    holdout_df = df.slice(0, 0)

    # --- 2. TIME-BASED SPLIT ---
    elif strategy == "time":
        if not time_col or time_col not in df.columns:
             return {"error": f"Time column '{time_col}' not found"}
        
        df = df.sort(time_col)
        
        n = len(df)
        n_train = int(n * train_ratio)
        n_val = int(n * val_ratio)
        n_test = int(n * test_ratio)
        
        train_df = df.slice(0, n_train)
        val_df = df.slice(n_train, n_val)
        test_df = df.slice(n_train + n_val, n_test)
        holdout_df = df.slice(n_train + n_val + n_test, n - (n_train + n_val + n_test))
        
    # --- 3. GROUP-BASED SPLIT ---
    elif strategy == "group":
        if not config.get("group_column") or config["group_column"] not in df.columns:
            return {"error": f"Group column '{config.get('group_column')}' not found"}
        
        group_col = config["group_column"]
        groups = df[group_col].unique().to_list()
        
        # Split groups first to ensure zero leakage
        n_grps = len(groups)
        n_train = int(n_grps * train_ratio)
        n_val = int(n_grps * val_ratio)
        n_test = int(n_grps * test_ratio)
        
        if shuffle:
            np.random.seed(seed)
            np.random.shuffle(groups)
            
        train_grps = set(groups[:n_train])
        val_grps = set(groups[n_train:n_train+n_val])
        test_grps = set(groups[n_train+n_val:n_train+n_val+n_test])
        holdout_grps = set(groups[n_train+n_val+n_test:])
        
        train_df = df.filter(pl.col(group_col).is_in(train_grps))
        val_df = df.filter(pl.col(group_col).is_in(val_grps))
        test_df = df.filter(pl.col(group_col).is_in(test_grps))
        holdout_df = df.filter(pl.col(group_col).is_in(holdout_grps))

    else:
        return {"error": f"Strategy {strategy} not implemented yet"}

    # Save outputs
    base_name = file_path.replace(".csv", "").replace(".parquet", "")
    train_path = f"{base_name}_train.csv"
    val_path = f"{base_name}_val.csv"
    test_path = f"{base_name}_test.csv"
    holdout_path = f"{base_name}_holdout.csv"
    
    train_df.write_csv(train_path)
    val_df.write_csv(val_path)
    test_df.write_csv(test_path)
    holdout_df.write_csv(holdout_path)
    
    return {
        "success": True,
        "paths": { "train": train_path, "val": val_path, "test": test_path, "holdout": holdout_path },
        "stats": {
            "train_rows": len(train_df),
            "val_rows": len(val_df),
            "test_rows": len(test_df),
            "holdout_rows": len(holdout_df)
        }
    }

def validate_split(config):
    # Config contains paths to check and optional ID column
    train_path = config["paths"]["train"]
    val_path = config["paths"]["val"]
    test_path = config["paths"]["test"]
    holdout_path = config["paths"].get("holdout")
    id_col = config.get("id_column", "id") # Default to 'id' if exists
    target_col = config.get("target_column", None)

    # Load dfs
    try:
        train_df = pl.read_csv(train_path) if train_path.endswith(".csv") else pl.read_parquet(train_path)
        val_df = pl.read_csv(val_path) if val_path.endswith(".csv") else pl.read_parquet(val_path)
        test_df = pl.read_csv(test_path) if test_path.endswith(".csv") else pl.read_parquet(test_path)
        holdout_df = None
        if holdout_path:
             holdout_df = pl.read_csv(holdout_path) if holdout_path.endswith(".csv") else pl.read_parquet(holdout_path)
    except:
        return {"error": "Failed to load split files for validation"}

    report = {
        "leakage_detected": False,
        "leakage_count": 0,
        "distribution_mismatch": False,
        "warnings": []
    }

    # 1. Leakage Check (ID intersection)
    if id_col in train_df.columns:
        train_ids = set(train_df[id_col].to_list())
        val_ids = set(val_df[id_col].to_list())
        test_ids = set(test_df[id_col].to_list())
        holdout_ids = set(holdout_df[id_col].to_list()) if holdout_df is not None else set()
        
        leakage_tv = len(train_ids.intersection(val_ids))
        leakage_tt = len(train_ids.intersection(test_ids))
        leakage_th = len(train_ids.intersection(holdout_ids))
        leakage_vt = len(val_ids.intersection(test_ids))
        leakage_vh = len(val_ids.intersection(holdout_ids))
        leakage_th_val = len(test_ids.intersection(holdout_ids))
        
        total_leakage = leakage_tv + leakage_tt + leakage_th + leakage_vt + leakage_vh + leakage_th_val
        
        if total_leakage > 0:
            report["leakage_detected"] = True
            report["leakage_count"] = total_leakage
            report["warnings"].append(f"Found {total_leakage} overlapping IDs between splits.")
    else:
        report["warnings"].append(f"ID column '{id_col}' not found. Skipping exact leakage check.")

    # 2. Distribution Check (Target Distribution)
    if target_col and target_col in train_df.columns:
        try:
           def get_ratios(df, col):
               counts = df[col].value_counts()
               total = len(df)
               ratios = {}
               for row in counts.rows():
                   ratios[str(row[0])] = row[1] / total
               return ratios

           train_metrics = get_ratios(train_df, target_col)
           val_metrics = get_ratios(val_df, target_col)
           # test_metrics = get_ratios(test_df, target_col) # Optional: could check all
           
           for cls in train_metrics:
               train_r = train_metrics[cls]
               val_r = val_metrics.get(cls, 0)
               diff = abs(train_r - val_r)
               if diff > 0.1: # 10% drift
                   report["distribution_mismatch"] = True
                   report["warnings"].append(f"Class '{cls}' drift: Train={train_r:.2f}, Val={val_r:.2f}")
        except:
             pass

    return report

def main():
    # Usage: 
    #   split:   python splitter_engine.py split <file_path> <config_json>
    #   validate: python splitter_engine.py validate <config_json> (dummy file arg ignored)
    
    if len(sys.argv) < 3:
        print(json.dumps({"error": "Usage: splitter_engine.py <action> <arg1> [arg2]"}), file=sys.stderr)
        sys.exit(1)

    action = sys.argv[1]
    
    try:
        if action == "split":
            file_path = sys.argv[2]
            config = json.loads(sys.argv[3])
            result = execute_split(file_path, config)
            print(json.dumps(result))
        
        elif action == "validate":
            config = json.loads(sys.argv[2])
            result = validate_split(config)
            print(json.dumps(result))
            
        else:
            # Fallback for old calls (implicit split) - if users used old signature
            # But since we control the caller, we can just update the caller (DataSplitter.ts).
            raise ValueError(f"Unknown action: {action}")

    except Exception as e:
        print(json.dumps({"success": False, "error": str(e)}))
        sys.exit(1)

if __name__ == "__main__":
    main()
