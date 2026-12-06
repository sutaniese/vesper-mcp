import { normalizeStoredMetadata } from "./hf-counts.js";
import { assertJobActive } from "../jobs/context.js";
import type SQLite from "better-sqlite3";
import { optionalImport } from "../utils/node-extras.js";
const Database = (await optionalImport<{default:typeof import("better-sqlite3")}>("better-sqlite3")).default;
import { DatasetMetadata } from "./types.js";
import { Job } from "../jobs/types.js";
import path from "path";
import fs from "fs";

export class MetadataStore {
    public db: SQLite.Database;

    constructor(dbPath: string) {
        // Ensure data directory exists
        const dir = path.dirname(dbPath);
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }

        this.db = new Database(dbPath);
        this.init();
        this.migrate();
    }

    private migrate() {
        // Add install_path if missing
        try {
            this.db.exec("ALTER TABLE datasets ADD COLUMN install_path TEXT");
            console.error("[MetadataStore] Migrated: Added install_path column");
        } catch (e) {
            // Probably already exists
        }
    }

    private init() {
        // Create table with all columns if it doesn't exist
        this.db.exec(`
      CREATE TABLE IF NOT EXISTS datasets (
        id TEXT PRIMARY KEY,
        source TEXT, -- 'huggingface', 'kaggle', 'uci', etc.
        name TEXT,
        description TEXT,
        downloads INTEGER,
        likes INTEGER,
        stars INTEGER,
        tags TEXT, -- JSON string
        license_id TEXT,
        license_category TEXT,
        quality_score INTEGER,
        has_train_split BOOLEAN,
        total_examples INTEGER,
        total_size_mb REAL,
        is_safe_source BOOLEAN,
        is_structured BOOLEAN,
        last_updated TEXT,
        quality_warnings TEXT, -- JSON array string
        metadata_json TEXT, -- Full metadata as JSON
        install_path TEXT -- Path to locally installed data
      );

      CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY,
        type TEXT,
        status TEXT,
        priority INTEGER DEFAULT 0,
        progress INTEGER DEFAULT 0,
        status_text TEXT,
        result_url TEXT,
        error TEXT,
        attempts INTEGER DEFAULT 0,
        max_attempts INTEGER DEFAULT 3,
        created_at TEXT,
        updated_at TEXT,
        metadata TEXT
      );

      CREATE TABLE IF NOT EXISTS local_files (
        id TEXT PRIMARY KEY,
        local_path TEXT,
        status TEXT, -- 'downloading', 'completed', 'failed'
        size_bytes INTEGER,
        last_checked TEXT,
        error TEXT
      );

      CREATE TABLE IF NOT EXISTS jobs_archive (
        id TEXT PRIMARY KEY,
        type TEXT,
        status TEXT,
        priority INTEGER DEFAULT 0,
        progress INTEGER DEFAULT 0,
        status_text TEXT,
        result_url TEXT,
        error TEXT,
        attempts INTEGER DEFAULT 0,
        max_attempts INTEGER DEFAULT 3,
        created_at TEXT,
        updated_at TEXT,
        metadata TEXT
      );
    `);

        // Migrate existing tables: add new columns if they don't exist
        const tableInfo = this.db.prepare("PRAGMA table_info(datasets)").all() as any[];
        const existingColumns = new Set(tableInfo.map(col => col.name));

        const migrations = [
            { column: "stars", type: "INTEGER DEFAULT 0" },
            { column: "total_examples", type: "INTEGER" },
            { column: "total_size_mb", type: "REAL" },
            { column: "is_safe_source", type: "BOOLEAN DEFAULT 1" },
            { column: "is_structured", type: "BOOLEAN DEFAULT 0" },
            { column: "domain", type: "TEXT" },
            { column: "source", type: "TEXT DEFAULT 'huggingface'" },
            { column: "quality_warnings", type: "TEXT" }
        ];

        for (const migration of migrations) {
            if (!existingColumns.has(migration.column)) {
                console.error(`[MetadataStore] Migrating: adding column ${migration.column}`);
                this.db.exec(`ALTER TABLE datasets ADD COLUMN ${migration.column} ${migration.type}`);
            }
        }

        // Job migrations
        const jobTableInfo = this.db.prepare("PRAGMA table_info(jobs)").all() as any[];
        const existingJobColumns = new Set(jobTableInfo.map(col => col.name));

        const jobMigrations = [
            { column: "priority", type: "INTEGER DEFAULT 0" },
            { column: "attempts", type: "INTEGER DEFAULT 0" },
            { column: "max_attempts", type: "INTEGER DEFAULT 3" }
        ];

        for (const migration of jobMigrations) {
            if (!existingJobColumns.has(migration.column)) {
                console.error(`[MetadataStore] Migrating Job: adding column ${migration.column}`);
                this.db.exec(`ALTER TABLE jobs ADD COLUMN ${migration.column} ${migration.type}`);
            }
        }

        // Get updated column list after migrations
        const updatedTableInfo = this.db.prepare("PRAGMA table_info(datasets)").all() as any[];
        const allColumns = new Set(updatedTableInfo.map(col => col.name));

        // Create indexes (only if columns exist)
        const indexes = [
            { name: "idx_license_category", table: "datasets", column: "license_category" },
            { name: "idx_quality_score", table: "datasets", column: "quality_score" },
            { name: "idx_downloads", table: "datasets", column: "downloads" },
            { name: "idx_has_train_split", table: "datasets", column: "has_train_split" },
            { name: "idx_is_safe_source", table: "datasets", column: "is_safe_source" },
            { name: "idx_is_structured", table: "datasets", column: "is_structured" },
            { name: "idx_domain", table: "datasets", column: "domain" },
            { name: "idx_jobs_status", table: "jobs", column: "status" },
            { name: "idx_jobs_created", table: "jobs", column: "created_at" },
            { name: "idx_jobs_archive_created", table: "jobs_archive", column: "created_at" }
        ];

        for (const idx of indexes) {
            // For datasets table, check if column exists first
            if (idx.table === "datasets" && !allColumns.has(idx.column)) continue;

            try {
                this.db.exec(`CREATE INDEX IF NOT EXISTS ${idx.name} ON ${idx.table}(${idx.column})`);
            } catch (e) {
                // Ignore index errors
            }
        }
    }

    saveDataset(dataset: DatasetMetadata) {
        assertJobActive();
        // If the incoming dataset is incomplete, check if we already have a complete one
        if (dataset.is_incomplete) {
            const existing = this.getDataset(dataset.id);
            if (existing && !existing.is_incomplete) {
                // Already have better data, only update stats
                const updateStats = this.db.prepare(`
                    UPDATE datasets SET
                        downloads = ?,
                        likes = ?,
                        stars = ?,
                        last_updated = ?
                    WHERE id = ?
                `);
                updateStats.run(
                    dataset.downloads,
                    dataset.likes,
                    dataset.stars || 0,
                    dataset.last_updated,
                    dataset.id
                );
                return;
            }
        }

        const stmt = this.db.prepare(`
      INSERT INTO datasets (
        id, source, name, description, downloads, likes, stars, tags, 
        license_id, license_category, quality_score, 
        has_train_split, total_examples, total_size_mb,
        is_safe_source, is_structured, last_updated, 
        quality_warnings, metadata_json, install_path
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        source=excluded.source,
        name=excluded.name,
        description=excluded.description,
        downloads=excluded.downloads,
        likes=excluded.likes,
        stars=excluded.stars,
        tags=excluded.tags,
        license_id=excluded.license_id,
        license_category=excluded.license_category,
        quality_score=excluded.quality_score,
        has_train_split=excluded.has_train_split,
        total_examples=excluded.total_examples,
        total_size_mb=excluded.total_size_mb,
        is_safe_source=excluded.is_safe_source,
        is_structured=excluded.is_structured,
        last_updated=excluded.last_updated,
        quality_warnings=excluded.quality_warnings,
        metadata_json=excluded.metadata_json,
        install_path=excluded.install_path
    `);

        stmt.run(
            dataset.id,
            dataset.source,
            dataset.name,
            dataset.description,
            dataset.downloads,
            dataset.likes,
            dataset.stars || 0,
            JSON.stringify(dataset.tags),
            dataset.license.id,
            dataset.license.category,
            dataset.quality_score,
            dataset.has_train_split ? 1 : 0,
            dataset.total_examples,
            dataset.total_size_mb || null,
            dataset.is_safe_source ? 1 : 0,
            dataset.is_structured ? 1 : 0,
            dataset.last_updated,
            JSON.stringify(dataset.quality_warnings || []),
            JSON.stringify(dataset),
            dataset.install_path || null
        );
    }

    public updateInstallPath(id: string, path: string) {
        this.db.prepare("UPDATE datasets SET install_path = ? WHERE id = ?").run(path, id);
    }

    getDataset(id: string): DatasetMetadata | null {
        const row = this.db.prepare("SELECT metadata_json, install_path FROM datasets WHERE id = ?").get(id) as { metadata_json: string, install_path: string | null } | undefined;
        if (!row) return null;
        const metadata = normalizeStoredMetadata(JSON.parse(row.metadata_json) as DatasetMetadata);
        metadata.install_path = row.install_path || undefined;
        return metadata;
    }

    getAllDatasets(): DatasetMetadata[] {
        const rows = this.db.prepare("SELECT metadata_json FROM datasets").all() as { metadata_json: string }[];
        return rows.map(r => normalizeStoredMetadata(JSON.parse(r.metadata_json)));
    }

    beginTransaction() {
        this.db.exec("BEGIN");
    }

    commit() {
        this.db.exec("COMMIT");
    }

    rollback() {
        this.db.exec("ROLLBACK");
    }

    search(options: {
        licenseCategories?: string[],
        minQualityScore?: number,
        limit?: number
    }): DatasetMetadata[] {
        let query = "SELECT metadata_json FROM datasets WHERE 1=1";
        const params: any[] = [];

        if (options.licenseCategories && options.licenseCategories.length > 0) {
            const placeholders = options.licenseCategories.map(() => "?").join(",");
            query += ` AND license_category IN (${placeholders})`;
            params.push(...options.licenseCategories);
        }

        if (options.minQualityScore !== undefined) {
            query += " AND quality_score >= ?";
            params.push(options.minQualityScore);
        }

        query += " ORDER BY quality_score DESC";

        if (options.limit) {
            query += " LIMIT ?";
            params.push(options.limit);
        }

        const rows = this.db.prepare(query).all(...params) as { metadata_json: string }[];
        return rows.map(r => normalizeStoredMetadata(JSON.parse(r.metadata_json)));
    }

    saveJob(job: Job) {
        const upsert = this.db.prepare(`
            INSERT INTO jobs (id, type, status, priority, progress, status_text, result_url, error, attempts, max_attempts, created_at, updated_at, metadata)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                status=excluded.status,
                priority=excluded.priority,
                progress=excluded.progress,
                status_text=excluded.status_text,
                result_url=excluded.result_url,
                error=excluded.error,
                attempts=excluded.attempts,
                max_attempts=excluded.max_attempts,
                updated_at=excluded.updated_at,
                metadata=excluded.metadata
        `);

        upsert.run(
            job.id,
            job.type,
            job.status,
            job.priority,
            job.progress,
            job.status_text,
            job.result_url || null,
            job.error || null,
            job.attempts,
            job.max_attempts,
            job.created_at,
            job.updated_at,
            job.metadata || null
        );
    }

    getJob(id: string): Job | null {
        const row = this.db.prepare("SELECT * FROM jobs WHERE id = ?").get(id) as Job | undefined;
        return row || null;
    }

    /**
     * Register or update a local file record
     */
    registerDownload(id: string, localPath: string, status: 'downloading' | 'completed' | 'failed', sizeBytes?: number, error?: string) {
        const upsert = this.db.prepare(`
            INSERT INTO local_files (id, local_path, status, size_bytes, last_checked, error)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                local_path=excluded.local_path,
                status=excluded.status,
                size_bytes=excluded.size_bytes,
                last_checked=excluded.last_checked,
                error=excluded.error
        `);

        upsert.run(
            id,
            localPath,
            status,
            sizeBytes || 0,
            new Date().toISOString(),
            error || null
        );
    }

    /**
     * Get download status and path for a dataset
     */
    getDownloadStatus(id: string) {
        return this.db.prepare("SELECT * FROM local_files WHERE id = ?").get(id) as {
            id: string,
            local_path: string,
            status: string,
            size_bytes: number,
            last_checked: string,
            error: string | null
        } | undefined;
    }

    /**
     * Archive old jobs to the cold storage table.
     * @param days Age in days
     */
    archiveOldJobs(days: number): number {
        const cutoff = new Date();
        cutoff.setDate(cutoff.getDate() - days);
        const cutoffStr = cutoff.toISOString();

        return this.db.transaction(() => {
            // Copy to archive
            this.db.prepare(`
                INSERT OR IGNORE INTO jobs_archive 
                SELECT * FROM jobs 
                WHERE created_at < ?
            `).run(cutoffStr);

            // Delete from active jobs
            const info = this.db.prepare(`
                DELETE FROM jobs 
                WHERE created_at < ?
            `).run(cutoffStr);

            return info.changes;
        })();
    }

    /**
     * Perform database maintenance (VACUUM, ANALYZE).
     */
    optimize() {
        console.error("[MetadataStore] Running database optimization (VACUUM, ANALYZE)...");
        this.db.exec("VACUUM");
        this.db.exec("ANALYZE");
    }

    /**
     * Delete all datasets from a specific source
     */
    deleteBySource(source: string): number {
        const info = this.db.prepare("DELETE FROM datasets WHERE source = ?").run(source);
        console.error(`[MetadataStore] Deleted ${info.changes} datasets from source: ${source}`);
        return info.changes;
    }

    /**
     * Get all dataset IDs from a specific source
     */
    getDatasetIdsBySource(source: string): string[] {
        const rows = this.db.prepare("SELECT id FROM datasets WHERE source = ?").all(source) as { id: string }[];
        return rows.map(r => r.id);
    }

    close() {
        this.db.close();
    }
}
