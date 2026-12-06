export type ComplianceStandard = "GDPR" | "HIPAA";

export interface ComplianceCheckResult {
    standard: ComplianceStandard;
    passed: boolean;
    issues: string[];
    timestamp: string;
    dataset_id: string;
}

export interface AuditEvent {
    id: string;
    user_id: string;
    dataset_id: string;
    operation: string; // "Export", "Clean", "Fusion", "Monitor"
    timestamp: string;
    details: string; // JSON string for specific metadata
}

export interface ConsentRecord {
    dataset_id: string;
    consent_obtained: boolean;
    source: string; // e.g. "manual", "contract", "metadata"
    last_verified: string;
}
