import { it,expect,vi } from 'vitest';
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { DataIngestor } from '../src/ingestion/ingestor.js';
const require=createRequire(import.meta.url);
it('9/10: setup installs the server and core Python with visible progress before clients start, using node on Windows',()=>{
    const calls:any[]=[];
    const spawnSync=vi.fn((...args:any[])=>{calls.push(args);return {status:0};});
    const module={exports:{} as any};
    const fakeProcess={argv:[],platform:'win32',execPath:'C:\\Program Files\\nodejs\\node.exe',env:{npm_execpath:'C:\\npm\\bin\\npm-cli.js',VESPER_SERVER_PACKAGE:'C:\\release files\\server.tgz'}};
    vm.runInNewContext(fs.readFileSync('vesper-wizard/wizard.js','utf8'),{module,process:fakeProcess,console,Buffer,setTimeout,clearTimeout,URL,require:(name:string)=>name==='fs'?{...fs,existsSync:()=>true}:name==='os'?{homedir:()=> 'C:\\Users\\example'}:name==='path'?path.win32:name==='child_process'||name==='node:child_process'?{spawnSync}:name==='./runtime-common.cjs'?{findNpmCli:()=> 'C:\\npm\\bin\\npm-cli.js',rootDir:()=> 'C:\\Users\\example\\.vesper'}:name==='./client-config.cjs'?{}:name==='node:fs'?{...fs,existsSync:()=>true,mkdirSync:()=>{}}:name==='node:path'?path.win32:name==='node:os'?{homedir:()=> 'C:\\Users\\example'}:require(name)});
    module.exports.installServerRuntime();
    expect(calls).toHaveLength(2);
    expect(calls[0][0]).toBe(fakeProcess.execPath);expect(calls[0][1]).toContain('C:\\release files\\server.tgz');
    expect(calls[0][1]).toContain('install');expect(calls[0][2].stdio).toBe('inherit');expect(calls[0][2].shell).toBeUndefined();
    expect(calls[1][1][1]).toBe('--setup-runtime');expect(calls[1][2].stdio).toBe('inherit');
});
it('5: invalidates old train-only caches, caches all-split and explicit-subset downloads independently, and reports provenance',async()=>{
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'vesper-cache-'));
    const old=path.join(dir,'old-train.parquet');fs.writeFileSync(old,'old');
    const store={getDownloadStatus:()=>({status:'completed',local_path:old}),registerDownload:vi.fn()};
    const ingestor=new DataIngestor(dir,store as any);
    const calls:any[]=[];
    const fallback=vi.spyOn(ingestor as any,'hfDatasetsFallback').mockImplementation(async(...args:any[])=>{
        const [_id,target,_progress,splits]=args;calls.push(splits || 'all');fs.writeFileSync(target,'fixture');
        fs.writeFileSync(target+'.download.json',JSON.stringify({manifest_version:2,selection:splits||null,splits:splits||['train','test'],outputs:[]}));return target;
    });
    const a=await ingestor.ensureData('fixture','huggingface');
    expect(a).not.toBe(old);expect(a).toContain('_all.parquet');
    expect(await ingestor.ensureData('fixture','huggingface')).toBe(a);
    const subset=await ingestor.ensureData('fixture','huggingface',undefined,['test']);expect(subset).not.toBe(a);
    expect(await ingestor.ensureData('fixture','huggingface',undefined,['test'])).toBe(subset);
    expect(calls).toEqual(['all',['test']]);expect(fallback).toHaveBeenCalledTimes(2);
    await expect(ingestor.ensureData('fixture','kaggle',undefined,['test'])).rejects.toThrow('only for Hugging Face');
});
