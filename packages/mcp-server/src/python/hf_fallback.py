"""On-demand Datasets fallback: all configs/splits, no implicit row cap or remote-code trust."""
import json
import os
import sys
from pathlib import Path


def download(payload):
    allowed = {'repo_id', 'output_path', 'output_dir', 'token', 'splits', 'configs'}
    if set(payload) - allowed:
        raise ValueError(f'Unsupported download parameters: {sorted(set(payload)-allowed)}')
    from datasets import get_dataset_config_names, get_dataset_split_names, load_dataset, concatenate_datasets
    repo = payload['repo_id']
    legacy = payload.get('output_path')
    directory = Path(payload.get('output_dir') or str(Path(legacy).with_suffix(''))).resolve()
    directory.mkdir(parents=True, exist_ok=True)
    token = payload.get('token') or os.environ.get('HF_TOKEN') or os.environ.get('HUGGINGFACE_TOKEN')
    kwargs = {'token': token} if token else {}
    available_configs = get_dataset_config_names(repo, **kwargs)
    configs = payload.get('configs') or (['default'] if legacy and 'default' in available_configs else available_configs[:1] if legacy else available_configs)
    if not configs or len(set(configs)) != len(configs): raise ValueError('configs must be a non-empty unique array')
    if set(configs)-set(available_configs): raise ValueError(f'Unknown configs: {sorted(set(configs)-set(available_configs))}')
    outputs=[]; all_splits=[]; legacy_frames=[]
    for config in configs:
        available_splits = get_dataset_split_names(repo, config_name=config, **kwargs)
        selected = payload.get('splits') if payload.get('splits') is not None else available_splits
        if not isinstance(selected,list) or not selected or len(set(selected))!=len(selected): raise ValueError('splits must be a non-empty unique array')
        if set(selected)-set(available_splits): raise ValueError(f'Unknown splits: {sorted(set(selected)-set(available_splits))}; available: {available_splits}')
        for split in selected:
            # Hugging Face resolves every source shard. Preserve image/audio storage as well.
            ds = load_dataset(repo, name=config, split=split, **kwargs)
            safe = lambda value: ''.join(c if c.isalnum() or c in '-_' else '_' for c in value)
            target=directory/safe(config)/safe(split)/'data.parquet';target.parent.mkdir(parents=True,exist_ok=True)
            temporary=str(target)+'.tmp';ds.to_parquet(temporary);os.replace(temporary,target)
            outputs.append({'config':config,'split':split,'path':str(target),'rows':len(ds),'bytes':target.stat().st_size})
            if split not in all_splits:all_splits.append(split)
            if legacy:legacy_frames.append(ds)
    result={'ok':True,'files':outputs,'outputs':outputs,'rows':sum(f['rows'] for f in outputs),'configs':configs,'splits':all_splits,'warnings':[],'selection':payload.get('splits'),'manifest_version':2}
    if legacy:
        combined=concatenate_datasets(legacy_frames);combined.to_parquet(legacy)
        result.update(path=str(Path(legacy).resolve()),columns=combined.column_names)
        Path(legacy+'.download.json').write_text(json.dumps(result,indent=2),encoding='utf8')
    return result

if __name__ == '__main__':
    try: print(json.dumps(download(json.loads(sys.argv[1]))))
    except Exception as error:
        print(json.dumps({'ok':False,'error':str(error)}));sys.exit(1)
