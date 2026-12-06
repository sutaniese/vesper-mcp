import type SQLite from "better-sqlite3";
import { optionalImport } from "../utils/node-extras.js";
const Database = (await optionalImport<{default:typeof import("better-sqlite3")}>("better-sqlite3")).default;
import { AuditEvent, ComplianceCheckResult, ConsentRecord } from "./types.js";

export class ComplianceStore {
    private db: SQLite.Database;

    constructor(db: SQLite.Database) {
        this.db = db;
        this.init();
    }

    private init() {
        this.db.exec(`
            CREATE TABLE IF NOT EXISTS audit_logs (
                id TEXT PRIMARY KEY,
                user_id TEXT,
                dataset_id TEXT,
                operation TEXT,
                timestamp TEXT,
                details TEXT
            );

            CREATE TABLE IF NOT EXISTS compliance_checks (
                dataset_id TEXT,
                standard TEXT,
                passed BOOLEAN,
                issues TEXT, -- JSON array
                timestamp TEXT,
                PRIMARY KEY (dataset_id, standard)
            );

            CREATE TABLE IF NOT EXISTS consent_records (
                dataset_id TEXT PRIMARY KEY,
                consent_obtained BOOLEAN,
                source TEXT,
                last_verified TEXT
            );
        `);
    }

    saveAudit(event: AuditEvent) {
        const stmt = this.db.prepare(`
            INSERT INTO audit_logs (id, user_id, dataset_id, operation, timestamp, details)
            VALUES (?, ?, ?, ?, ?, ?)
        `);
        stmt.run(event.id, event.user_id, event.dataset_id, event.operation, event.timestamp, event.details);
    }

    getAuditLogs(datasetId?: string): AuditEvent[] {
        let query = "SELECT * FROM audit_logs";
        const params: any[] = [];
        if (datasetId) {
            query += " WHERE dataset_id = ?";
            params.push(datasetId);
        }
        query += " ORDER BY timestamp DESC";
        return this.db.prepare(query).all(...params) as AuditEvent[];
    }

    saveCheck(result: ComplianceCheckResult) {
        const stmt = this.db.prepare(`
            INSERT INTO compliance_checks (dataset_id, standard, passed, issues, timestamp)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(dataset_id, standard) DO UPDATE SET
                passed=excluded.passed,
                issues=excluded.issues,
                timestamp=excluded.timestamp
        `);
        stmt.run(
            result.dataset_id,
            result.standard,
            result.passed ? 1 : 0,
            JSON.stringify(result.issues),
            result.timestamp
        );
    }

    saveConsent(record: ConsentRecord) {
        const stmt = this.db.prepare(`
            INSERT INTO consent_records (dataset_id, consent_obtained, source, last_verified)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(dataset_id) DO UPDATE SET
                consent_obtained=excluded.consent_obtained,
                source=excluded.source,
                last_verified=excluded.last_verified
        `);
        stmt.run(record.dataset_id, record.consent_obtained ? 1 : 0, record.source, record.last_verified);
    }

    getConsent(datasetId: string): ConsentRecord | null {
        const row = this.db.prepare("SELECT * FROM consent_records WHERE dataset_id = ?").get(datasetId) as any;
        if (!row) return null;
        return { ...row, consent_obtained: Boolean(row.consent_obtained) };
    }
}
