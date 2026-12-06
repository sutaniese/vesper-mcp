import { describe, it, expect, vi, afterEach } from 'vitest';
import { JobManager } from '../src/jobs/manager.js';
import { withDeadline, jobSignal } from '../src/jobs/context.js';
import { SearchEngine } from '../src/search/engine.js';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
const require = createRequire(import.meta.url);
const pause = (ms:number) => new Promise(r=>setTimeout(r,ms));
function manager(timeout=1000) {
    (JobManager as any).instance=undefined;
    vi.stubEnv('VESPER_JOB_TIMEOUT_MS',String(timeout));
    const jobs=new Map();
    const store={ saveJob:(j:any)=>jobs.set(j.id,{...j}),getJob:(id:string)=>jobs.get(id) };
    const m=JobManager.getInstance(store as any,{recordJobSuccess:vi.fn(),recordJobFailure:vi.fn()} as any);
    return {m,jobs};
}
afterEach(()=>vi.unstubAllEnvs());
describe('job lifecycle and startup',()=>{
    it('4: cancels active work, rejects late completion/progress, removes queued jobs, and releases worker capacity',async()=>{
        const {m,jobs}=manager();m.setConcurrency(1);
        let signal:AbortSignal|undefined;let finish:(v:string)=>void=()=>{};
        m.on('processJob',(_job,execute)=>void execute(async()=>{signal=jobSignal();return new Promise<string>(r=>finish=r);}));
        const active=m.createJob('prepare');const queued=m.createJob('clean');
        m.cancelJob(queued.id);m.cancelJob(active.id);
        await pause(15);expect(signal?.aborted).toBe(true);
        finish('late.parquet');m.updateJob(active.id,{status:'completed',progress:100});await pause(10);
        expect(jobs.get(active.id).status).toBe('cancelled');expect(jobs.get(queued.id).status).toBe('cancelled');
        expect(m.cancelJob(active.id).status).toBe('cancelled');
        expect(()=>m.cancelJob('missing')).toThrow('Job not found');
        m.removeAllListeners('processJob');m.on('processJob',(_j,execute)=>void execute(async()=> 'next.parquet'));
        const next=m.createJob('prepare');await pause(15);expect(jobs.get(next.id).status).toBe('completed');
    });
    it('4: times out stuck work and does not retry or leave RUNNING forever',async()=>{
        const {m,jobs}=manager(25);
        m.on('processJob',(_job,execute)=>void execute(async()=>new Promise(()=>{})));
        const j=m.createJob('prepare');await pause(80);
        expect(jobs.get(j.id)).toMatchObject({status:'failed'});expect(jobs.get(j.id).error).toMatch(/timed out/);
    });
    it('4: times out an inline search and aborts its signal',async()=>{
        let signal:AbortSignal|undefined;
        await expect(withDeadline(async()=>{signal=jobSignal();return new Promise(()=>{});},10)).rejects.toThrow('timed out');
        expect(signal?.aborted).toBe(true);
    });
    it('7: ranks otherwise equivalent unknown-license datasets below known licenses',async()=>{
        const known={id:'known',source:'huggingface',name:'sentiment',description:'sentiment reviews',tags:[],task:'text-classification',license:{id:'mit',category:'safe'},languages:[]};
        const unknown={...known,id:'unknown',license:{id:'unknown',category:'unknown'}};
        const engine=new SearchEngine({getDataset:(id:string)=>id==='known'?known:unknown} as any,{search:()=>[{id:'unknown',score:.9},{id:'known',score:.9}]} as any,{embed:async()=>new Float32Array(2)} as any);
        const results=await engine.search('sentiment',{enableJIT:false});
        expect(results.map(x=>x.id)).toEqual(['known','unknown']);
    });
    it('9/11: initializes and lists tools in a fresh home with unavailable Python; reports package version',async()=>{
        const dir=fs.mkdtempSync(path.join(os.tmpdir(),'vesper-startup-'));
        const executable=path.join(dir,'vespermcp.js');fs.symlinkSync(path.resolve('build/index.js'),executable);
        const transport=new StdioClientTransport({command:process.execPath,args:[executable],env:{...process.env as Record<string,string>,HOME:dir,VESPER_DATA_ROOT:path.join(dir,'data'),VESPER_PYTHON:path.join(dir,'python-does-not-exist')},stderr:'pipe'});
        let stderr='';transport.stderr?.on('data',d=>stderr+=d.toString());
        const client=new Client({name:'regression',version:'1'});
        try {
            await client.connect(transport,{timeout:5000});
            expect(client.getServerVersion()?.version).toBe(JSON.parse(fs.readFileSync('package.json','utf8')).version);
            const list=await client.listTools();expect(list.tools.some(t=>t.name==='vesper_job')).toBe(true);
            expect(fs.existsSync(path.join(dir,'data'))).toBe(false);
            expect(stderr).not.toMatch(/Installing|Loading embedding|Database path/);
            await expect(client.callTool({name:'prepare_dataset',arguments:{query:'x',typo:1}})).rejects.toThrow(/typo/);
        } finally {await client.close();}
    },10000);
    it('10: writes timeout 180 and updates Codex TOML idempotently without duplicating env blocks or touching other servers',()=>{
        const wizard=require('../vesper-wizard/wizard.js');
        const entry={command:'C:\\Program Files\\nodejs\\node.exe',args:['C:\\Users\\a\\server.js'],env:{VESPER_API_KEY:'x',VESPER_API_URL:'https://example.com'}};
        const original='[mcp_servers.vesper]\ncommand = "old"\nstartup_timeout_sec = 5\n[mcp_servers.vesper.env]\nOLD = "x"\n[mcp_servers.other]\ncommand = "other"\n';
        const a=wizard.upsertTomlMcpVesperBlock(original,entry);const b=wizard.upsertTomlMcpVesperBlock(a,entry);
        expect(b).toBe(a);expect(a.match(/startup_timeout_sec = 180/g)?.length).toBe(1);expect(a).toContain('[mcp_servers.other]\ncommand = "other"');expect(a).not.toContain('OLD');
        expect(a.match(/\[mcp_servers.vesper.env\]/g)?.length).toBe(1);expect(a).toContain('C:\\\\Program Files');
    });
});
it('4: polling expires persisted RUNNING jobs left by a previous server process',()=>{
    const {m,jobs}=manager(1000);
    const job={id:'orphan',type:'prepare',status:'running',created_at:new Date(Date.now()-10000).toISOString()};
    jobs.set(job.id,job);expect(m.getJob(job.id)?.status).toBe('failed');expect(m.getJob(job.id)?.error).toContain('timed out');
});
it('4: deadlines terminate an active child process',async()=>{
    let exited=false;
    await expect(withDeadline(()=>new Promise((_resolve,reject)=>{
        const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{signal:jobSignal()});
        child.on('error',reject);child.on('close',()=>{exited=true;});
    }),30)).rejects.toThrow(/timed out/);
    for(let i=0;i<40 && !exited;i++)await pause(10);
    expect(exited).toBe(true);
});
