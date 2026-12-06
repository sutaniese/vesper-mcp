"""Small, strict Polars engine for Vesper's eight-tool API. No ML imports."""
import json
import math
import os
import random
import sys
from collections import Counter, defaultdict
from pathlib import Path
import unicodedata
import polars as pl
from text_pipeline import normalize_text, clean_text, split_frame, SCRIPTS, normalized_key
from prepare_pipeline import read_frame

OPS = ('NormalizeText', 'DropEmpty', 'DropConflictingLabels', 'RequireScript', 'RequireLanguage', 'DedupNormalized')

def column(df, name):
    if name not in df.columns:
        raise ValueError(f"Column '{name}' not found. Available: {df.columns}")
    return name

def clean(df, options):
    if options.get('_legacy_cleaning_options') is not None:
        return clean_text(df,options['_legacy_cleaning_options'])
    operations = options.get('operations')
    if operations is None:
        operations = ['NormalizeText', 'DropEmpty', 'DedupNormalized']
        if options.get('script'): operations.append('RequireScript')
        if options.get('languages'): operations.append('RequireLanguage')
    if not operations or len(set(operations)) != len(operations) or set(operations)-set(OPS):
        raise ValueError(f'Unsupported/duplicate operations: {operations}')
    text = column(df, options.get('text_column', 'text'))
    if df.schema[text] != pl.String:
        raise ValueError(f"Text column '{text}' must be a string column")
    before = len(df)
    reports = []
    # Conflicts precede dedup so no label silently wins, regardless of caller ordering.
    for operation in OPS:
        if operation not in operations: continue
        n = len(df)
        details = {}
        if operation == 'NormalizeText':
            df = df.with_columns(pl.col(text).map_elements(normalize_text, return_dtype=pl.String))
        elif operation == 'DropEmpty':
            df = df.filter(pl.col(text).map_elements(lambda x: bool(normalize_text(x)), return_dtype=pl.Boolean).fill_null(False))
        else:
            base = {'text_column': text, 'deduplicate': False, 'lowercase': options.get('lowercase', True)}
            if operation == 'DedupNormalized': base['deduplicate'] = True
            if operation == 'DropConflictingLabels':
                base.update(label_column=options.get('label_column', 'label'), drop_conflicting_labels=True)
            if operation == 'RequireScript':
                if not options.get('script'): raise ValueError('RequireScript requires script')
                base['lowercase'] = False
                base['require_script'] = options['script'];base['script_ratio'] = options.get('script_ratio', .5)
            if operation == 'RequireLanguage':
                if not options.get('languages'): raise ValueError('RequireLanguage requires languages')
                base.update(languages=options['languages'], language_column=options.get('language_column', 'language'))
            # These operations compare normalized text while preserving text unless normalization was requested.
            key = '__vesper_normalized_text'
            if key in df.columns: raise ValueError(f'Reserved column: {key}')
            df = df.with_columns(pl.col(text).map_elements(lambda x: normalized_key(x,False if operation in ('RequireScript','RequireLanguage') else options.get('lowercase',True)), return_dtype=pl.String).alias(key))
            base['text_column'] = key
            df, details = clean_text(df, base)
            df = df.drop(key)
        reports.append({'operation': operation, 'input_rows': n, 'output_rows': len(df), 'removed_rows': n-len(df), 'reason': operation, **({k:v for k,v in details.items() if k in ('removed_by_reason','removed_examples','script_ratio_threshold')} if details else {})})
    return df, {'input_rows': before, 'output_rows': len(df), 'removed_rows': before-len(df), 'operations': reports}


