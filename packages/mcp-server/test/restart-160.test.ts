import { testPython } from "./python.js";
import {it,expect} from 'vitest';import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import {Client} from '@modelcontextprotocol/sdk/client/index.js';import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';import {fixture} from '../scripts/eval-fixture.mjs';
it('real stdio restart fails an interrupted job, instead of leaving RUNNING forever',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'vesper-restart-'));const provider=await fixture(testPython);
 const env={...process.env as Record<string,string>,VESPER_DATA_ROOT:root,VESPER_PYTHON:testPython,VESPER_HF_API_URL:provider.base,VESPER_HF_DATASETS_URL:provider.base};
 const connect=async()=>{const client=new Client({name:'restart-test',version:'1'});await client.connect(new StdioClientTransport({command:process.execPath,args:[path.resolve('build/index.js')],env,stderr:'pipe'}));return client;};
 let client=await connect();
 try{const started=await client.callTool({name:'vesper_download',arguments:{dataset:'hf:vesper-eval/slow'}});const id=started.structuredContent!.job_id;await new Promise(r=>setTimeout(r,100));await client.close();client=await connect();const polled=await client.callTool({name:'vesper_job',arguments:{action:'status',job_id:id}});expect(polled.structuredContent).toMatchObject({state:'failed',status:'failed',error:'interrupted'});}finally{await client.close();await provider.close();}
},15000);
