import { testPython } from "./python.js";
import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { validateToolArguments } from "../src/tools/validation.js";
import { listTools } from "../src/tools/catalog.js";
import { cardCounts, sizeCounts, normalizeStoredMetadata, refreshHFCounts } from "../src/metadata/hf-counts.js";
import { categorizeLicense } from "../src/metadata/license.js";
const python = testPython;
const root = path.resolve('src/python');
function run(code: string) {
    const p = spawnSync(python, ['-c', code], { env: { ...process.env, PYTHONPATH: root }, encoding: 'utf8' });
    expect(p.status, p.stderr + p.stdout).toBe(0);
    return JSON.parse(p.stdout.trim().split('\n').at(-1)!);
}
describe('data pipeline regressions', () => {
    it('1: writes reproducible stratified train/val/test Parquet outputs and counts every row', () => {
        const out = run(`
import polars as pl, tempfile, json
from pathlib import Path
from prepare_pipeline import prepare
p=Path(tempfile.mkdtemp())
df=pl.DataFrame({'id': list(range(100)), 'text': ['Текст '+str(i) for i in range(100)], 'label': [i%2 for i in range(100)]})
f=p/'input.parquet';df.write_parquet(f)
a=prepare({'input_path':str(f),'output_dir':str(p/'a'),'dataset_id':'x','cleaning_options':{},'split_config':{'train':.6,'val':.2,'test':.2,'seed':5,'stratify_by':'label'}})
b=prepare({'input_path':str(f),'output_dir':str(p/'b'),'dataset_id':'x','split_config':{'train':.6,'val':.2,'test':.2,'seed':5,'stratify_by':'label'}})
frames=[pl.read_parquet(x['path']) for x in a['outputs']]
assert [len(d) for d in frames]==[60,20,20]
assert all(d['label'].sum()==len(d)//2 for d in frames)
assert len(set(i for d in frames for i in d['id']))==100
assert all(pl.read_parquet(x['path']).equals(pl.read_parquet(y['path'])) for x,y in zip(a['outputs'],b['outputs']))
assert Path(a['manifest_path']).is_file()
print(json.dumps(a))`);
        expect(out.outputs.map((x: any) => x.rows)).toEqual([60, 20, 20]);
    });
    it('2: normalizes entities/NFC/whitespace, removes conflicts before dedup, filters script/language and reports reasons', () => {
        const report = run(`
import polars as pl, json
from text_pipeline import clean_text, normalize_text
assert normalize_text(' e\\u0301 &amp;\\n x ')== 'é & x'
df=pl.DataFrame({'text':['Привет\\nмир',' Привет мир ','Конфликт','Конфликт','English','Текст','123'],'label':[1,1,0,1,1,0,1],'language':['ru','ru','ru','ru','en','kk','ru']})
x,r=clean_text(df,{'drop_conflicting_labels':True,'require_script':'cyrillic','languages':['ru']})
assert x['text'].to_list()==['Привет мир']
print(json.dumps(r))`);
        expect(report).toMatchObject({ input_rows: 7, output_rows: 1, removed_rows: 6, removed_by_reason: { conflicting_labels: 2, normalized_duplicates: 1, script_filter: 2, language_filter: 1 } });
    });
    it('2/3: cleaner CLI reports counts and fails unsupported operations and params without writing output', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vesper-clean-'));
        const file = path.join(dir, 'input.csv');
        fs.writeFileSync(file, 'text,label\nПривет,1\n Привет ,1\n');
        const call = (ops: any) => spawnSync(python, [path.join(root, 'cleaner.py'), file, JSON.stringify(ops)], { encoding: 'utf8' });
        const bad = call([{ type: 'DoesNotExist', params: {} }]);
        expect(bad.status).toBe(1); expect(fs.existsSync(path.join(dir, 'input_cleaned.csv'))).toBe(false);
        expect(call([{ type: 'RemoveDuplicates', params: { typo: true } }]).status).toBe(1);
        const good = call([{ type: 'CleanText', params: {} }]);
        expect(good.status, good.stdout).toBe(0);
        expect(JSON.parse(good.stdout).report).toMatchObject({ removed_rows: 1, output_rows: 1 });
    });
    it('3: rejects unknown top-level/nested fields, malformed options, unsupported methods and invalid ratios', () => {
        for (const args of [ { query:'x', typo:1 }, {query:'x', cleaning_options:{ typo:true }}, {query:'x', split_config:{stratfy:'label'}}, {query:'x', split_config:{train:.9,val:.2,test:.1}}, {query:'x', download_images:true}, {query:'x', splits:[] } ])
            expect(() => validateToolArguments('prepare_dataset', args)).toThrow();
        expect(() => validateToolArguments('custom_clean', {dataset_id:'x',operations:[{type:'RemoveDuplicates',params:{typo:true}}]})).toThrow();
        expect(() => validateToolArguments('custom_clean', {dataset_id:'x',operations:[{type:'FixTypes',params:{column:'x',type:'magic'}}]})).toThrow();
        expect(() => validateToolArguments('custom_clean', {dataset_id:'x'})).toThrow();
    });
    it('5: downloads every source split by default, explicit subsets, no implicit row cap, and rejects missing splits', () => {
        const report = run(`
import json,tempfile
from pathlib import Path
from unittest.mock import patch
from datasets import Dataset
from hf_fallback import download
p=Path(tempfile.mkdtemp())
sizes={'train':45000,'validation':8548,'test':8500}
# Real Dataset/Parquet export; mock only network access.
def load(repo_id,split,**kwargs): return Dataset.from_dict({'text':['x']*sizes[split],'label':[1]*sizes[split]})
with patch('datasets.get_dataset_config_names',return_value=['default']),patch('datasets.get_dataset_split_names',return_value=list(sizes)),patch('datasets.load_dataset',side_effect=load) as loader:
 a=download({'repo_id':'fixture','output_path':str(p/'all.parquet')})
 assert a['rows']==62048 and len(a['outputs'])==3
 assert all(x['rows']==sizes[x['split']] for x in a['outputs'])
 b=download({'repo_id':'fixture','output_path':str(p/'test.parquet'),'splits':['test']})
 assert b['rows']==8500 and b['splits']==['test']
 try: download({'repo_id':'fixture','output_path':str(p/'bad.parquet'),'splits':['missing']})
 except ValueError: pass
 else: raise AssertionError('unknown split accepted')
print(json.dumps(a))`);
        expect(report.rows).toBe(62048); expect(report.splits).toEqual(['train', 'validation', 'test']);
    });
    it('6: never converts a size category to 55,000, avoids summing configs, and repairs cached estimates', async () => {
        expect(cardCounts({size_categories:['10K<n<100K']}).total).toBe(0);
        expect(cardCounts({dataset_info:[{config_name:'default',splits:[{name:'train',num_examples:36591}]},{config_name:'copy',splits:[{name:'train',num_examples:36591}]}]}).total).toBe(36591);
        const ds = normalizeStoredMetadata({id:'blinoff/kinopoisk',source:'huggingface',total_examples:55000,splits:[],license:{id:'unknown'}} as any);
        expect(ds.total_examples).toBe(0);
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ok:true,json:async()=>({size:{configs:[{config:'default',num_rows:36591}],splits:[{config:'default',split:'train',num_rows:36591}]}})}));
        await refreshHFCounts(ds); expect(ds.total_examples).toBe(36591); expect(ds.row_count_version).toBe(2);
        vi.unstubAllGlobals();
    });
    it('7/8: unknown licenses are explicit and tool descriptions recommend native preparation with reports', () => {
        expect(categorizeLicense(undefined)).toMatchObject({id:'unknown',category:'unknown'});
        expect(categorizeLicense(' ')).toMatchObject({id:'unknown',category:'unknown'});
        for (const name of ['custom_clean','prepare_dataset']) {
            const t = listTools().tools.find(t=>t.name===name)!;
            expect(t.description).toMatch(/Prefer/); expect(t.description).toMatch(/report/);
        }
    });
});
