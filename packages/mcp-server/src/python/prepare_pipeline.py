"""Write requested clean/split outputs and an auditable JSON manifest."""
import json
import os
import sys
from pathlib import Path
import polars as pl
from text_pipeline import clean_text, split_frame

def read_frame(file_path):
    ext = Path(file_path).suffix.lower()
    if ext == '.csv':
        import csv
        # Validate quoting and record widths explicitly; Polars accepts some unterminated fields.
        try:
            with open(file_path, newline='', encoding='utf-8-sig') as stream:
                records = csv.reader(stream, strict=True)
                header = next(records, None)
                if header is not None:
                    for number, record in enumerate(records, 2):
                        if len(record) != len(header):
                            raise ValueError(f'CSV parse error at record {number}: expected {len(header)} fields, found {len(record)}')
        except csv.Error as error:
            raise ValueError(f'CSV parse error: {error}') from error
        return pl.read_csv(file_path)
    if ext in ('.parquet', '.pq'):
        return pl.read_parquet(file_path)
    if ext in ('.feather', '.arrow', '.ipc'):
        return pl.read_ipc(file_path)
    if ext in ('.jsonl', '.ndjson'):
        return pl.read_ndjson(file_path)
    if ext == '.json':
        return pl.read_json(file_path)
    raise ValueError(f'Unsupported input format: {ext}')

def prepare(payload):
    allowed = {'input_path', 'output_dir', 'dataset_id', 'cleaning_options', 'split_config'}
    if set(payload) - allowed:
        raise ValueError(f'Unsupported prepare parameters: {sorted(set(payload)-allowed)}')
    df = read_frame(payload['input_path'])
    before = len(df)
    report = {'input_rows': before, 'output_rows': before, 'removed_rows': 0, 'removed_by_reason': {}}
    if payload.get('cleaning_options') is not None:
        df, report = clean_text(df, payload['cleaning_options'])
    parts = split_frame(df, payload['split_config']) if payload.get('split_config') is not None else {'data': df}
    output_dir = Path(payload['output_dir']).resolve()
    output_dir.mkdir(parents=True, exist_ok=True)
    outputs = []
    for name, frame in parts.items():
        target = output_dir / f"{payload['dataset_id']}_{name}.parquet"
        temporary = target.with_suffix('.parquet.tmp')
        frame.write_parquet(temporary)
        os.replace(temporary, target)
        outputs.append({'split': name, 'path': str(target), 'rows': len(frame)})
    manifest = {'ok': True, 'outputs': outputs, 'rows': len(df), 'cleaning_report': report, 'split_config': payload.get('split_config')}
    manifest_path = output_dir / f"{payload['dataset_id']}_manifest.json"
    manifest['manifest_path'] = str(manifest_path)
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding='utf8')
    return manifest

if __name__ == '__main__':
    try:
        print(json.dumps(prepare(json.loads(sys.argv[1]))))
    except Exception as error:
        print(json.dumps({'ok': False, 'error': str(error)}))
        sys.exit(1)
