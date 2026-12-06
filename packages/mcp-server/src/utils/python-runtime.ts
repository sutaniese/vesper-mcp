import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { assertJobActive, jobSignal } from '../jobs/context.js';
const require=createRequire(import.meta.url);
const common=require('../../scripts/runtime-common.cjs');
export interface PythonModuleRequirement { module:string;packageName:string }
export function getVesperDataRoot(_buildDir=process.cwd()):string{return common.rootDir();}
export function getManagedPythonPath(_buildDir=process.cwd()):string{return common.managedPython();}
export function resolvePythonCommand(_buildDir=process.cwd()):string{return common.resolvePython().command;}
export function runPythonCommand(command:string,args:string[],timeoutMs=300000):Promise<{code:number;stdout:string;stderr:string}>{
    assertJobActive();return new Promise((resolve,reject)=>{
        const child=spawn(command,args,{signal:jobSignal(),timeout:timeoutMs,windowsHide:true,env:{...process.env,PYTHONIOENCODING:'utf-8',UV_CACHE_DIR:process.env.UV_CACHE_DIR||path.join(getVesperDataRoot(),'cache','uv'),UV_SYSTEM_CERTS:process.env.UV_SYSTEM_CERTS||'true'}});
        let stdout='',stderr='';child.stdout.on('data',d=>{stdout+=d;if(args.includes('pip'))process.stderr.write(d);});child.stderr.on('data',d=>{stderr+=d;if(args.includes('pip'))process.stderr.write(d);});
        child.on('error',reject);child.on('close',code=>resolve({code:code??1,stdout,stderr}));
    });
}
const verified=new Set<string>();
let installChain:Promise<any>=Promise.resolve();
export async function ensurePythonPackages(buildDir:string,requirements:PythonModuleRequirement[]):Promise<string>{
    let python=resolvePythonCommand(buildDir);const missing:PythonModuleRequirement[]=[];
    for(const requirement of requirements){
        const key=`${python}:${requirement.module}:${requirement.packageName}`;if(verified.has(key))continue;
        const pin=requirement.packageName.match(/^([A-Za-z0-9_.-]+)==([^=]+)$/);
        const checkCode=`import importlib.util,sys;sys.exit(1) if not importlib.util.find_spec(${JSON.stringify(requirement.module)}) else None`+(pin?`;import importlib.metadata;sys.exit(0 if importlib.metadata.version(${JSON.stringify(pin[1])})==${JSON.stringify(pin[2])} else 1)`:``);
        const check=await runPythonCommand(python,['-c',checkCode],20000);
        if(check.code===0)verified.add(key);else missing.push(requirement);
    }
    if(!missing.length)return python;
    const install=async()=>{
        assertJobActive();const uv=common.hasUv();const managed=getManagedPythonPath();
        if(!process.env.VESPER_PYTHON){
            if(!fs.existsSync(managed)){
                console.error(`[Vesper] Creating managed Python environment with ${uv?'uv':'venv'}...`);
                const made=uv?await runPythonCommand('uv',['venv','--seed','--python',python,path.dirname(path.dirname(managed))],180000):await runPythonCommand(python,['-m','venv',path.dirname(path.dirname(managed))],180000);
                if(made.code)throw new Error(`Could not create Python environment: ${made.stderr}`);
            }
            python=managed;
        }
        const packages=[...new Set(missing.map(r=>r.packageName))];console.error(`[Vesper] Installing tool-only Python extras (${uv?'uv':'pip'}): ${packages.join(', ')}`);
        const installed=uv?await runPythonCommand('uv',['pip','install','--python',python,...packages],600000):await runPythonCommand(python,['-m','pip','install','--disable-pip-version-check',...packages],600000);
        if(installed.code)throw new Error(`Python dependency installation failed: ${installed.stderr||installed.stdout}`);
        for(const r of missing)verified.add(`${python}:${r.module}:${r.packageName}`);return python;
    };
    const pending=installChain.then(install,install);installChain=pending.catch(()=>{});return pending;
}
