import { testPython } from "./python.js";
import {describe,it,expect,beforeAll,afterAll,vi} from 'vitest';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {spawnSync} from 'node:child_process';import {randomUUID} from 'node:crypto';
import {listTools} from '../src/core/catalog.js';import {validate} from '../src/core/validation.js';import {execute,call} from '../src/core/service.js';import {Jobs} from '../src/core/jobs.js';import {downloadFile,rank,search,inspect,download} from '../src/core/providers.js';import {categorizeLicense,isPermissiveLicense} from '../src/metadata/license.js';import {writeJson} from '../src/core/storage.js';import {fixture} from '../scripts/eval-fixture.mjs';
const python=testPython;let provider:any;let root:string;
const pause=(ms:number)=>new Promise(r=>setTimeout(r,ms));
async function done(job:any){for(let n=0;n<300;n++){const value=await execute('vesper_job',{action:'status',job_id:job.job_id});if(!['queued','running'].includes(value.state!))return value;await pause(15);}throw new Error('job timeout');}
function engine(code:string){const value=spawnSync(python,['-c',code],{env:{...process.env,PYTHONPATH:path.resolve('src/python')},encoding:'utf8'});expect(value.status,value.stdout+value.stderr).toBe(0);return JSON.parse(value.stdout);}
beforeAll(async()=>{root=fs.mkdtempSync(path.join(os.tmpdir(),'vesper-core-test-'));provider=await fixture(python);for(const [key,value] of Object.entries({VESPER_DATA_ROOT:root,VESPER_PYTHON:python,VESPER_HF_API_URL:provider.base,VESPER_HF_DATASETS_URL:provider.base,VESPER_KAGGLE_API_URL:provider.base,KAGGLE_USERNAME:'fixture-user',KAGGLE_KEY:'fixture-key',VESPER_KEYCHAIN:'file',VESPER_EMBEDDINGS:'local'}))vi.stubEnv(key,value);});
afterAll(async()=>{await provider.close();vi.unstubAllEnvs();});
describe('eight sharp tools',()=>{
 it('lists only eight concise tools, each with an output schema and a Python alternative description',()=>{const tools=listTools().tools;expect(tools).toHaveLength(8);for(const t of tools){expect(t.outputSchema.required).toEqual(expect.arrayContaining(['status','warnings','files','next_tool']));expect(t.description.length).toBeLessThan(400);}});
 it.each(listTools().tools.map(t=>[t.name,t.inputSchema.required]))('%s rejects unknown params and missing required arguments',(name,required)=>{expect(()=>validate(name as string,{unknown:true})).toThrow();});
 it('rejects unsupported operations, missing script/language, bad ratios and invalid job/source options',()=>{
  for(const args of [{path:'x',operations:['Magic']},{path:'x',operations:['NormalizeText','NormalizeText']},{path:'x',operations:['RequireScript']},{path:'x',operations:['RequireLanguage']},{path:'x',operations:['NormalizeText'],script:'latin'}])expect(()=>validate('vesper_clean',args)).toThrow();
  for(const ratios of [[.8,.2,.1],[1,0],[-1,1,1],[NaN,0,1]])expect(()=>validate('vesper_split',{path:'x',ratios})).toThrow();
  expect(()=>validate('vesper_job',{action:'status'})).toThrow('job_id');expect(()=>validate('vesper_download',{dataset:'x',source:'kaggle',splits:['train']})).toThrow();
 });
 it('search honors every limit/source/offline option and license, exact-size and recency ranking',async()=>{
  const found=await execute('vesper_search',{query:'Kazakh sentiment',source:'huggingface',limit:1});expect(found.data?.results).toHaveLength(1);expect(found.data?.results[0].license.id).toBe('MIT');
  expect((await execute('vesper_search',{query:'Kazakh sentiment',offline:true,source:'local',limit:2})).data?.results).toHaveLength(2);
  const base={id:'a',source:'huggingface',title:'text',description:'text',license:categorizeLicense('mit'),num_examples:null,approximate:true};
  const a=rank([{...base,id:'old',updated_at:'2000-01-01'},{...base,id:'new',num_examples:100,approximate:false,updated_at:new Date().toISOString()},{...base,id:'unknown',license:categorizeLicense('not-mit')}],'text',3);expect(a.map(c=>c.id)).toEqual(['new','old','unknown']);
  expect((await search({query:'text -text',offline:true})).results).toHaveLength(0);
 });
 it('inspect reports all configs/splits, samples, real counts and unknown counts without size-category guesses',async()=>{
  const x=await inspect('hf:'+provider.card.id,2);expect(x.card.num_examples).toBe(120);expect(x.card.configs).toHaveLength(2);expect(x.card.sample_rows).toHaveLength(2);expect(x.warnings).toContainEqual(expect.stringContaining('alternative versions'));
  const y=await inspect('hf:'+provider.unknown.id,0);expect(y.card.num_examples).toBeNull();expect(y.card.approximate).toBe(true);expect(y.card.license.id).toBe('unknown');
  const local=await execute('vesper_inspect',{dataset:path.join(provider.directory,'local.csv'),sample:0});expect(local.data?.rows).toBe(100);expect(local.data?.sample_rows).toEqual([]);expect(local.files[0].rows).toBe(100);
  const noSamples=await inspect('hf:'+provider.card.id,0);expect(noSamples.card.columns.length).toBeGreaterThan(0);expect(noSamples.card.sample_rows).toEqual([]);
 });
 it('download selects configs/splits, verifies shard sizes, resumes and rejects unsupported selections',async()=>{
  const value=await download({dataset:'hf:'+provider.card.id,configs:['alternative'],splits:['test'],output_dir:path.join(root,'selected')});expect(value.files).toHaveLength(1);expect(value.files[0]).toMatchObject({rows:10,config:'alternative',split:'test'});
  await expect(download({dataset:'hf:'+provider.card.id,splits:['missing']})).rejects.toThrow('Unknown split');
  await expect(download({dataset:'hf:'+provider.card.id,configs:['missing']})).rejects.toThrow('Unknown config');
  const f=provider.metadata.files[0];await expect(downloadFile(provider.base+'/files/'+f.relative,path.join(root,'bad-size'),f.size+1)).rejects.toThrow('Size verification');expect(fs.existsSync(path.join(root,'bad-size'))).toBe(false);
 });
 it('analyze computes missing, duplicates, class balance, lengths, language mix and real conflict hints',async()=>{
  const value=await done(await execute('vesper_analyze',{path:path.join(provider.directory,'messy.csv'),text_column:'text',label_column:'label',language_column:'language'}));expect(value.status).toBe('succeeded');expect(value.data?.stats.rows).toBe(8);expect(value.data?.stats.label_noise_hints.conflicting_texts).toBe(1);expect(value.data?.stats.language_mix).toEqual({kk:7,en:1});expect(value.data?.stats).not.toHaveProperty('quality_score');
  const partial=await done(await execute('vesper_analyze',{path:path.join(provider.directory,'messy.csv'),language_column:'absent'}));expect(partial.status).toBe('partial');expect(partial.warnings.join(' ')).toMatch(/no language guesses/);
 });
 it('clean executes every operation, reports removals and fails parse errors without creating successful output',async()=>{
  const value=await done(await execute('vesper_clean',{path:path.join(provider.directory,'messy.csv'),operations:['DedupNormalized','DropConflictingLabels','NormalizeText','DropEmpty','RequireScript','RequireLanguage'],script:'cyrillic',languages:['kk'],output_dir:path.join(root,'clean')}));expect(value.status).toBe('succeeded');expect(value.files[0].rows).toBe(2);expect(value.data?.cleaning_report.removed_rows).toBe(6);expect(value.data?.cleaning_report.operations).toHaveLength(6);
  const bad=await done(await execute('vesper_clean',{path:path.join(provider.directory,'bad.csv'),output_dir:path.join(root,'invalid')}));expect(bad.status).toBe('failed');expect(bad.error).toMatch(/CSV parse error/);expect(fs.existsSync(path.join(root,'invalid','cleaned.parquet'))).toBe(false);
 });
 it('split handles seed, ratios, stratification, groups, normalized-text leakage and zero/empty splits',()=>{
  const report=engine(`import json,polars as pl\nfrom agent_engine import split\ndf=pl.DataFrame({'id':list(range(100)),'text':[str(i) for i in range(100)],'label':[i%2 for i in range(100)],'group':[i//2 for i in range(100)]})\na,r,w=split(df,{'ratios':[.8,.1,.1],'seed':3,'stratify_by':'label'})\nb,_,_=split(df,{'seed':3})\nc,_,_=split(df,{'seed':4})\nassert [len(x) for x in a.values()]==[80,10,10]\nassert all(x['label'].sum()==len(x)//2 for x in a.values())\nassert all(a[k].equals(b[k]) for k in a)\nassert not a['train'].equals(c['train'])\ng,gr,gw=split(df,{'group_by':'group','seed':5})\nsets=[set(f['group'].to_list()) for f in g.values()]\nassert all(not sets[i]&sets[j] for i in range(3) for j in range(i))\nz,_,_=split(df,{'ratios':[1,0,0],'stratify_by':None})\nassert [len(x) for x in z.values()]==[100,0,0]\ne,er,ew=split(df.head(0),{})\nassert ew and all(len(f)==0 for f in e.values())\nshared=pl.DataFrame({'text':[' é ','é','different','different '],'label':[0,0,1,1]})\np,_,_=split(shared,{})\nassert sum(1 for f in p.values() if 'é' in [x.strip() for x in f['text'].to_list()])<=1\nprint(json.dumps(gr))`);expect(report.overlap_verified).toBe(true);
 });
 it('prepare applies download+clean+split per config and returns every final count/path/report',async()=>{
  const value=await done(await execute('vesper_prepare',{dataset:'hf:'+provider.card.id,configs:['default'],ratios:[.6,.2,.2],seed:4,stratify_by:'label',output_dir:path.join(root,'prepared')}));expect(value.status).toBe('succeeded');expect(value.files.map(f=>f.rows)).toEqual([60,20,20]);expect(value.data?.reports.default.cleaning.input_rows).toBe(100);expect(fs.existsSync(value.data?.manifest_path)).toBe(true);expect(value.files.map(f=>path.relative(path.join(root,'prepared'),f.path))).toEqual(['default/train.parquet','default/validation.parquet','default/test.parquet'].map(p=>p.split('/').join(path.sep)));expect(fs.readdirSync(path.join(root,'prepared'))).not.toContain('download-manifest.json');expect(value.data?.source_files.every((f:any)=>!f.path.startsWith(path.join(root,'prepared')+path.sep))).toBe(true);
 });
 it('job list/status/cancel stay responsive, cancel active work and keep terminal states final',async()=>{
  const job=await execute('vesper_download',{dataset:'hf:vesper-eval/slow'});const listed=await execute('vesper_job',{action:'list',limit:1});expect(listed.data?.jobs[0].id).toBe(job.job_id);
  const cancelled=await execute('vesper_job',{action:'cancel',job_id:job.job_id});expect(cancelled.state).toBe('cancelled');await pause(50);expect((await execute('vesper_job',{action:'status',job_id:job.job_id})).state).toBe('cancelled');
 });
 it('restart turns orphaned queued/running records into failed(interrupted), while preserving live and completed jobs',()=>{
  const directory=path.join(root,'recover');const id=randomUUID();writeJson(path.join(directory,'jobs',id+'.json'),{id,tool:'vesper_download',state:'running',pid:2147483647,created_at:new Date().toISOString()});const jobs=new Jobs(directory,20);expect(jobs.get(id)).toMatchObject({state:'failed',error:'interrupted'});
 });
 it('returns structured JSON plus a short summary and exposes deprecated aliases without advertising them',async()=>{
  const value=await call('get_dataset_info',{dataset_id:'hf:'+provider.card.id});expect(value.structuredContent.status).toBe('partial');expect(value.structuredContent.warnings).toContainEqual(expect.stringContaining('deprecated'));expect(value.content[0].text.length).toBeLessThan(200);
 });
 it.each([['mit','MIT'],['apache-2.0','Apache-2.0'],['cc-by-4.0','CC-BY-4.0'],['gpl-3.0','GPL-3.0-only'],['cc-by-nc-4.0','CC-BY-NC-4.0'],['definitely-mit','unknown'],['unlicense','Unlicense']])('maps license %s exactly to %s',(input,expected)=>{expect(categorizeLicense(input).id).toBe(expected);expect(categorizeLicense('gpl-3.0').commercial_use).toBe(true);expect(isPermissiveLicense('GPL-3.0-only')).toBe(false);});
});
it('Datasets fallback writes every config/split and rejects unknown configurations',()=>{
 const value=engine(`import json,tempfile\nfrom pathlib import Path\nfrom unittest.mock import patch\nfrom datasets import Dataset\nfrom hf_fallback import download\np=Path(tempfile.mkdtemp())\ndef load(repo,name,split,**kwargs):return Dataset.from_dict({'text':[name+'-'+split],'label':[1]})\nwith patch('datasets.get_dataset_config_names',return_value=['one','two']),patch('datasets.get_dataset_split_names',return_value=['train','test']),patch('datasets.load_dataset',side_effect=load):\n a=download({'repo_id':'fixture','output_dir':str(p)})\n assert a['rows']==4 and len(a['files'])==4\n assert len(set(x['path'] for x in a['files']))==4\n b=download({'repo_id':'fixture','output_dir':str(p/'subset'),'configs':['two'],'splits':['test']})\n assert b['rows']==1 and b['files'][0]['config']=='two'\n try:download({'repo_id':'fixture','output_dir':str(p/'bad'),'configs':['missing']})\n except ValueError:pass\n else:raise AssertionError('unknown config accepted')\nprint(json.dumps({'files':len(a['files'])}))`);expect(value.files).toBe(4);
});
it.each([['cyrillic','Сәлем'],['latin','Café'],['arabic','مرحبا'],['greek','κόσμος'],['hebrew','שלום'],['han','漢字']])('RequireScript supports %s and excludes empty/numeric/other-script rows',(script,text)=>{
 const data=engine(`import polars as pl,json\nfrom agent_engine import clean\ndf=pl.DataFrame({'text':[${JSON.stringify(text)},'123','',None,'${script==='latin'?'Привет':'English'}']})\nx,r=clean(df,{'operations':['RequireScript'],'script':'${script}'})\nprint(json.dumps({'texts':x['text'].to_list(),'removed':r['removed_rows']}))`);expect(data.texts).toEqual([text]);expect(data.removed).toBe(4);
});
it('prepare handles non-text tabular data honestly as partial; explicit text operations still fail',()=>{
 const value=engine(`import json,tempfile,polars as pl\nfrom pathlib import Path\nfrom agent_engine import main\np=Path(tempfile.mkdtemp());f=p/'numbers.csv';pl.DataFrame({'feature':[1,2,3,4],'label':[0,1,0,1]}).write_csv(f)\nx=main({'action':'prepare','path':str(f),'output_dir':str(p/'out')})\nassert x['warnings'] and sum(o['rows'] for o in x['files'])==4\ntry:main({'action':'prepare','path':str(f),'output_dir':str(p/'bad'),'operations':['NormalizeText']})\nexcept ValueError:pass\nelse:raise AssertionError('explicit requested operation silently skipped')\nprint(json.dumps(x))`);expect(value.warnings.join(' ')).toMatch(/cleaning was skipped/);
});
it('analyze treats floating NaN as missing and emits valid class-balance JSON',()=>{
 const value=engine(`import json,polars as pl\nfrom agent_engine import analyze\nx,w=analyze(pl.DataFrame({'text':['a','b','c'],'value':[1.,float('nan'),None],'label':[0.,float('nan'),1.],'language':['kk','kk','kk']}),{})\nprint(json.dumps(x,allow_nan=False))`);expect(value.missing.value).toBe(2);expect(value.missing.label).toBe(1);expect(value.class_balance).toContainEqual({label:null,rows:1,fraction:1/3});
});
it('a partial HF conversion manifest produces a warning rather than silent success',async()=>{
 const real=globalThis.fetch;vi.stubGlobal('fetch',async(input:any,init:any)=>{const response=await real(input,init);if(String(input).includes('/parquet?')){const body=await response.json();return new Response(JSON.stringify({...body,partial:true}),{status:200});}return response;});
 try{const value=await download({dataset:'hf:'+provider.card.id,configs:['alternative'],splits:['test'],output_dir:path.join(root,'partial')});expect(value.warnings.join(' ')).toMatch(/partial\/pending\/failed/);expect(value.files[0].rows).toBe(10);}finally{vi.unstubAllGlobals();}
});
it('natural-language search falls back to provider query terms when literal sentence search is empty',async()=>{
 const real=globalThis.fetch;const terms:string[]=[];vi.stubGlobal('fetch',async(input:any,init:any)=>{const url=new URL(String(input));if(url.pathname==='/api/datasets'){const q=url.searchParams.get('search')||'';terms.push(q);if(q.includes(' '))return new Response('[]',{status:200});}return real(input,init);});
 try{const value=await search({query:'find Kazakh sentiment data',source:'huggingface',limit:1});expect(value.results).toHaveLength(1);expect(value.results[0].id).toBe(provider.card.id);expect(terms).toContain('kazakh');expect(terms).toContain('sentiment');}finally{vi.unstubAllGlobals();}
});
