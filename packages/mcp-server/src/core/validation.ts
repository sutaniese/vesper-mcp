import {sourceById} from "../sources/registry.js";
import AjvModule from "ajv";
import { McpError, ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import { listTools } from "./catalog.js";
const Ajv = AjvModule as unknown as typeof AjvModule.default;
const ajv = new Ajv({ strict: false, allErrors: true, allowUnionTypes: true });
const validators = new Map(listTools().tools.map(t => [t.name, ajv.compile(t.inputSchema)]));
export function validate(name: string, input: Record<string, any>) {
    const validator = validators.get(name);
    if (!validator) throw new McpError(ErrorCode.MethodNotFound, `Unknown tool: ${name}`);
    if (!validator(input)) throw new McpError(ErrorCode.InvalidParams, `${name}: ${ajv.errorsText(validator.errors)} ${JSON.stringify(validator.errors?.map(e=>({path:e.instancePath,...e.params})))}`);
    const args: any = input;
    const invalid = (message: string) => { throw new McpError(ErrorCode.InvalidParams, message); };
    if (args.ratios && Math.abs(args.ratios.reduce((a: number,b: number)=>a+b,0)-1)>1e-9) invalid("ratios must sum to 1");
    if (name === "vesper_job" && args.action !== "list" && !args.job_id) invalid("job_id required for status/cancel");
    if (args.operations?.includes("RequireScript") && !args.script) invalid("RequireScript requires script");
    if (args.operations?.includes("RequireLanguage") && !args.languages) invalid("RequireLanguage requires languages");
    if (args.script && args.operations && !args.operations.includes("RequireScript")) invalid("script requires RequireScript in operations");
    if (args.languages && args.operations && !args.operations.includes("RequireLanguage")) invalid("languages requires RequireLanguage in operations");
    if(args.script_ratio!==undefined&&!args.script)invalid("script_ratio requires script");
    if(args.source&&!['auto','local'].includes(args.source))sourceById(args.source);
    if(args.sources){if(args.source&&!['auto','local'].includes(args.source))invalid("Choose source or sources[], not both");for(const id of args.sources)sourceById(id);}
    if (name === "vesper_download" && args.source === "local") invalid("Use a local path with vesper_prepare; vesper_download accepts Hugging Face or Kaggle");
    if ((args.splits || args.configs) && args.source && !["auto","huggingface","hf","openml","uci","zenodo","figshare","dryad","github","ckan","arxiv","semantic-scholar"].includes(args.source)) invalid("splits/configs only apply to Hugging Face");
}
