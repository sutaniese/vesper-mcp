import {getKey} from '../config/keys.js';
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { ensurePythonPackages } from "../utils/python-runtime.js";
import { assertJobActive, jobSignal } from "../jobs/context.js";
export async function python(action: string, options: Record<string, any>): Promise<any> {
    const command=await ensurePythonPackages(fileURLToPath(new URL("..",import.meta.url)),[{module:"polars",packageName:"polars==1.2.1"},...(action==="hf_download"?[{module:"datasets",packageName:"datasets>=2.20,<4"},{module:"pyarrow",packageName:"pyarrow>=15,<20"}]:[])]);
    assertJobActive();
    return new Promise((resolve,reject)=>{
        const child=spawn(command,[fileURLToPath(new URL("../python/agent_engine.py",import.meta.url)),JSON.stringify({action,...options})],{signal:jobSignal(),timeout:900_000,env:{...process.env,PYTHONIOENCODING:"utf-8",...(action==="hf_download"&&getKey("hf")?{HF_TOKEN:getKey("hf")}:{})}});
        let out="",err="";child.stdout.on("data",d=>out+=d);child.stderr.on("data",d=>err+=d);
        child.on("error",reject);child.on("close",code=>{
            let value:any;try{value=JSON.parse(out);}catch{reject(new Error(err||`Invalid Python response: ${out.slice(0,500)}`));return;}
            if(code!==0||value.error)reject(new Error(value.error||err||`Python exited ${code}`));else resolve(value);
        });
    });
}
