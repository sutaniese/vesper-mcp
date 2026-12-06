import AjvModule from "ajv";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { listTools } from "./catalog.js";
const Ajv = AjvModule as unknown as typeof AjvModule.default;
const ajv = new Ajv({ allErrors: true, strict: false, allowUnionTypes: true });
function closeObjects(schema: any): any {
    if (!schema || typeof schema !== "object") return schema;
    if (Array.isArray(schema)) return schema.map(closeObjects);
    const result = Object.fromEntries(Object.entries(schema).map(([key, value]) => [key, closeObjects(value)]));
    if (schema.type === "object" && schema.properties) result.additionalProperties = false;
    return result;
}
const aliases: Record<string, string> = { fuse_datasets: "fuse", "vesper.fuse": "fuse", "vesper.extract_web": "vesper_extract_web", get_lineage: "lineage", diff_lineage_versions: "lineage", analyze_quality: "quality_analyze", analyze_image_quality: "quality_analyze", analyze_media_quality: "quality_analyze", generate_quality_report: "quality_analyze" };
const validators = new Map(listTools().tools.map(tool => {
    const schema = closeObjects(tool.inputSchema);
    schema.properties.api_key = { type: "string" };
    return [tool.name, ajv.compile(schema)];
}));
export function validateToolArguments(name: string, args: Record<string, unknown>) {
    const validate = validators.get(aliases[name] || name);
    if (!validate) throw new McpError(ErrorCode.MethodNotFound, `Unknown tool: ${name}`);
    if (!validate(args)) throw new McpError(ErrorCode.InvalidParams, `Invalid ${name} parameters: ${ajv.errorsText(validate.errors, { separator: "; " })}; ${JSON.stringify(validate.errors?.map(error => ({ path: error.instancePath, ...error.params })))}`);
    if (name === "prepare_dataset" && args.split_config) {
        const c = args.split_config as any;
        if (Math.abs((c.train ?? .8) + (c.val ?? .1) + (c.test ?? .1) - 1) > 1e-9)
            throw new McpError(ErrorCode.InvalidParams, "split_config train/val/test ratios must sum to 1");
    }
    if (name === "custom_clean" && (!!args.operations === !!args.cleaning_options))
        throw new McpError(ErrorCode.InvalidParams, "Supply exactly one of operations or cleaning_options");
    if (args.splits && name === "unified_dataset_api" && args.operation !== "download")
        throw new McpError(ErrorCode.InvalidParams, "splits is only supported for download");
}
