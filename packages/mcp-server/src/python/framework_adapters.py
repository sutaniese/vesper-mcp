import os
import json
import warnings

# --- PyTorch Adapter ---
try:
    import torch
    from torch.utils.data import Dataset
    import polars as pl
    
    class VesperPyTorchDataset(Dataset):
        """
        PyTorch Dataset wrapper for Vesper exported files (Parquet/CSV/Arrow).
        Efficiently loads data using Polars and converts to Tensors on demand.
        """
        def __init__(self, file_path, target_col=None, transform=None):
            self.file_path = file_path
            self.target_col = target_col
            self.transform = transform
            
            # Auto-detect format
            if file_path.endswith(".parquet"):
                self.df = pl.read_parquet(file_path)
            elif file_path.endswith(".csv"):
                self.df = pl.read_csv(file_path)
            elif file_path.endswith(".arrow"):
                self.df = pl.read_ipc(file_path)
            else:
                raise ValueError(f"Unsupported file format for PyTorch loader: {file_path}")
                
            self.data = self.df.to_pandas() # Convert to pandas for easier row access in __getitem__ (Polars slice can be slow row-wise)

        def __len__(self):
            return len(self.data)

        def __getitem__(self, idx):
            row = self.data.iloc[idx]
            
            # Simple assumption: all numeric columns except target are features
            # In production, metadata would tell us which columns are features
            if self.target_col and self.target_col in row:
                y = row[self.target_col]
                x = row.drop(self.target_col).values
                
                # Convert to tensors
                x = torch.tensor(x, dtype=torch.float32)
                # Auto-detect target type (scalar vs class index)
                if isinstance(y, (int, float)):
                     y = torch.tensor(y, dtype=torch.float32) # Regression/Binary
                else:
                    # TODO: Label encoding if string
                    pass
                
                sample = (x, y)
            else:
                # Unsupervised
                x = torch.tensor(row.values, dtype=torch.float32)
                sample = x

            if self.transform:
                sample = self.transform(sample)

            return sample

except ImportError:
    class VesperPyTorchDataset:
        def __init__(self, *args, **kwargs):
            raise ImportError("PyTorch or Polars not installed.")

# --- HuggingFace Adapter ---
try:
    from datasets import load_dataset as hf_load_dataset
    
    def load_vesper_dataset(file_path):
        """
        Loads a Vesper export into a Hugging Face Dataset.
        Supported: Parquet, CSV, JSONL, Arrow.
        """
        output_format = "parquet" # Default fallback
        if file_path.endswith(".csv"): output_format = "csv"
        elif file_path.endswith(".jsonl"): output_format = "json"
        elif file_path.endswith(".arrow"): output_format = "arrow"
        
        # 'arrow' format in HF might need custom script, but usually parquet/csv/json are native
        if output_format == "arrow":
             # Use pandas/polars to read then convert to HF dataset
             import polars as pl
             from datasets import Dataset
             df = pl.read_ipc(file_path).to_pandas()
             return Dataset.from_pandas(df)
        
        return hf_load_dataset(output_format, data_files=file_path, split="train")

except ImportError:
    def load_vesper_dataset(*args, **kwargs):
        raise ImportError("HuggingFace 'datasets' library not installed.")

if __name__ == "__main__":
    print("Vesper Framework Adapters Library")
    print("Usage: import this module in your training script.")