def split(df, options):
    ratios = options.get('ratios', [.8, .1, .1])
    if len(ratios) != 3 or any(isinstance(r, bool) or not isinstance(r, (int,float)) or not math.isfinite(r) or r < 0 for r in ratios) or not math.isclose(sum(ratios),1,abs_tol=1e-9):
        raise ValueError('ratios must be three finite nonnegative numbers summing to 1')
    seed = options.get('seed',42)
    if isinstance(seed,bool) or not isinstance(seed,int): raise ValueError('seed must be an integer')
    label = options.get('stratify_by', options.get('label_column','label') if options.get('label_column','label') in df.columns else None)
    if label: column(df,label)
    group = options.get('group_by')
    if group: column(df,group)
    text = options.get('text_column','text')
    texts = [normalized_key(x,options.get('lowercase',True)) for x in df[text].to_list()] if text in df.columns and df.schema[text]==pl.String else [None]*len(df)
    parent=list(range(len(df)))
    def root(i):
        while parent[i]!=i:
            parent[i]=parent[parent[i]];i=parent[i]
        return i
    def union(a,b): parent[root(a)]=root(b)
    for keys in ([df[group].to_list()] if group else []) + [texts]:
        seen={}
        for i,key in enumerate(keys):
            if not group and not key: continue
            if keys is texts and not key: continue
            key=json.dumps(key,sort_keys=True,default=str)
            if key in seen: union(i,seen[key])
            else: seen[key]=i
    groups=defaultdict(list)
    for i in range(len(df)): groups[root(i)].append(i)
    warnings=[]
    if all(len(g)==1 for g in groups.values()):
        # Reuse deterministic largest-remainder, per-label allocation for exact simple strata.
        with_id=df.with_row_index('__vesper_row_id')
        parts=split_frame(with_id,{'train':ratios[0],'val':ratios[1],'test':ratios[2],'seed':seed,'stratify_by':label})
        indices=[part['__vesper_row_id'].to_list() for part in parts.values()]
    else:
        rng=random.Random(seed);ordered=list(groups.values());rng.shuffle(ordered);ordered.sort(key=len,reverse=True)
        labels=df[label].to_list() if label else [None]*len(df)
        labels=[json.dumps(x,sort_keys=True,default=str) for x in labels]
        totals=Counter(labels);assigned=[Counter(),Counter(),Counter()];counts=[0,0,0];indices=[[],[],[]]
        for rows in ordered:
            composition=Counter(labels[i] for i in rows)
            def cost(j):
                if ratios[j]==0:return float('inf')
                value=0
                for key,n in composition.items():
                    target=totals[key]*ratios[j]
                    value+=((assigned[j][key]+n-target)**2-(assigned[j][key]-target)**2)/(target+1)
                target=len(df)*ratios[j]
                return value+((counts[j]+len(rows)-target)**2-(counts[j]-target)**2)/(target+1)
            j=min(range(3),key=cost);indices[j].extend(rows);assigned[j].update(composition);counts[j]+=len(rows)
        for rows in indices:rng.shuffle(rows)
        if label and any(len(set(labels[i] for i in rows))>1 for rows in ordered): warnings.append('Some groups contain multiple labels; stratification is approximate to preserve groups.')
    sets=[set(x) for x in indices]
    if any(sets[i]&sets[j] for i in range(3) for j in range(i)) or len(set.union(*sets))!=len(df): raise ValueError('Row overlap/conservation verification failed')
    for name, keys in [('normalized text',texts)]+([(group,df[group].to_list())] if group else []):
        values=[{json.dumps(keys[i],sort_keys=True,default=str) for i in rows if keys[i] is not None and keys[i]!=''} for rows in indices]
        if any(values[i]&values[j] for i in range(3) for j in range(i)):raise ValueError(f'{name} overlap verification failed')
    actual=[len(x)/len(df) if len(df) else 0 for x in indices]
    if len(df) and any(abs(a-b)>max(1/len(df),.01) for a,b in zip(actual,ratios)):warnings.append('Group/stratum sizes prevent exact requested ratios; see actual_ratios.')
    if not len(df):warnings.append('Dataset is empty; all output splits have zero rows.')
    parts={name:df[rows] if rows else df.head(0) for name,rows in zip(('train','validation','test'),indices)}
    return parts, {'seed':seed,'requested_ratios':ratios,'actual_ratios':actual,'stratify_by':label,'group_by':group,'overlap_verified':True,'groups':len(groups)}, warnings


