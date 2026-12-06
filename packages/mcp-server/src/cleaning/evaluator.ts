import { CleaningRule, RuleCondition } from "./rules.js";
import * as crypto from "crypto";

export class RuleEvaluator {
    /**
     * Checks if a record matches a rule's condition.
     */
    matches(record: Record<string, any>, condition: RuleCondition): boolean {
        const columnsToTest = condition.column === "*"
            ? Object.keys(record)
            : [condition.column];

        for (const col of columnsToTest) {
            const val = record[col];
            if (val === undefined) continue;

            if (this.testValue(val, condition)) {
                return true;
            }
        }

        return false;
    }

    /**
     * Applies a rule action to a record.
     */
    apply(record: Record<string, any>, rule: CleaningRule): Record<string, any> {
        const newRecord = { ...record };
        const action = rule.action;
        const condition = rule.condition;

        const columnsToApply = condition.column === "*"
            ? Object.keys(record)
            : [condition.column];

        for (const col of columnsToApply) {
            const val = record[col];
            if (val === undefined) continue;

            // Optional: Re-test condition per column if using wildcard
            if (condition.column === "*" && !this.testValue(val, condition)) {
                continue;
            }

            switch (action.type) {
                case "Replace":
                    if (typeof val === "string") {
                        const regex = new RegExp(action.params.pattern, "g");
                        newRecord[col] = val.replace(regex, action.params.replacement);
                    }
                    break;
                case "CustomMask":
                    if (val !== null) {
                        newRecord[col] = this.maskValue(String(val), action.params);
                    }
                    break;
                case "NormalizeText":
                    if (typeof val === "string") {
                        newRecord[col] = action.params.case === "lower"
                            ? val.toLowerCase()
                            : val.toUpperCase();
                    }
                    break;
                // Add more handlers as needed...
            }
        }

        return newRecord;
    }

    private testValue(val: any, condition: RuleCondition): boolean {
        const { operator, value } = condition;
        const strVal = String(val);

        switch (operator) {
            case "contains":
                return strVal.includes(String(value));
            case "equals":
                return val === value;
            case "starts_with":
                return strVal.startsWith(String(value));
            case "ends_with":
                return strVal.endsWith(String(value));
            case "is_null":
                return (val === null || val === undefined) === value;
            case "matches_regex":
                return new RegExp(String(value)).test(strVal);
            default:
                return false;
        }
    }

    private maskValue(val: string, params: Record<string, any>): string {
        if (params.method === "hash") {
            const salt = params.salt || "";
            return crypto.createHash("sha256").update(val + salt).digest("hex").substring(0, 12) + "...";
        }
        return "MASKED";
    }
}
