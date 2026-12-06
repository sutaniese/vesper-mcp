import type SQLite from "better-sqlite3";
import { optionalImport } from "../utils/node-extras.js";
const Database = (await optionalImport<{default:typeof import("better-sqlite3")}>("better-sqlite3")).default;
import { DatasetMonitor, WebhookConfig } from "./monitoring-types.js";

export class MonitoringStore {
    private db: SQLite.Database;

    constructor(db: SQLite.Database) {
        this.db = db;
        this.init();
    }

    private init() {
        this.db.exec(`
            CREATE TABLE IF NOT EXISTS dataset_monitors (
                dataset_id TEXT PRIMARY KEY,
                enabled BOOLEAN DEFAULT 1,
                auto_reprocess BOOLEAN DEFAULT 0,
                last_checked_version TEXT,
                webhook_ids TEXT, -- JSON array
                created_at TEXT,
                updated_at TEXT
            );

            CREATE TABLE IF NOT EXISTS webhook_configs (
                id TEXT PRIMARY KEY,
                name TEXT,
                channel TEXT,
                url TEXT,
                enabled BOOLEAN DEFAULT 1
            );
        `);
    }

    saveMonitor(monitor: DatasetMonitor) {
        const upsert = this.db.prepare(`
            INSERT INTO dataset_monitors (dataset_id, enabled, auto_reprocess, last_checked_version, webhook_ids, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(dataset_id) DO UPDATE SET
                enabled=excluded.enabled,
                auto_reprocess=excluded.auto_reprocess,
                last_checked_version=excluded.last_checked_version,
                webhook_ids=excluded.webhook_ids,
                updated_at=excluded.updated_at
        `);

        upsert.run(
            monitor.dataset_id,
            monitor.enabled ? 1 : 0,
            monitor.auto_reprocess ? 1 : 0,
            monitor.last_checked_version || null,
            JSON.stringify(monitor.webhook_ids),
            monitor.created_at,
            monitor.updated_at
        );
    }

    getMonitor(datasetId: string): DatasetMonitor | null {
        const row = this.db.prepare("SELECT * FROM dataset_monitors WHERE dataset_id = ?").get(datasetId) as any;
        if (!row) return null;
        return {
            ...row,
            enabled: Boolean(row.enabled),
            auto_reprocess: Boolean(row.auto_reprocess),
            webhook_ids: JSON.parse(row.webhook_ids)
        };
    }

    getActiveMonitors(): DatasetMonitor[] {
        const rows = this.db.prepare("SELECT * FROM dataset_monitors WHERE enabled = 1").all() as any[];
        return rows.map(row => ({
            ...row,
            enabled: Boolean(row.enabled),
            auto_reprocess: Boolean(row.auto_reprocess),
            webhook_ids: JSON.parse(row.webhook_ids)
        }));
    }

    saveWebhook(config: WebhookConfig) {
        const upsert = this.db.prepare(`
            INSERT INTO webhook_configs (id, name, channel, url, enabled)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                name=excluded.name,
                url=excluded.url,
                enabled=excluded.enabled
        `);
        upsert.run(config.id, config.name, config.channel, config.url, config.enabled ? 1 : 0);
    }

    getWebhook(id: string): WebhookConfig | null {
        const row = this.db.prepare("SELECT * FROM webhook_configs WHERE id = ?").get(id) as any;
        if (!row) return null;
        return { ...row, enabled: Boolean(row.enabled) };
    }
}