def analyze(df, options):
    text=options.get('text_column','text');label=options.get('label_column','label');language=options.get('language_column','language')
    stats={'rows':len(df),'columns':{c:str(t) for c,t in df.schema.items()},'missing':{c:df[c].null_count()+(int(df[c].is_nan().sum()) if df.schema[c] in (pl.Float32,pl.Float64) else 0) for c in df.columns}}
    # Canonical rows support nested Parquet fields without dropping columns or coercing values.
    keys=[json.dumps(r,sort_keys=True,default=str) for r in df.iter_rows(named=True)]
    stats['duplicate_rows']=len(keys)-len(set(keys))
    warnings=[]
    if text in df.columns:
        lengths=[len(x) for x in df[text].to_list() if isinstance(x,str)]
        lengths.sort()
        stats['text_length']={'min':min(lengths,default=None),'max':max(lengths,default=None),'mean':sum(lengths)/len(lengths) if lengths else None,'p50':lengths[len(lengths)//2] if lengths else None,'p95':lengths[min(len(lengths)-1,int(len(lengths)*.95))] if lengths else None}
        stats['empty_texts']=sum(not normalize_text(x) for x in df[text].to_list())
    else: stats['text_length']=None;warnings.append(f"Text column '{text}' unavailable; text statistics not computed.")
    if label in df.columns:
        counts=Counter(json.dumps(None if isinstance(x,float) and not math.isfinite(x) else x,default=str) for x in df[label].to_list())
        stats['class_balance']=[{'label':json.loads(k),'rows':v,'fraction':v/len(df) if len(df) else 0} for k,v in counts.items()]
    else:stats['class_balance']=None;warnings.append(f"Label column '{label}' unavailable; class balance not computed.")
    if language in df.columns: stats['language_mix']=dict(Counter(str(x) for x in df[language].to_list()))
    else:stats['language_mix']=None;warnings.append(f"Language column '{language}' unavailable; no language guesses were made.")
    conflicts=defaultdict(set)
    if text in df.columns and label in df.columns:
        for row in df.select(text,label).iter_rows():conflicts[normalized_key(row[0],options.get('lowercase',True))].add(json.dumps(row[1],default=str))
    if text in df.columns:
        normalized=[normalized_key(x,options.get('lowercase',True)) for x in df[text].to_list()]
        stats['normalized_duplicate_texts']=len(normalized)-len(set(normalized))
    stats['label_noise_hints']={'conflicting_texts':sum(len(v)>1 for v in conflicts.values()),'examples':[k for k,v in conflicts.items() if len(v)>1][:5]}
    return stats,warnings


def main(payload):
    allowed={'action','path','paths','output_dir','operations','text_column','label_column','language_column','script','languages','ratios','seed','stratify_by','group_by','sample','repo_id','configs','splits','token','_legacy_cleaning_options','lowercase','script_ratio'}
    if set(payload)-allowed:raise ValueError(f'Unknown parameters: {sorted(set(payload)-allowed)}')
    action=payload['action']
    if action=='hf_download':
        from hf_fallback import download
        return download({k:v for k,v in payload.items() if k!='action'})
    if action=='arff':
        import csv,io,re
        content=Path(payload['path']).read_text(encoding='utf-8-sig')
        names=[];data=[];started=False
        for line in content.splitlines():
            stripped=line.strip()
            if not stripped or stripped.startswith('%'):continue
            if started:
                if stripped.startswith('{'):raise ValueError('Sparse ARFF requires a source-specific parser; no dense data was fabricated')
                row=next(csv.reader([line],skipinitialspace=True,strict=True))
                if len(row)!=len(names):raise ValueError('ARFF record width mismatch')
                data.append([None if v=='?' else v for v in row])
            elif stripped.lower().startswith('@attribute'):
                match=re.match(r"@attribute\s+(?:'([^']+)'|\"([^\"]+)\"|(\S+))",stripped,re.I)
                if not match:raise ValueError('Invalid ARFF attribute')
                names.append(next(x for x in match.groups() if x is not None))
            elif stripped.lower()=='@data':started=True
        if not started:raise ValueError('ARFF has no @data section')
        target=Path(payload['output_dir'])/(Path(payload['path']).stem+'.csv');target.parent.mkdir(parents=True,exist_ok=True)
        with target.open('w',newline='',encoding='utf8') as out:
            writer=csv.writer(out);writer.writerow(names);writer.writerows(data)
        return {'files':[{'path':str(target.resolve()),'rows':len(data),'bytes':target.stat().st_size}],'warnings':[]}
    if action=='web_extract':
        from html.parser import HTMLParser
        class Tables(HTMLParser):
            def __init__(self):super().__init__(convert_charrefs=True);self.tables=[];self.depth=0;self.table=[];self.row=[];self.cell=None
            def handle_starttag(self,tag,attrs):
                if tag=='table':
                    if not self.depth:self.table=[]
                    self.depth+=1
                elif self.depth==1 and tag=='tr':self.row=[]
                elif self.depth==1 and tag in ('td','th'):self.cell=[]
            def handle_data(self,data):
                if self.cell is not None:self.cell.append(data)
            def handle_endtag(self,tag):
                if self.depth==1 and tag in ('td','th') and self.cell is not None:self.row.append(' '.join(''.join(self.cell).split()));self.cell=None
                elif self.depth==1 and tag=='tr' and self.row:self.table.append(self.row);self.row=[]
                elif tag=='table':
                    if self.depth==1 and self.table:self.tables.append(self.table)
                    self.depth=max(0,self.depth-1)
        parser=Tables();parser.feed(Path(payload['path']).read_text(encoding='utf8'));directory=Path(payload['output_dir']);directory.mkdir(parents=True,exist_ok=True)
        import csv
        files=[]
        for i,table in enumerate(parser.tables):
            if len(table)<2:continue
            width=max(map(len,table));header=table[0]+['']*(width-len(table[0]));seen={};names=[]
            for n,name in enumerate(header):
                value=name or f'column_{n+1}';seen[value]=seen.get(value,0)+1;names.append(value if seen[value]==1 else value+'_'+str(seen[value]))
            target=directory/f'table-{i+1}.csv'
            with target.open('w',newline='',encoding='utf8') as stream:
                writer=csv.writer(stream);writer.writerow(names);writer.writerows(row+['']*(width-len(row)) for row in table[1:])
            files.append({'path':str(target.resolve()),'rows':len(table)-1,'bytes':target.stat().st_size})
        return {'files':files,'warnings':[]}
    if action=='extract':
        import zipfile
        directory=Path(payload['output_dir']).resolve()
        outputs=[];warnings=[]
        with zipfile.ZipFile(payload['path']) as archive:
            bad=archive.testzip()
            if bad: raise ValueError(f'ZIP CRC verification failed: {bad}')
            for item in archive.infolist():
                if item.is_dir():continue
                target=(directory/item.filename).resolve()
                if not target.is_relative_to(directory):raise ValueError(f'Unsafe archive path: {item.filename}')
                archive.extract(item,directory)
                rows=None
                try: rows=len(read_frame(str(target)))
                except Exception as error:warnings.append(f'{item.filename}: row count unavailable: {error}')
                outputs.append({'path':str(target),'rows':rows,'bytes':target.stat().st_size})
        return {'files':outputs,'warnings':warnings}
    frames=[]
    input_paths=payload.get('paths') or [payload['path']]
    for p in input_paths:frames.append(read_frame(p))
    df=pl.concat(frames,how='diagonal_relaxed') if len(frames)>1 else frames[0]
    if action=='inspect':
        samples=df.head(payload.get('sample',5)).to_dicts()
        def finite(value):
            if isinstance(value,float) and not math.isfinite(value):return None
            if isinstance(value,list):return [finite(v) for v in value]
            if isinstance(value,dict):return {k:finite(v) for k,v in value.items()}
            return value
        safe_samples=finite(samples)
        return {'files':[{'path':str(Path(p).resolve()),'rows':len(frame),'bytes':Path(p).stat().st_size} for p,frame in zip(input_paths,frames)],'rows':len(df),'columns':{c:str(t) for c,t in df.schema.items()},'sample_rows':safe_samples,'approximate':False,'warnings':[] if safe_samples==samples else ['Non-finite sample values are represented as JSON null.']}
    if action=='analyze':
        stats,warnings=analyze(df,payload);return {'stats':stats,'warnings':warnings,'files':[]}
    if action not in ('clean','split','prepare'):raise ValueError(f'Unknown action: {action}')
    report={};warnings=[]
    if action in ('clean','prepare'):
        if action=='prepare' and payload.get('text_column','text') not in df.columns and 'operations' not in payload and '_legacy_cleaning_options' not in payload:
            report={'input_rows':len(df),'output_rows':len(df),'removed_rows':0,'operations':[]}
            warnings.append('No text column found; default text cleaning was skipped. Supply text_column/operations to request text cleaning explicitly.')
        else:df,report=clean(df,payload)
    parts={'cleaned':df}
    split_report=None
    if action in ('split','prepare'):
        parts,split_report,split_warnings=split(df,payload);warnings.extend(split_warnings)
    directory=Path(payload['output_dir']).resolve();directory.mkdir(parents=True,exist_ok=True)
    outputs=[]
    for name,frame in parts.items():
        target=directory/(name+'.parquet');tmp=target.with_suffix('.parquet.tmp')
        frame.write_parquet(tmp);os.replace(tmp,target)
        outputs.append({'path':str(target),'rows':len(frame),'split':name,'bytes':target.stat().st_size})
    result={'files':outputs,'cleaning_report':report,'split_report':split_report,'warnings':warnings,'rows':len(df)}
    manifest=directory/'manifest.json';result['manifest_path']=str(manifest);manifest.write_text(json.dumps(result,default=str,indent=2),encoding='utf8')
    return result

if __name__=='__main__':
    try:print(json.dumps(main(json.loads(sys.argv[1])),default=str,ensure_ascii=False,allow_nan=False))
    except Exception as error:
        print(json.dumps({'error':str(error)}));sys.exit(1)
