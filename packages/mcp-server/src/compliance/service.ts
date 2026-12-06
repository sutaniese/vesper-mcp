import { DatasetMetadata } from "../metadata/types.js";
import { ComplianceCheckResult, ComplianceStandard, AuditEvent } from "./types.js";
import { ComplianceStore } from "./store.js";
import { v4 as uuidv4 } from "uuid";

export class ComplianceService {
    constructor(private store: ComplianceStore) { }

    async verifyGDPR(dataset: DatasetMetadata): Promise<ComplianceCheckResult> {
        const issues: string[] = [];

        // 1. Check for PII metadata flag
        if (dataset.has_personal_data) {
            issues.push("Dataset explicitly flagged as containing personal data.");
        }

        // 2. Check quality warnings for PII
        if (dataset.quality_warnings) {
            const piiWarnings = dataset.quality_warnings.filter(w =>
                w.toLowerCase().includes("pii") || w.toLowerCase().includes("personal")
            );
            if (piiWarnings.length > 0) {
                issues.push(...piiWarnings);
            }
        }

        // 3. Check for consent record
        const consent = this.store.getConsent(dataset.id);
        if (!consent || !consent.consent_obtained) {
            issues.push("No valid consent record found for this dataset.");
        }

        const result: ComplianceCheckResult = {
            dataset_id: dataset.id,
            standard: "GDPR",
            passed: issues.length === 0,
            issues,
            timestamp: new Date().toISOString()
        };

        this.store.saveCheck(result);
        return result;
    }

    async verifyHIPAA(dataset: DatasetMetadata): Promise<ComplianceCheckResult> {
        const issues: string[] = [];

        // 1. De-identification check (simulated)
        // If domain is medical but no de-identification flag exists
        if (dataset.domain === "healthcare" || dataset.domain === "medical") {
            if (dataset.has_personal_data) {
                issues.push("Medical dataset contains personal data (not de-identified).");
            }
        }

        const result: ComplianceCheckResult = {
            dataset_id: dataset.id,
            standard: "HIPAA",
            passed: issues.length === 0,
            issues,
            timestamp: new Date().toISOString()
        };

        this.store.saveCheck(result);
        return result;
    }

    logOperation(userId: string, datasetId: string, operation: string, metadata: any = {}) {
        const event: AuditEvent = {
            id: uuidv4(),
            user_id: userId,
            dataset_id: datasetId,
            operation,
            timestamp: new Date().toISOString(),
            details: JSON.stringify(metadata)
        };
        this.store.saveAudit(event);
    }

    exportAuditLog(datasetId?: string): string {
        const logs = this.store.getAuditLogs(datasetId);
        if (logs.length === 0) return "No audit logs found.";

        const header = "ID,Timestamp,User,Operation,Dataset,Details\n";
        const rows = logs.map(l =>
            `${l.id},${l.timestamp},${l.user_id},${l.operation},${l.dataset_id},"${l.details.replace(/"/g, '""')}"`
        ).join("\n");

        return header + rows;
    }
}
