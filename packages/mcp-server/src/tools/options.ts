const textProperties = {
    lowercase: { type: "boolean", default: true },
    script_ratio: { type: "number", minimum: 0, maximum: 1, default: .5 },
    text_column: { type: "string", minLength: 1, default: "text" },
    label_column: { type: "string", minLength: 1, default: "label" },
    normalize_unicode: { type: "boolean", default: true },
    normalize_whitespace: { type: "boolean", default: true },
    decode_html_entities: { type: "boolean", default: true },
    deduplicate: { type: "boolean", default: true },
    drop_conflicting_labels: { type: "boolean", default: false },
    require_script: { type: "string", enum: ["cyrillic", "latin", "arabic", "greek", "hebrew", "han", "Cyrillic", "Latin", "Arabic", "Greek", "Hebrew", "Han"] },
    language_column: { type: "string", minLength: 1 },
    languages: { type: "array", minItems: 1, items: { type: "string", minLength: 1 } },
};
export const cleaningOptionsSchema = { type: "object", additionalProperties: false, properties: textProperties,
    description: "Text cleaning: HTML entity decoding, Unicode NFC, whitespace normalization, normalized-text deduplication; optionally remove ALL rows for texts with conflicting labels, require a script, or filter annotated languages. Defaults to text/label columns. Language filtering requires a language column; script filtering requires all letters in the requested script." };
export const splitConfigSchema = { type: "object", additionalProperties: false, properties: {
    train: { type: "number", minimum: 0, maximum: 1, default: .8 },
    val: { type: "number", minimum: 0, maximum: 1, default: .1 },
    test: { type: "number", minimum: 0, maximum: 1, default: .1 },
    seed: { type: "integer", default: 42 },
    stratify_by: { type: ["string", "null"], minLength: 1, description: "Label column; defaults to label when present. null disables stratification. Small strata use largest-remainder rounding." },
}, description: "Write disjoint train/val/test Parquet files with reproducible seeded shuffling. Ratios must sum to 1; defaults 0.8/0.1/0.1. Stratifies by label when present." };
const column = { type: "string", minLength: 1 };
const stringArray = { type: "array", minItems: 1, items: column };
const operationParams: Record<string, { properties: object; required?: string[] }> = {
    CleanText: { properties: textProperties }, NormalizeText: { properties: textProperties },
    RemoveDuplicates: { properties: { subset: stringArray, normalize_text: { type: "boolean" }, text_column: column } },
    DropColumns: { properties: { columns: stringArray }, required: ["columns"] },
    FillMissing: { properties: { column, method: { enum: ["mean", "median", "mode", "constant"] }, value: {} }, required: ["column"] },
    FixTypes: { properties: { column, type: { enum: ["int", "float", "string", "date"] } }, required: ["column", "type"] },
    RemoveOutliers: { properties: { column, method: { enum: ["iqr"] }, threshold: { type: "number", exclusiveMinimum: 0 } }, required: ["column"] },
    EncodeCategories: { properties: { column, method: { enum: ["label", "onehot"] } }, required: ["column"] },
    RenameTarget: { properties: { old_name: column, new_name: column }, required: ["old_name"] },
};
export const operationsSchema = { type: "array", minItems: 1, items: { oneOf: Object.entries(operationParams).map(([type, params]) => ({
    type: "object", additionalProperties: false, required: ["type"], properties: {
        type: { const: type }, reason: { type: "string" }, params: { type: "object", additionalProperties: false, ...params },
    },
})) } };
export const splitsSchema = { type: "array", minItems: 1, uniqueItems: true, items: { type: "string", minLength: 1, pattern: "^[A-Za-z0-9_-]+$" }, description: "Hugging Face source splits to download. Omit to fetch ALL splits. All shards of each split are included." };
