import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { getVesperDataRoot } from '../utils/python-runtime.js';
const require=createRequire(import.meta.url);
const safeConfig=require('../../scripts/client-config.cjs');
export interface AgentConfig {
    name:string;
    path:string;
    format:'json-mcpServers'|'json-servers'|'toml';
    serverType:'stdio'|'http';
}
/** Compatibility facade. Every configuration path uses the same parse/backup/atomic-write rules as setup. */
export class ConfigManager {
    private getAllAgents():AgentConfig[]{
        return safeConfig.clients(process.env.VESPER_CONFIG_HOME||os.homedir()).map((client:any)=>({
            name:client.name,path:client.path,format:client.format==='toml'?'toml':client.key==='servers'?'json-servers':'json-mcpServers',serverType:'stdio',
        }));
    }
    detectIDEs():AgentConfig[]{return this.getAllAgents().filter(agent=>fs.existsSync(agent.path)||fs.existsSync(path.dirname(agent.path)));}
    async installTo(agent:AgentConfig):Promise<boolean>{
        try{
            if(agent.serverType!=='stdio')throw new Error('Automatic config supports the local stdio server only.');
            const report=safeConfig.writeClient({name:agent.name,path:agent.path,...(agent.format==='toml'?{format:'toml'}:{key:agent.format==='json-servers'?'servers':'mcpServers'})},{
                command:process.execPath,args:[fileURLToPath(new URL('../../build/index.js',import.meta.url))],env:{VESPER_DATA_ROOT:getVesperDataRoot()},
            });
            console.log(`[Vesper setup] ${report.client}: ${report.path}${report.backup?` (backup: ${report.backup})`:''}`);return true;
        }catch(error:any){console.error(`[Vesper setup] ${agent.name}: ${error.message}`);return false;}
    }
    async installToAll():Promise<{success:string[];failed:string[]}>{
        const success:string[]=[],failed:string[]=[];
        for(const agent of this.detectIDEs())(await this.installTo(agent)?success:failed).push(agent.name);
        return {success,failed};
    }
}
