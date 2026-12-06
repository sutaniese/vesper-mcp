import { performance } from "node:perf_hooks";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";
export async function probe(entry=fileURLToPath(new URL('../index.js',import.meta.url))){
    const started=performance.now();const client=new Client({name:'vesper-doctor',version:'1'});
    const transport=new StdioClientTransport({command:process.execPath,args:[entry],env:{...process.env as Record<string,string>},stderr:'pipe'});
    let stderr='';transport.stderr?.on('data',d=>stderr+=d.toString());
    try{await client.connect(transport,{timeout:1500});const initialize_ms=Math.round(performance.now()-started);const tools=await client.listTools();return {version:client.getServerVersion()?.version,initialize_ms,tools:tools.tools.length,roundtrip_ms:Math.round(performance.now()-started)};}
    catch(error:any){throw new Error(`MCP initialize/tools/list failed: ${error.message} ${stderr.slice(-500)}. Rerun npx -y @vespermcp/setup.`);}
    finally{await client.close();}
}
