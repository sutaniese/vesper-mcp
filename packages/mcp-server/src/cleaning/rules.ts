import { OperationType } from "./types.js";

export type RuleOperator = "contains" | "equals" | "starts_with" | "ends_with" | "is_null" | "matches_regex";

export interface RuleCondition {
    column: string;
    operator: RuleOperator;
    value?: any;
}

export interface RuleAction {
    type: OperationType | "CustomMask" | "Replace";
    params: Record<string, any>;
}

export interface CleaningRule {
    id: string;
    name: string;
    description: string;
    condition: RuleCondition;
    action: RuleAction;
}

export interface RuleSet {
    id: string;
    name: string;
    domain?: "healthcare" | "finance" | "nlp" | "general";
    rules: CleaningRule[];
}

// --- Domain Presets ---

export const NLP_PRESET: RuleSet = {
    id: "preset-nlp",
    name: "NLP Data Prep",
    domain: "nlp",
    rules: [
        {
            id: "nlp-1",
            name: "Normalize Case",
            description: "Convert all text to lowercase",
            condition: { column: "*", operator: "is_null", value: false }, // Apply to all non-null if type is string (logic in evaluator)
            action: { type: "NormalizeText", params: { case: "lower" } }
        },
        {
            id: "nlp-2",
            name: "Remove URLs",
            description: "Strip http/https links",
            condition: { column: "*", operator: "contains", value: "http" },
            action: { type: "Replace", params: { pattern: "https?://\\S+", replacement: "" } }
        }
    ]
};

export const HEALTHCARE_PRESET: RuleSet = {
    id: "preset-healthcare",
    name: "Healthcare (HIPAA) Prep",
    domain: "healthcare",
    rules: [
        {
            id: "hc-1",
            name: "Mask Emails",
            description: "Identify and mask email addresses",
            condition: { column: "*", operator: "contains", value: "@" },
            action: { type: "CustomMask", params: { method: "hash", salt: "vesper-pii" } }
        },
        {
            id: "hc-2",
            name: "Normalize Dates",
            description: "Ensure ISO-8601 for DOB/Admit dates",
            condition: { column: "date", operator: "is_null", value: false },
            action: { type: "FixTypes", params: { type: "date" } }
        }
    ]
};

export const FINANCE_PRESET: RuleSet = {
    id: "preset-finance",
    name: "Financial Data Prep",
    domain: "finance",
    rules: [
        {
            id: "fin-1",
            name: "Currency Cleanup",
            description: "Remove currency symbols and parse as float",
            condition: { column: "amount", operator: "matches_regex", value: "[\\$\\€\\£]" },
            action: { type: "FixTypes", params: { type: "float", strip: "[^0-9\\.]" } }
        }
    ]
};
