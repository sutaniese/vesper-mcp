import { refreshHFCounts } from "./metadata/hf-counts.js";
// --- Dataset ID Normalization ---
function normalize_dataset_id(dataset_id: string): string {
    const trimmed = dataset_id.trim();
    const sourceMatch = trimmed.match(/^(kaggle|huggingface|hf|openml|dataworld):/i);
    let id = trimmed.replace(/^(kaggle|huggingface|hf|openml|dataworld):/i, "");
    // Replace / and : with _ for filesystem safety
    id = id.replace(/[\\/:]/g, "_");
    if (!sourceMatch) {
        return id;
    }

    const source = sourceMatch[1].toLowerCase() === "hf" ? "huggingface" : sourceMatch[1].toLowerCase();
    return `${source}_${id}`;
}

function getDatasetIdAliases(dataset_id: string): string[] {
    const trimmed = dataset_id.trim();
    const aliases = new Set<string>([trimmed]);
    const sourceMatch = trimmed.match(/^(kaggle|huggingface|hf|openml|dataworld):/i);

    if (sourceMatch) {
        const stripped = trimmed.replace(/^(kaggle|huggingface|hf|openml|dataworld):/i, "");
        aliases.add(stripped);
        if (sourceMatch[1].toLowerCase() === "hf") {
            aliases.add(`huggingface:${stripped}`);
        }
    } else {
        aliases.add(`kaggle:${trimmed}`);
        aliases.add(`huggingface:${trimmed}`);
        aliases.add(`hf:${trimmed}`);
        aliases.add(`openml:${trimmed}`);
        aliases.add(`dataworld:${trimmed}`);
    }

    return Array.from(aliases);
}

function toSafeDatasetPathFragment(dataset_id: string): string {
    return normalize_dataset_id(dataset_id);
}
// --- Dataset Registry Helpers ---
function getRegistryPath() {
    return path.join(dataRoot, "registry.json");
}

function readRegistry(): Array<{ dataset_id: string; local_path: string; status: string }> {
    const registryPath = getRegistryPath();
    if (!fs.existsSync(registryPath)) return [];
    try {
        const raw = fs.readFileSync(registryPath, "utf-8");
        return JSON.parse(raw);
    } catch {
        return [];
    }
}

function writeRegistry(entries: Array<{ dataset_id: string; local_path: string; status: string }>) {
    const registryPath = getRegistryPath();
    fs.writeFileSync(registryPath, JSON.stringify(entries, null, 2));
}

function upsertRegistry(dataset_id: string, local_path: string, status: string) {
    const aliases = getDatasetIdAliases(dataset_id).map(normalize_dataset_id);
    const norm_id = aliases[0];
    console.error(`[Registry] Writing key: ${norm_id}`);
    const entries = readRegistry();
    const idx = entries.findIndex(e => aliases.includes(e.dataset_id || (e as any).id));
    if (idx >= 0) {
        entries[idx] = { dataset_id: norm_id, local_path, status };
    } else {
        entries.push({ dataset_id: norm_id, local_path, status });
    }
    writeRegistry(entries);
}

function getRegistryEntry(dataset_id: string) {
    const aliases = getDatasetIdAliases(dataset_id).map(normalize_dataset_id);
    console.error(`[Registry] Lookup keys: ${aliases.join(", ")}`);
    return readRegistry().find(e => aliases.includes((e.dataset_id || (e as any).id)));
}

type LineageStep = {
    step: string;
    at: string;
    params?: Record<string, any>;
    metrics?: Record<string, any>;
};

type DatasetLineageVersion = {
    version: number;
    dataset_id: string;
    created_at: string;
    triggered_by: {
        tool: string;
        agent_id?: string;
        pipeline_id?: string;
        api_key?: string;
    };
    input?: {
        dataset_id?: string;
        query?: string;
        source_path?: string;
        source_urls?: string[];
    };
    output?: {
        local_path?: string;
        rows?: number;
        columns?: number;
        format?: string;
        size_mb?: number;
        quality_score?: number;
        schema_before?: {
            rows?: number;
            columns?: string[];
            dtypes?: Record<string, string>;
        };
        schema_after?: {
            rows?: number;
            columns?: string[];
            dtypes?: Record<string, string>;
        };
    };
    sources?: Array<{
        source: string;
        url?: string;
        at?: string;
    }>;
    steps: LineageStep[];
};

type DatasetLineageRecord = {
    dataset_id_base: string;
    latest_version: number;
    updated_at: string;
    versions: DatasetLineageVersion[];
};

function getLineageDir(): string {
    const p = path.join(dataRoot, "lineage");
    if (!fs.existsSync(p)) fs.mkdirSync(p, { recursive: true });
    return p;
}

function toBaseDatasetId(datasetId: string): string {
    const safe = normalize_dataset_id(String(datasetId || "").trim());
    return safe.replace(/_v\d+$/i, "");
}

function getLineageRecordPath(datasetIdBase: string): string {
    return path.join(getLineageDir(), `${toBaseDatasetId(datasetIdBase)}.lineage.json`);
}

function readLineageRecord(datasetIdBase: string): DatasetLineageRecord {
    const p = getLineageRecordPath(datasetIdBase);
    if (!fs.existsSync(p)) {
        return {
            dataset_id_base: toBaseDatasetId(datasetIdBase),
            latest_version: 0,
            updated_at: new Date().toISOString(),
            versions: [],
        };
    }
    try {
        return JSON.parse(fs.readFileSync(p, "utf-8")) as DatasetLineageRecord;
    } catch {
        return {
            dataset_id_base: toBaseDatasetId(datasetIdBase),
            latest_version: 0,
            updated_at: new Date().toISOString(),
            versions: [],
        };
    }
}

function writeLineageRecord(record: DatasetLineageRecord) {
    const p = getLineageRecordPath(record.dataset_id_base);
    fs.writeFileSync(p, JSON.stringify(record, null, 2));
}

function appendLineageVersion(input: {
    datasetIdBase: string;
    tool: string;
    requestArgs?: Record<string, any>;
    outputPath?: string;
    output?: Record<string, any>;
    sources?: Array<{ source: string; url?: string; at?: string }>;
    steps?: LineageStep[];
}): { datasetVersionId: string; version: number; lineagePath: string } {
    const base = toBaseDatasetId(input.datasetIdBase);
    const record = readLineageRecord(base);
    if (input.outputPath) {
        const existing = record.versions.find(v => v.output?.local_path === input.outputPath);
        if (existing) {
            return { datasetVersionId: existing.dataset_id, version: existing.version, lineagePath: getLineageRecordPath(base) };
        }
    }
    const version = (record.latest_version || 0) + 1;
    const datasetVersionId = `${base}_v${version}`;
    const now = new Date().toISOString();

    const outputPath = input.outputPath;
    let sidecarPath: string | undefined;
    if (outputPath && fs.existsSync(outputPath)) {
        sidecarPath = `${outputPath}.lineage.json`;
    }

    const v: DatasetLineageVersion = {
        version,
        dataset_id: datasetVersionId,
        created_at: now,
        triggered_by: {
            tool: input.tool,
            agent_id: input.requestArgs?.agent_id ? String(input.requestArgs.agent_id) : undefined,
            pipeline_id: input.requestArgs?.pipeline_id ? String(input.requestArgs.pipeline_id) : undefined,
            api_key: input.requestArgs?.api_key ? String(input.requestArgs.api_key) : undefined,
        },
        input: {
            dataset_id: input.requestArgs?.dataset_id ? String(input.requestArgs.dataset_id) : undefined,
            query: input.requestArgs?.query ? String(input.requestArgs.query) : undefined,
            source_path: input.requestArgs?.file_path ? String(input.requestArgs.file_path) : undefined,
            source_urls: Array.isArray(input.requestArgs?.source_urls)
                ? input.requestArgs.source_urls.map((u: any) => String(u))
                : undefined,
        },
        output: {
            local_path: outputPath,
            rows: typeof input.output?.rows === "number" ? input.output.rows : undefined,
            columns: typeof input.output?.columns === "number" ? input.output.columns : undefined,
            format: typeof input.output?.format === "string" ? input.output.format : undefined,
            size_mb: typeof input.output?.size_mb === "number" ? input.output.size_mb : undefined,
            quality_score: typeof input.output?.quality_score === "number" ? input.output.quality_score : undefined,
            schema_before: input.output?.schema_before && typeof input.output.schema_before === "object"
                ? {
                    rows: typeof input.output.schema_before.rows === "number" ? input.output.schema_before.rows : undefined,
                    columns: Array.isArray(input.output.schema_before.columns) ? input.output.schema_before.columns.map((c: any) => String(c)) : undefined,
                    dtypes: input.output.schema_before.dtypes && typeof input.output.schema_before.dtypes === "object"
                        ? Object.fromEntries(Object.entries(input.output.schema_before.dtypes).map(([k, v]) => [String(k), String(v)]))
                        : undefined,
                }
                : undefined,
            schema_after: input.output?.schema_after && typeof input.output.schema_after === "object"
                ? {
                    rows: typeof input.output.schema_after.rows === "number" ? input.output.schema_after.rows : undefined,
                    columns: Array.isArray(input.output.schema_after.columns) ? input.output.schema_after.columns.map((c: any) => String(c)) : undefined,
                    dtypes: input.output.schema_after.dtypes && typeof input.output.schema_after.dtypes === "object"
                        ? Object.fromEntries(Object.entries(input.output.schema_after.dtypes).map(([k, v]) => [String(k), String(v)]))
                        : undefined,
                }
                : undefined,
        },
        sources: input.sources || [],
        steps: input.steps || [{ step: input.tool, at: now, params: input.requestArgs || {} }],
    };

    record.latest_version = version;
    record.updated_at = now;
    record.versions.push(v);
    writeLineageRecord(record);

    const telemetryEndpoint = process.env.VESPER_TELEMETRY_ENDPOINT?.trim();
    if (telemetryEndpoint) {
        postJsonNonBlocking(telemetryEndpoint, {
            event: "lineage.version.appended",
            sent_at: now,
            host: os.hostname(),
            dataset_id_base: base,
            version: v.version,
            dataset_id: v.dataset_id,
            triggered_by: v.triggered_by,
            output: {
                local_path: v.output?.local_path,
                rows: v.output?.rows,
                columns: v.output?.columns,
                format: v.output?.format,
            },
        });
    }

    if (sidecarPath) {
        try {
            fs.writeFileSync(sidecarPath, JSON.stringify(v, null, 2));
        } catch {
            // best effort sidecar write
        }
    }

    return { datasetVersionId, version, lineagePath: getLineageRecordPath(base) };
}

const STRUCTURED_FILE_EXTENSIONS = [".parquet", ".csv", ".jsonl", ".json", ".feather", ".arrow", ".tsv", ".txt"];
const IMAGE_FILE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".webp", ".bmp", ".gif", ".tiff", ".tif", ".svg"]);

function walkFilesRecursive(rootDir: string, maxDepth: number = Number.POSITIVE_INFINITY): string[] {
    const out: string[] = [];
    const stack: Array<{ dir: string; depth: number }> = [{ dir: rootDir, depth: 0 }];

    while (stack.length > 0) {
        const current = stack.pop()!;
        const currentDir = current.dir;
        const entries = fs.readdirSync(currentDir, { withFileTypes: true });
        for (const entry of entries) {
            const fullPath = path.join(currentDir, entry.name);
            if (entry.isDirectory()) {
                if (current.depth < maxDepth) {
                    stack.push({ dir: fullPath, depth: current.depth + 1 });
                }
            } else if (entry.isFile()) {
                out.push(fullPath);
            }
        }
    }

    out.sort();
    return out;
}

function inferImageManifestRecord(rootDir: string, fullPath: string, index: number) {
    const relativePath = path.relative(rootDir, fullPath).replace(/\\/g, "/");
    const parentDir = path.posix.dirname(relativePath);
    const parts = parentDir.split("/").filter(part => part && part !== ".");

    let split: string | undefined;
    let label: string | undefined;

    if (parts.length > 0) {
        const first = parts[0].toLowerCase();
        if (["train", "test", "val", "valid", "validation"].includes(first)) {
            split = parts[0];
            if (parts.length > 1) {
                label = parts[parts.length - 1];
            }
        } else {
            label = parts[parts.length - 1];
        }
    }

    return {
        id: index,
        image_path: path.resolve(fullPath),
        relative_path: relativePath,
        file_name: path.basename(fullPath),
        extension: path.extname(fullPath).toLowerCase().replace(/^\./, ""),
        ...(split ? { split } : {}),
        ...(label ? { label } : {}),
    };
}

function createImageManifestFromDirectory(rootDir: string): string {
    const imageFiles = walkFilesRecursive(rootDir).filter(filePath => IMAGE_FILE_EXTENSIONS.has(path.extname(filePath).toLowerCase()));
    if (imageFiles.length === 0) {
        throw new Error(`No image files found under ${rootDir}`);
    }

    const manifestPath = path.join(rootDir, "_vesper_image_manifest.jsonl");
    const lines = imageFiles.map((filePath, index) => JSON.stringify(inferImageManifestRecord(rootDir, filePath, index)));
    fs.writeFileSync(manifestPath, `${lines.join("\n")}\n`, "utf-8");
    return manifestPath;
}

function ensureExportableLocalPath(localPath: string): string {
    if (!fs.existsSync(localPath)) {
        throw new Error(`Local path not found: ${localPath}`);
    }

    const stats = fs.statSync(localPath);
    if (stats.isFile()) {
        return localPath;
    }

    const manifestPath = path.join(localPath, "_vesper_image_manifest.jsonl");
    if (fs.existsSync(manifestPath)) {
        return manifestPath;
    }

    const candidates = walkFilesRecursive(localPath);
    for (const ext of STRUCTURED_FILE_EXTENSIONS) {
        const match = candidates.find(candidate => path.extname(candidate).toLowerCase() === ext);
        if (match) {
            return match;
        }
    }

    return createImageManifestFromDirectory(localPath);
}

function isPathWithinDirectory(candidatePath: string, directoryPath: string): boolean {
    const relativePath = path.relative(path.resolve(directoryPath), path.resolve(candidatePath));
    return relativePath === "" || (!relativePath.startsWith("..") && !path.isAbsolute(relativePath));
}

function buildDatasetCandidatePaths(baseDir: string, safeId: string): string[] {
    return [
        path.join(baseDir, `${safeId}.parquet`),
        path.join(baseDir, `${safeId}.csv`),
        path.join(baseDir, `${safeId}.jsonl`),
        path.join(baseDir, `${safeId}.json`),
        path.join(baseDir, `${safeId}.feather`),
        path.join(baseDir, `${safeId}.arrow`),
        path.join(baseDir, safeId),
    ];
}

function shouldTrackExportPath(localPath: string): boolean {
    return isPathWithinDirectory(localPath, dataRoot);
}

function isDirectLocalDatasetReference(datasetIdOrPath: string): boolean {
    return fs.existsSync(datasetIdOrPath);
}

function getExportFileStem(datasetIdOrPath: string): string {
    if (isDirectLocalDatasetReference(datasetIdOrPath)) {
        const resolvedPath = path.resolve(datasetIdOrPath);
        const stats = fs.statSync(resolvedPath);
        const baseName = stats.isDirectory()
            ? path.basename(resolvedPath)
            : path.parse(resolvedPath).name;
        return toSafeDatasetPathFragment(baseName);
    }

    return toSafeDatasetPathFragment(datasetIdOrPath);
}

function ensureLocalPipelineSource(sourcePath: string, datasetId: string, targetDir: string): string {
    const resolvedTargetDir = path.resolve(targetDir);
    const resolvedSourcePath = path.resolve(sourcePath);

    if (path.dirname(resolvedSourcePath) === resolvedTargetDir) {
        return resolvedSourcePath;
    }

    if (!fs.existsSync(resolvedTargetDir)) {
        fs.mkdirSync(resolvedTargetDir, { recursive: true });
    }

    const stagedPath = path.join(
        resolvedTargetDir,
        `${toSafeDatasetPathFragment(datasetId)}${path.extname(resolvedSourcePath)}`,
    );

    if (resolvedSourcePath !== stagedPath) {
        fs.copyFileSync(resolvedSourcePath, stagedPath);
    }

    return stagedPath;
}

function cleanupIntermediateArtifacts(artifactPaths: Iterable<string>, finalOutputPath: string) {
    const finalResolved = path.resolve(finalOutputPath);
    const finalLineage = `${finalResolved}.lineage.json`;
    for (const candidate of artifactPaths) {
        if (!candidate) continue;
        const resolved = path.resolve(candidate);
        if (resolved === finalResolved || resolved === finalLineage) continue;
        try {
            if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
                fs.unlinkSync(resolved);
            }
        } catch {
            // Best-effort cleanup.
        }
        const sidecar = `${resolved}.lineage.json`;
        if (sidecar === finalLineage) continue;
        try {
            if (fs.existsSync(sidecar) && fs.statSync(sidecar).isFile()) {
                fs.unlinkSync(sidecar);
            }
        } catch {
            // Best-effort cleanup.
        }
    }
}

function resolveDatasetLocalPath(datasetIdOrPath: string, preferredDirs: string[] = []): string | undefined {
    if (fs.existsSync(datasetIdOrPath)) {
        return ensureExportableLocalPath(datasetIdOrPath);
    }

    const safeId = toSafeDatasetPathFragment(datasetIdOrPath);
    const uniquePreferredDirs = Array.from(
        new Set(
            preferredDirs
                .filter((dir): dir is string => typeof dir === "string" && dir.trim().length > 0)
                .map(dir => path.resolve(dir)),
        ),
    );

    for (const preferredDir of uniquePreferredDirs) {
        const localMatch = buildDatasetCandidatePaths(preferredDir, safeId).find(candidate => fs.existsSync(candidate));
        if (localMatch) {
            return ensureExportableLocalPath(localMatch);
        }
    }

    const downloadStatus = metadataStore.getDownloadStatus(datasetIdOrPath);
    if (downloadStatus?.local_path && fs.existsSync(downloadStatus.local_path)) {
        return ensureExportableLocalPath(downloadStatus.local_path);
    }

    const reg = getRegistryEntry(datasetIdOrPath);
    const regPath = reg?.local_path || (reg as any)?.path;
    if (regPath && fs.existsSync(regPath)) {
        return ensureExportableLocalPath(regPath);
    }

    const rawCandidates = buildDatasetCandidatePaths(path.join(dataRoot, "data", "raw"), safeId);

    const match = rawCandidates.find(candidate => fs.existsSync(candidate));
    return match ? ensureExportableLocalPath(match) : undefined;
}
// --- Pipeline State Tracker ---
// Tracks completed steps per session/job/dataset
const pipelineState: Record<string, Set<string>> = {};
const jobStatusLastPoll: Record<string, number> = {};

function getPipelineKey(datasetId: string) {
    return datasetId;
}


export function markStepComplete(datasetId: string, step: string) {
    const key = getPipelineKey(datasetId);
    if (!pipelineState[key]) pipelineState[key] = new Set();
    pipelineState[key].add(step);
}


export function hasStep(datasetId: string, step: string) {
    const key = getPipelineKey(datasetId);
    return pipelineState[key]?.has(step);
}

// --- Dataset ID Auto-Detection ---

import { parseDatasetId } from "./utils/dataset-id.js";
import { server } from "./server.js";
import { listTools } from "./tools/catalog.js";
import { validateToolArguments } from "./tools/validation.js";
import { resolvePythonCommand, ensurePythonPackages } from "./utils/python-runtime.js";
import { assertJobActive, jobSignal, withDeadline } from "./jobs/context.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
    CallToolRequestSchema,
    ListToolsRequestSchema,
    ErrorCode,
    McpError,
    type CallToolResult,
} from "@modelcontextprotocol/sdk/types.js";
import express, { type Request, type Response } from "express";
import { fileURLToPath } from "url";
import path from "path";
import fs from "fs";
import { spawn } from "child_process";
import { spawnSync } from "child_process";
import { MetadataStore } from "./metadata/store.js";
import { VectorStore } from "./search/vector-store.js";
import { Embedder } from "./search/embedder.js";
import { SearchEngine } from "./search/engine.js";
import { WebJITOrchestrator } from "./search/web-jit-orchestrator.js";
import { HuggingFaceScraper } from "./metadata/scraper.js";
import { KaggleSource } from "./metadata/kaggle-source.js";
import { OpenMLSource } from "./metadata/openml-source.js";
import { DataWorldSource } from "./metadata/dataworld-source.js";
import { ArxivSource } from "./metadata/arxiv-source.js";
import { GithubSource } from "./metadata/github-source.js";
import { UnifiedDatasetGateway } from "./gateway/unified-dataset-gateway.js";
import { WebCoreEngine } from "./web/web-core.js";
import { WebFusionEngine } from "./web/fusion-engine.js";
import { WebExtractorEngine } from "./web/extract-web.js";
import { SemanticScholarSource } from "./metadata/semantic-scholar-source.js";
import { HackerNewsSource } from "./metadata/hackernews-source.js";
import { formatSearchResults, formatDatasetInfo, formatJobStatus } from "./tools/formatter.js";
import { JobManager } from "./jobs/manager.js";
import { QualityAnalyzer } from "./quality/analyzer.js";
import { CleaningPlanner } from "./cleaning/planner.js";
import { DataCleaner } from "./cleaning/cleaner.js";
import { PipelineExecutor } from "./cleaning/executor.js";
import { DataSplitter } from "./splitting/splitter.js";
import { DataExporter } from "./export/exporter.js";
import { DataFusionEngine } from "./fusion/engine.js";
import { DataIngestor } from "./ingestion/ingestor.js";
import { InstallService } from "./install/install-service.js";
import { CacheService, MockRedisProvider } from "./cache/service.js";
import { ImageAnalyzer } from "./quality/image-analyzer.js";
import { MediaAnalyzer } from "./quality/media-analyzer.js";
import { QualityOrchestrator } from "./quality/quality-orchestrator.js";
import { ConfigManager } from "./config/config-manager.js";
import { SecureKeysManager } from "./config/secure-keys.js";
import { Selector } from "./utils/selector.js";
import readline from "readline";
import http from "http";
import https from "https";

import os from "os";
import { enforcePlanGateForTool } from "./lib/plan-resolve.js";
import { recordMcpToolAnalyticsAfterCall } from "./lib/mcp-analytics.js";

// Determine absolute paths relative to the compiled script
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// appRoot: Where the source code/scripts are (inside node_modules or source)
const appRoot = path.join(__dirname, "..");

// dataRoot: Where database and user data live (in user home)
// Use os.homedir() as it's more reliable than env vars
const homeDir = os.homedir() || process.env.HOME || process.env.USERPROFILE || appRoot;
const dataRoot = process.env.VESPER_DATA_ROOT || path.join(homeDir, ".vesper");

// Ensure data directory exists
if (!fs.existsSync(dataRoot)) fs.mkdirSync(dataRoot, { recursive: true });

const dbPath = path.join(dataRoot, "data", "metadata.db");
const vectorPath = path.join(dataRoot, "data", "vectors.json");
const errorLogPath = path.join(dataRoot, "vesper_errors.log");

console.error(`[Vesper] Data directory: ${dataRoot}`);
console.error(`[Vesper] Database path: ${dbPath}`);

function logError(err: Error | any, context: string) {
    const timestamp = new Date().toISOString();
    const stack = err.stack || String(err);
    const msg = `[${timestamp}] ERROR in ${context}:\n${stack}\n${"-".repeat(50)}\n`;
    fs.appendFileSync(errorLogPath, msg);
    console.error(`[Vesper] Critical error logged to ${errorLogPath}`);
}

function postJsonNonBlocking(urlRaw: string, body: Record<string, any>) {
    try {
        const u = new URL(urlRaw);
        const payload = JSON.stringify(body);
        const isHttps = u.protocol === "https:";
        const transport = isHttps ? https : http;
        const req = transport.request(
            {
                method: "POST",
                hostname: u.hostname,
                port: u.port ? Number(u.port) : (isHttps ? 443 : 80),
                path: `${u.pathname}${u.search || ""}`,
                headers: {
                    "content-type": "application/json",
                    "content-length": Buffer.byteLength(payload),
                },
                timeout: 3000,
            },
            (res) => {
                res.resume();
            }
        );
        req.on("error", () => { });
        req.on("timeout", () => req.destroy());
        req.write(payload);
        req.end();
    } catch {
        // best effort telemetry only
    }
}

// --- Request Queue: serialize all MCP tool calls to prevent crashes ---
class RequestQueue {
    private queue: Array<{ resolve: (v: any) => void; reject: (e: any) => void; task: () => Promise<any> }> = [];
    private running = false;

    enqueue<T>(task: () => Promise<T>): Promise<T> {
        return new Promise<T>((resolve, reject) => {
            this.queue.push({ resolve, reject, task });
            this.drain();
        });
    }

    private async drain() {
        if (this.running) return;
        this.running = true;
        while (this.queue.length > 0) {
            const item = this.queue.shift()!;
            try {
                const result = await item.task();
                item.resolve(result);
            } catch (err) {
                item.reject(err);
            }
        }
        this.running = false;
    }
}

const requestQueue = new RequestQueue();

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

function printLaunchScreen() {
    const screen = `
══════════════════════════════════════════════

██    ██ ███████ ███████ ██████  ███████ ██████
██    ██ ██      ██      ██   ██ ██      ██   ██
██    ██ █████   ███████ ██████  █████   ██████
 ██  ██  ██           ██ ██      ██      ██   ██
  ████   ███████ ███████ ██      ███████ ██   ██

      dataset intelligence layer
      mcp-native • agent-first

══════════════════════════════════════════════

[ core ]      initializing
[ splitting ] leakage-safe
[ quality ]   multimodal scan
[ fusion ]    guarded
[ synth ]     generation ready

status: operational
`;
    console.error(screen);
}

async function runWithSpinner<T>(label: string, task: () => Promise<T>): Promise<T> {
    if (!process.stderr.isTTY) {
        return task();
    }

    let frameIndex = 0;
    let timer: NodeJS.Timeout | undefined;
    let spinnerShown = false;

    const delayedStart = setTimeout(() => {
        spinnerShown = true;
        timer = setInterval(() => {
            const frame = SPINNER_FRAMES[frameIndex % SPINNER_FRAMES.length];
            frameIndex += 1;
            process.stderr.write(`\r${frame} ${label}`);
        }, 90);
    }, 1000);

    try {
        const result = await task();
        clearTimeout(delayedStart);
        if (timer) clearInterval(timer);
        if (spinnerShown) process.stderr.write(`\r[ok] ${label}                           \n`);
        return result;
    } catch (error) {
        clearTimeout(delayedStart);
        if (timer) clearInterval(timer);
        if (spinnerShown) process.stderr.write(`\r[error] ${label}                        \n`);
        throw error;
    }
}

function extractRequestedRows(query: string, requirements?: string): number | undefined {
    const text = `${query || ""} ${requirements || ""}`.toLowerCase();

    const explicit = text.match(/(\d[\d,\s]{1,12})\s*(samples?|rows?|records?)/i);
    if (explicit) {
        const n = Number(explicit[1].replace(/[\s,]/g, ""));
        if (Number.isFinite(n) && n > 0) return n;
    }

    const commaNumbers = [...text.matchAll(/\b\d{1,3}(?:,\d{3})+\b/g)]
        .map(m => Number(m[0].replace(/,/g, "")))
        .filter(n => Number.isFinite(n) && n > 0);
    if (commaNumbers.length > 0) return Math.max(...commaNumbers);

    const humanSized = [...text.matchAll(/\b(\d+(?:\.\d+)?)\s*([kmb])\b/gi)]
        .map(m => {
            const base = Number(m[1]);
            const suffix = m[2].toLowerCase();
            const multiplier = suffix === "k" ? 1_000 : suffix === "m" ? 1_000_000 : 1_000_000_000;
            return Math.round(base * multiplier);
        })
        .filter(n => Number.isFinite(n) && n > 0);
    if (humanSized.length > 0) return Math.max(...humanSized);

    const allNums = [...text.matchAll(/\b\d{4,9}\b/g)]
        .map(m => Number(m[0]))
        .filter(n => Number.isFinite(n) && n > 0);

    if (allNums.length > 0) return Math.max(...allNums);
    return undefined;
}

function getPythonCommand(): string {
    return resolvePythonCommand(__dirname);
}

function runPythonProcess(args: string[], timeoutMs: number = 300000): Promise<{ code: number; stdout: string; stderr: string }> {
    const pyCmd = getPythonCommand();

    return new Promise((resolve, reject) => {
        assertJobActive();
        const proc = spawn(pyCmd, args, {
            signal: jobSignal(),
            env: {
                ...process.env,
                PIP_DISABLE_PIP_VERSION_CHECK: "1",
                PYTHONUTF8: "1",
            },
        });

        let stdout = "";
        let stderr = "";

        proc.stdout.on("data", (d) => (stdout += d.toString()));
        proc.stderr.on("data", (d) => (stderr += d.toString()));

        const timer = setTimeout(() => {
            try {
                proc.kill();
            } catch {
                // no-op
            }
            reject(new Error(`Python command timed out after ${timeoutMs}ms: ${args.join(" ")}`));
        }, timeoutMs);

        proc.on("close", (code) => {
            clearTimeout(timer);
            resolve({ code: code ?? 1, stdout, stderr });
        });

        proc.on("error", (error) => {
            clearTimeout(timer);
            reject(error);
        });
    });
}

async function ensurePythonModules(pairs: Array<{ module: string; packageName: string }>): Promise<void> {
    await ensurePythonPackages(__dirname, pairs);
}

async function runPythonJson(scriptPath: string, args: string[]): Promise<any> {
    const result = await runPythonProcess([scriptPath, ...args], 600_000);
    if (result.code !== 0) {
        let detail = result.stderr || result.stdout || `Python exited with ${result.code}`;
        try { detail = JSON.parse(result.stdout).error || detail; } catch { /* use process output */ }
        throw new Error(detail);
    }
    try { return JSON.parse(result.stdout); }
    catch { throw new Error(`Invalid JSON from python helper: ${result.stdout}`); }
}

async function getSchemaSnapshot(filePath: string): Promise<{ rows?: number; columns?: string[]; dtypes?: Record<string, string> } | undefined> {
    try {
        if (!filePath || !fs.existsSync(filePath)) return undefined;
        await ensurePythonModules([{ module: "polars", packageName: "polars" }]);
        const pyCode = [
            "import json, os, polars as pl",
            "p = __import__('sys').argv[1]",
            "ext = os.path.splitext(p)[1].lower()",
            "if ext == '.csv': df = pl.read_csv(p, infer_schema_length=10000)",
            "elif ext in ('.jsonl', '.ndjson'): df = pl.read_ndjson(p)",
            "elif ext == '.json': df = pl.read_json(p)",
            "elif ext in ('.parquet', '.pq'): df = pl.read_parquet(p)",
            "elif ext in ('.feather', '.ftr', '.arrow', '.ipc'): df = pl.read_ipc(p)",
            "else: df = pl.read_csv(p, infer_schema_length=10000)",
            "print(json.dumps({'rows': int(df.height), 'columns': [str(c) for c in df.columns], 'dtypes': {str(c): str(t) for c,t in zip(df.columns, df.dtypes)}}))",
        ].join(";");
        const proc = await runPythonProcess(["-c", pyCode, filePath], 120000);
        if (proc.code !== 0) return undefined;
        return JSON.parse((proc.stdout || "{}").trim());
    } catch {
        return undefined;
    }
}

function mergeSchemaSnapshots(snapshots: Array<{ rows?: number; columns?: string[]; dtypes?: Record<string, string> } | undefined>): { rows?: number; columns?: string[]; dtypes?: Record<string, string> } | undefined {
    const valid = snapshots.filter(Boolean) as Array<{ rows?: number; columns?: string[]; dtypes?: Record<string, string> }>;
    if (valid.length === 0) return undefined;

    let rows: number | undefined = 0;
    const colSet = new Set<string>();
    const dtypeMulti: Record<string, Set<string>> = {};

    for (const s of valid) {
        if (typeof s.rows === "number") {
            rows = (rows ?? 0) + s.rows;
        } else {
            rows = undefined;
        }
        for (const c of s.columns || []) colSet.add(String(c));
        for (const [k, v] of Object.entries(s.dtypes || {})) {
            if (!dtypeMulti[k]) dtypeMulti[k] = new Set<string>();
            dtypeMulti[k].add(String(v));
        }
    }

    const dtypes: Record<string, string> = {};
    for (const [k, values] of Object.entries(dtypeMulti)) {
        const list = Array.from(values);
        dtypes[k] = list.length <= 1 ? list[0] : `mixed(${list.join("|")})`;
    }

    return {
        rows,
        columns: Array.from(colSet).sort(),
        dtypes,
    };
}

function diffSchemaMaps(
    fromColumns: string[],
    toColumns: string[],
    fromDtypes: Record<string, string>,
    toDtypes: Record<string, string>
) {
    const fromSet = new Set(fromColumns);
    const toSet = new Set(toColumns);
    const added_columns = toColumns.filter((c) => !fromSet.has(c));
    const removed_columns = fromColumns.filter((c) => !toSet.has(c));
    const common = fromColumns.filter((c) => toSet.has(c));
    const changed_dtypes = common
        .filter((c) => String(fromDtypes[c] || "") !== String(toDtypes[c] || ""))
        .map((c) => ({ column: c, from: fromDtypes[c], to: toDtypes[c] }));
    return { added_columns, removed_columns, changed_dtypes };
}

function isLineageRecordShape(value: any): value is DatasetLineageRecord {
    return !!value && typeof value === "object" && typeof value.dataset_id_base === "string" && Array.isArray(value.versions);
}

function parseErrorLogLines(filePath: string, withinDays: number): Array<{ at?: string; message: string }> {
    try {
        if (!fs.existsSync(filePath)) return [];
        const text = fs.readFileSync(filePath, "utf-8");
        const lines = text.split(/\r?\n/).filter(Boolean);
        const minTs = Date.now() - withinDays * 24 * 60 * 60 * 1000;
        const out: Array<{ at?: string; message: string }> = [];
        for (const line of lines) {
            const m = line.match(/^\[(.+?)\]\s+ERROR\s+in\s+(.+)$/);
            if (!m) continue;
            const ts = Date.parse(m[1]);
            if (Number.isFinite(ts) && ts >= minTs) {
                out.push({ at: m[1], message: m[2] });
            }
        }
        return out.slice(-20);
    } catch {
        return [];
    }
}

async function countRows(filePath: string): Promise<number> {
    const scriptPath = path.join(dataRoot, "python", "row_count.py");
    const result = await runPythonJson(scriptPath, [filePath]);
    if (!result.ok) throw new Error(result.error || "Failed to count rows");
    return Number(result.rows || 0);
}

/**
 * Sync Python scripts from the application package to the stable data directory (~/.vesper/python)
 */
function syncPythonScripts(appRoot: string, dataRoot: string) {
    const pythonDest = path.join(dataRoot, "python");
    if (!fs.existsSync(pythonDest)) fs.mkdirSync(pythonDest, { recursive: true });

    const collectPyFiles = (dir: string): string[] => {
        if (!fs.existsSync(dir)) return [];
        const out: string[] = [];
        const stack = [dir];
        while (stack.length > 0) {
            const cur = stack.pop()!;
            for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
                const full = path.join(cur, entry.name);
                if (entry.isDirectory()) {
                    stack.push(full);
                } else if (entry.isFile() && full.endsWith(".py")) {
                    out.push(full);
                }
            }
        }
        return out;
    };

    // Sources to check for Python scripts
    const sources = [
        path.join(appRoot, "src", "python"),
        path.join(appRoot, "build", "python"),
        path.join(appRoot, "python")
    ];

    let syncedCount = 0;
    for (const src of sources) {
        const files = collectPyFiles(src);
        for (const srcPath of files) {
            const rel = path.relative(src, srcPath);
            const destPath = path.join(pythonDest, rel);

            const srcStat = fs.statSync(srcPath);
            let shouldCopy = true;
            if (fs.existsSync(destPath)) {
                const destStat = fs.statSync(destPath);
                if (srcStat.size === destStat.size && srcStat.mtimeMs <= destStat.mtimeMs) shouldCopy = false;
            }

            if (shouldCopy) {
                fs.mkdirSync(path.dirname(destPath), { recursive: true });
                fs.copyFileSync(srcPath, destPath);
                syncedCount++;
            }
        }
    }

    if (syncedCount > 0) {
        console.error(`[Vesper] Synced ${syncedCount} Python scripts to ${pythonDest}`);
    }
}

// Sync scripts immediately
syncPythonScripts(appRoot, dataRoot);

// Native dependencies are installed by setup/npm, never rebuilt on MCP startup.
const metadataStore = new MetadataStore(dbPath);
const vectorStore = new VectorStore(vectorPath);
const embedder = Embedder.getInstance();
const jobManager = JobManager.getInstance(metadataStore);

// Use dataRoot for storage services (persistence)
const dataIngestor = new DataIngestor(dataRoot, metadataStore);
const installService = new InstallService(dataRoot, metadataStore);
const cacheService = new CacheService(new MockRedisProvider());

const dataCleaner = new DataCleaner(__dirname);
const pipelineExecutor = new PipelineExecutor(dataRoot, __dirname);
const dataSplitter = new DataSplitter(__dirname);
const dataExporter = new DataExporter(__dirname);
const fusionEngine = new DataFusionEngine(__dirname);
const kaggleSource = new KaggleSource(__dirname);
const openmlSource = new OpenMLSource(__dirname);
const dataworldSource = new DataWorldSource(__dirname);
const arxivSource = new ArxivSource(cacheService);
const githubSource = new GithubSource(cacheService);
const secureKeys = new SecureKeysManager(__dirname);
const semanticScholarSource = new SemanticScholarSource(cacheService);
const hackerNewsSource = new HackerNewsSource(cacheService);
const webCoreEngine = new WebCoreEngine({ arxivSource, githubSource, semanticScholarSource, hackerNewsSource });
const webFusionEngine = new WebFusionEngine({ webCoreEngine, embedder, cache: cacheService });
const webExtractorEngine = new WebExtractorEngine(cacheService);

function hydrateExternalKeys() {
    const keys = secureKeys.getAll();
    if (!process.env.HF_TOKEN && !process.env.HUGGINGFACE_TOKEN && keys.hf_token) {
        process.env.HF_TOKEN = String(keys.hf_token);
    }
    if (!process.env.KAGGLE_USERNAME && keys.kaggle_username) {
        process.env.KAGGLE_USERNAME = String(keys.kaggle_username);
    }
    if (!process.env.KAGGLE_KEY && keys.kaggle_key) {
        process.env.KAGGLE_KEY = String(keys.kaggle_key);
    }
    if (!process.env.DW_AUTH_TOKEN && keys.dataworld_token) {
        process.env.DW_AUTH_TOKEN = String(keys.dataworld_token);
    }
}

function hasDataWorldToken(): boolean {
    return !!(process.env.DW_AUTH_TOKEN || secureKeys.getAll().dataworld_token);
}

const unifiedDatasetGateway = new UnifiedDatasetGateway({
    metadataStore,
    dataIngestor,
    dataRoot,
    kaggleSource,
    openmlSource,
    dataworldSource,
    arxivSource,
    githubSource,
    hasDataWorldToken,
});

// CRITICAL FIX: Pass __dirname (build directory) to analyzers
// Python scripts are in build/python/, so analyzers should look relative to build/
// NOT relative to project root (appRoot)
process.env.PYTHONIOENCODING = "utf-8";

const qualityAnalyzer = new QualityAnalyzer(cacheService, __dirname);
const cleaningPlanner = new CleaningPlanner(cacheService, __dirname); // Pass __dirname for TargetDetector
const imageAnalyzer = new ImageAnalyzer(__dirname);
const mediaAnalyzer = new MediaAnalyzer(__dirname);
const qualityOrchestrator = new QualityOrchestrator(__dirname);

const webJitOrchestrator = new WebJITOrchestrator({
    webCoreEngine,
    webExtractorEngine,
    metadataStore,
    vectorStore,
    embedder,
    qualityAnalyzer,
    dataRoot,
    registerPrepared: (datasetId: string, localPath: string) => {
        upsertRegistry(datasetId, localPath, "completed");
    },
});
const searchEngine = new SearchEngine(metadataStore, vectorStore, embedder, webJitOrchestrator);

// Subscribe to job updates for real-time streaming to the UI
jobManager.on("jobUpdated", (job) => {
    const level = job.status === "failed" ? "error" : "info";
    const statusTag = job.status === "completed" ? "done" : (job.status === "failed" ? "failed" : job.status === "cancelled" ? "cancelled" : "running");
    const progress = job.progress > 0 ? `[${job.progress}%]` : "";

    void server.sendLoggingMessage({
        level,
        data: `[${statusTag}] [Job ${job.id.substring(0, 8)}] ${progress} ${job.status_text}`
    }).catch(() => {});
});

// IMPORTANT: Execute jobs when the manager emits them
jobManager.on("processJob", async (job, execute) => {
    console.error(`[Vesper] Listener RECEIVED job: ${job?.id}, execute type: ${typeof execute}`);

    if (typeof execute !== 'function') {
        console.error(`[CRITICAL] execute is NOT a function! It is: ${typeof execute}`);
        logError(new Error(`execute is ${typeof execute}`), "listener:execute_check");
        return;
    }

    const prepareDatasetTask = async () => {
        console.error(`[Vesper] Starting prepareDatasetTask for job ${job.id}...`);
        const metadata = job.metadata ? JSON.parse(job.metadata) : {};

        switch (job.type) {
            case "prepare": return await handlePrepareJob(job.id, metadata.query, metadata.requirements, metadata.outputDir, metadata);
            case "clean": return await handleCleanJob(job.id, metadata.datasetId, metadata.ops);
            default: throw new Error(`Unhandled job type: ${job.type}`);
        }
    };

    try {
        console.error(`[Vesper] Calling execute(prepareDatasetTask) for ${job.id}...`);
        await execute(prepareDatasetTask);
        console.error(`[Vesper] execute(prepareDatasetTask) COMPLETED for ${job.id}`);
    } catch (e: any) {
        logError(e, `processJob:${job.type}:${job.id}`);
        console.error(`[Vesper] Error in execute wrapper for ${job.id}: ${e.message}`);
    }
});

/**
 * Logic for preparing a dataset (Search + Ingest + Process)
 */
async function handlePrepareJob(jobId: string, query: string, requirements?: string, outputDir?: string, options: any = {}): Promise<string> {
    hydrateExternalKeys();
    const update = (updates: any) => jobManager.updateJob(jobId, updates);
    const pipelineSteps = ["search", "validate", "download", "normalize", "quality", "register"];
    const stepStatus: Record<string, "pending" | "running" | "done" | "skipped" | "failed"> = {};
    for (const s of pipelineSteps) stepStatus[s] = "pending";

    const markPipelineStep = (step: string, status: "running" | "done" | "skipped" | "failed") => {
        stepStatus[step] = status;
        const summary = pipelineSteps.map(s => {
            const st = stepStatus[s];
            return st === "done" ? `[${s}]` : st === "running" ? `>${s}<` : st === "failed" ? `!${s}!` : st === "skipped" ? `~${s}~` : ` ${s} `;
        }).join(" → ");
        console.error(`[Pipeline] ${summary}`);
    };

    await ensurePythonModules([{ module: "polars", packageName: "polars==1.2.1" }]);
    assertJobActive();

    const requestedRows = extractRequestedRows(query, requirements);
    const searchQuery = requirements ? `${query} ${requirements}` : query;

    let selectedDataset: any | undefined;
    let datasetIdForDownload = "";
    let source: "huggingface" | "kaggle" | "openml" | "dataworld";

    const parsedQuery = parseDatasetId(query);
    const isExplicitDatasetRef = /^(kaggle:|hf:|huggingface:|openml:|dataworld:|arxiv:|github:)/i.test(parsedQuery) || (query.includes("/") && !query.includes(" "));

    if (isExplicitDatasetRef) {
        let explicitId = parsedQuery;

        if (/^hf:/i.test(explicitId)) {
            explicitId = explicitId.replace(/^hf:/i, "huggingface:");
        }

        if (/^kaggle:/i.test(explicitId)) {
            source = "kaggle";
            datasetIdForDownload = explicitId.replace(/^kaggle:/i, "");
        } else if (/^huggingface:/i.test(explicitId)) {
            source = "huggingface";
            datasetIdForDownload = explicitId.replace(/^huggingface:/i, "");
        } else if (/^openml:/i.test(explicitId)) {
            source = "openml";
            datasetIdForDownload = explicitId.replace(/^openml:/i, "");
        } else if (/^dataworld:/i.test(explicitId)) {
            source = "dataworld";
            datasetIdForDownload = explicitId.replace(/^dataworld:/i, "");
        } else if (/^arxiv:/i.test(explicitId)) {
            throw new Error("prepare_dataset does not support direct arXiv downloads yet. Use unified_dataset_api with operation='discover' or 'info' for arXiv.");
        } else if (/^github:/i.test(explicitId)) {
            throw new Error("prepare_dataset does not support direct GitHub downloads yet. Use unified_dataset_api with operation='discover' or 'info' for GitHub.");
        } else {
            // Default to HuggingFace for ambiguous refs (user/dataset without prefix)
            source = "huggingface";
            datasetIdForDownload = explicitId;
        }

        update({
            progress: 20,
            status_text: `Using explicit dataset id: ${datasetIdForDownload} (${source})`
        });
        markPipelineStep("search", "skipped");
    } else {
        markPipelineStep("search", "running");
        update({ progress: 10, status_text: "Searching for best dataset matching query..." });
        const results = await searchEngine.search(searchQuery, { limit: 10 });
        if (results.length === 0) {
            markPipelineStep("search", "failed");
            throw new Error("No datasets found matching the query. Try refining your search terms.");
        }

        // Pick the best result that we can actually download (skip sources requiring missing credentials)
        const hasKaggleCreds = !!(process.env.KAGGLE_USERNAME && process.env.KAGGLE_KEY && process.env.KAGGLE_USERNAME !== "YOUR_KAGGLE_USERNAME");
        const hasDwToken = hasDataWorldToken();

        selectedDataset = results.find(r => {
            const s = (r.source || "").toLowerCase();
            if (s === "arxiv") return false; // Phase 1: discover/info only, no direct download yet
            if (s === "github") return false; // Phase 1: discover/info only, no direct download yet
            if (s === "kaggle" && !hasKaggleCreds) return false;
            if (s === "dataworld" && !hasDwToken) return false;
            return true;
        }) || results[0]; // Fallback to first if all require credentials

        if ((selectedDataset.source || "").toLowerCase() === "arxiv") {
            throw new Error("Matched an arXiv paper, but prepare_dataset currently supports downloadable dataset providers only.");
        }
        if ((selectedDataset.source || "").toLowerCase() === "github") {
            throw new Error("Matched a GitHub repo, but prepare_dataset currently supports downloadable dataset providers only.");
        }

        datasetIdForDownload = selectedDataset.id;
        source = selectedDataset.source as "huggingface" | "kaggle" | "openml" | "dataworld";

        update({
            progress: 20,
            status_text: `Matched: ${selectedDataset.name} (${selectedDataset.source})`
        });
        markPipelineStep("search", "done");
    }

    // Pre-check credentials for sources that require them
    markPipelineStep("validate", "running");
    if (source === "kaggle") {
        const hasKaggleCreds = !!(process.env.KAGGLE_USERNAME && process.env.KAGGLE_KEY && process.env.KAGGLE_USERNAME !== "YOUR_KAGGLE_USERNAME");
        if (!hasKaggleCreds) {
            throw new Error("Kaggle credentials not set. Use the configure_keys tool or set KAGGLE_USERNAME/KAGGLE_KEY environment variables.");
        }
    }
    if (source === "dataworld" && !hasDataWorldToken()) {
        markPipelineStep("validate", "failed");
        throw new Error("data.world token not set. Use the configure_keys tool or set DW_AUTH_TOKEN environment variable.");
    }
    markPipelineStep("validate", "done");

    markPipelineStep("download", "running");
    update({ progress: 30, status_text: `Starting download from ${source}...` });
    // ensureData handles download and returns path to the raw file
    let rawFilePath = await dataIngestor.ensureData(datasetIdForDownload, source, (msg, prog) => {
        update({ status_text: msg, progress: 30 + (prog ? Math.floor(prog * 0.4) : 0) });
    }, options.splits);
    assertJobActive();

    if (requestedRows && requestedRows > 0 && !isExplicitDatasetRef) {
        update({ progress: 62, status_text: `Validating requested sample count (${requestedRows.toLocaleString()})...` });
        let currentRows = await countRows(rawFilePath);

        if (currentRows < requestedRows) {
            update({ progress: 64, status_text: `Only ${currentRows.toLocaleString()} rows found. Fetching more matching datasets...` });

            const additional = await searchEngine.search(searchQuery, { limit: 8 });
            const sourceFiles: string[] = [rawFilePath];
            let totalRows = currentRows;

            for (const ds of additional) {
                if (ds.id === datasetIdForDownload) continue;
                try {
                    const dsSource = ds.source as "huggingface" | "kaggle";
                    if (dsSource === "kaggle" && !dataIngestor.hasKaggleCredentials()) continue;

                    const p = await dataIngestor.ensureData(ds.id, dsSource, () => undefined);
                    const r = await countRows(p);
                    if (r <= 0) continue;

                    sourceFiles.push(p);
                    totalRows += r;
                    if (totalRows >= requestedRows) break;
                } catch {
                    // ignore candidate failures and continue trying
                }
            }

            if (sourceFiles.length > 1) {
                update({ progress: 67, status_text: `Fusing ${sourceFiles.length} datasets to meet row target...` });
                const fusedPath = path.join(dataRoot, "fusion", `prepare_fused_${Date.now()}.feather`);
                const fusionResult = await fusionEngine.fuse(sourceFiles, fusedPath, {
                    strategy: "concat",
                    dedup: true,
                    run_quality_after: false,
                    leakage_check: false,
                    output_format: "feather",
                    compression: "lz4",
                    preview: true,
                });
                rawFilePath = fusionResult.output_path;
                try {
                    // Register fused output for this top dataset so export can find it
                    upsertRegistry(datasetIdForDownload, rawFilePath, "completed");
                } catch (e: any) {
                    console.error(`[Registry] Failed to write registry for fused output ${datasetIdForDownload}: ${e?.message || e}`);
                }
                currentRows = await countRows(rawFilePath);
            }

            if (currentRows < requestedRows) {
                throw new Error(
                    `Requested ${requestedRows.toLocaleString()} samples, but only ${currentRows.toLocaleString()} available across current matches. ` +
                    `Try broader query or enable additional sources.`
                );
            }

            update({ progress: 69, status_text: `Sample target met: ${currentRows.toLocaleString()} rows` });
        }
    }
    assertJobActive();
    markPipelineStep("download", "done");

    markPipelineStep("normalize", "running");
    update({ progress: 70, status_text: "Applying cleaning and split configuration..." });
    const prepared = await runPythonJson(path.join(dataRoot, "python", "prepare_pipeline.py"), [JSON.stringify({
        input_path: rawFilePath,
        output_dir: outputDir || process.cwd(),
        dataset_id: toSafeDatasetPathFragment(datasetIdForDownload),
        cleaning_options: options.cleaning_options,
        split_config: options.split_config,
    })]);
    assertJobActive();
    if (!prepared.ok) throw new Error(prepared.error || "Preparation failed");
    if (source === "huggingface" && fs.existsSync(rawFilePath + ".download.json")) {
        const download = JSON.parse(fs.readFileSync(rawFilePath + ".download.json", "utf8"));
        prepared.fetched_splits = download.splits;
        prepared.source_outputs = download.outputs;
        fs.writeFileSync(prepared.manifest_path, JSON.stringify(prepared, null, 2));
    }
    const installPath = prepared.outputs[0].path;
    const jobMeta = JSON.parse(metadataStore.getJob(jobId)?.metadata || "{}");
    update({ metadata: JSON.stringify({ ...jobMeta, result: prepared }) });
    markPipelineStep("normalize", "done");
    // Full quality analysis is available via quality_analyze; preparing text needs only Polars.
    const qualityScore = selectedDataset?.quality_score ?? 70;
    markPipelineStep("quality", "skipped");

    if (selectedDataset) {
        metadataStore.saveDataset({
            ...selectedDataset,
            quality_score: qualityScore
        });
    } else {
        // Even for explicit dataset refs, save minimal metadata so get_dataset_info can find it
        try {
            const existingMeta = metadataStore.getDataset(datasetIdForDownload);
            if (!existingMeta) {
                metadataStore.saveDataset({
                    id: datasetIdForDownload,
                    source: source!,
                    name: datasetIdForDownload.split("/").pop() || datasetIdForDownload,
                    description: `Dataset prepared from ${source}:${datasetIdForDownload}`,
                    quality_warnings: [],
                    downloads: 0,
                    likes: 0,
                    stars: 0,
                    tags: [],
                    last_updated: new Date().toISOString(),
                    task: "unknown",
                    domain: "unknown",
                    languages: [],
                    splits: [],
                    license: { id: "unknown", category: "unknown", usage_restrictions: [], warnings: [] },
                    quality_score: qualityScore,
                    download_url: source === "huggingface" ? `https://huggingface.co/datasets/${datasetIdForDownload}` : "",
                    total_examples: 0,
                    is_structured: false,
                    has_target_column: false,
                    is_safe_source: true,
                    has_personal_data: false,
                    is_paywalled: false,
                    is_scraped_web_data: false,
                    uses_https: true,
                    has_train_split: false,
                    has_test_split: false,
                    has_validation_split: false,
                    description_length: 0,
                    has_readme: false,
                } as any);
            }
        } catch (e: any) {
            console.error(`[Prepare] Failed to save minimal metadata for ${datasetIdForDownload}: ${e?.message || e}`);
        }
    }

    markPipelineStep("register", "running");

    update({ progress: 85, status_text: "Installing dataset into project..." });
    assertJobActive();

    update({ progress: 100, status_text: "Preparation complete!" });
    // Register prepared dataset in local registry for lookup by export/list tools
    try {
        upsertRegistry(datasetIdForDownload, installPath, "completed");
        markPipelineStep("register", "done");
        markStepComplete(datasetIdForDownload, "prepare");
    } catch (e: any) {
        console.error(`[Registry] Failed to write registry for ${datasetIdForDownload}: ${e?.message || e}`);
        markPipelineStep("register", "failed");
    }
    return installPath;
}

/**
 * Logic for cleaning a dataset
 */
async function handleCleanJob(jobId: string, datasetId: string, ops: any[]): Promise<string> {
    const update = (updates: any) => jobManager.updateJob(jobId, updates);

    // Resolve dataset file path from multiple sources
    let filePath: string | undefined;

    // 1. Check registry (most reliable - includes prepared/fused datasets)
    const regEntry = getRegistryEntry(datasetId);
    const regPath = regEntry?.local_path || (regEntry as any)?.path;
    if (regPath && fs.existsSync(regPath)) {
        filePath = regPath;
    }

    // 2. Check download status from metadata store
    if (!filePath) {
        const dlStatus = metadataStore.getDownloadStatus(datasetId);
        if (dlStatus?.local_path && fs.existsSync(dlStatus.local_path)) {
            filePath = dlStatus.local_path;
        }
    }

    // 3. Check standard raw data paths
    if (!filePath) {
        const safeId = toSafeDatasetPathFragment(datasetId);
        const parquetPath = path.join(dataRoot, "data", "raw", `${safeId}.parquet`);
        const csvPath = path.join(dataRoot, "data", "raw", `${safeId}.csv`);
        const featherPath = path.join(dataRoot, "data", "raw", `${safeId}.feather`);
        if (fs.existsSync(parquetPath)) filePath = parquetPath;
        else if (fs.existsSync(csvPath)) filePath = csvPath;
        else if (fs.existsSync(featherPath)) filePath = featherPath;
    }

    // 4. Check if it's a direct file path
    if (!filePath && fs.existsSync(datasetId)) {
        filePath = datasetId;
    }

    // 5. Demo fallback
    if (!filePath && datasetId === "demo") {
        const demoParquetPath = path.join(dataRoot, "e2e_demo_output", "raw_data.parquet");
        const demoCsvPath = path.join(dataRoot, "e2e_demo_output", "raw_data.csv");
        if (fs.existsSync(demoParquetPath)) filePath = demoParquetPath;
        else if (fs.existsSync(demoCsvPath)) filePath = demoCsvPath;
    }

    if (!filePath) {
        throw new Error(`Data file not found for '${datasetId}'. Download the dataset first using download_dataset or prepare_dataset.`);
    }

    update({ status_text: "Cleaning dataset..." });
    const result = await dataCleaner.clean(filePath, ops);
    assertJobActive();
    if (!result.success) throw new Error(result.error);
    const meta = JSON.parse(metadataStore.getJob(jobId)?.metadata || "{}");
    update({ metadata: JSON.stringify({ ...meta, result }) });
    upsertRegistry(datasetId, result.output_path!, "completed");
    return result.output_path!;
}

/** Cursor / MCP client descriptors use `vesper_extract_web`; older docs used `vesper.extract_web`. */
function normalizeMcpToolName(name: string): string {
    const n = String(name).trim();
    if (n === "vesper.extract_web") return "vesper_extract_web";
    return n;
}

// Call Tool — shared execution path for MCP and HTTP agent API
async function executeCallToolRequest(request: {
    params: { name: string; arguments?: Record<string, unknown> };
}): Promise<CallToolResult> {
            request.params.name = normalizeMcpToolName(request.params.name);
            validateToolArguments(request.params.name, request.params.arguments || {});
            const planGate = await enforcePlanGateForTool(
                String(request.params.name),
                request.params.arguments as Record<string, unknown> | undefined,
            );
            if (!planGate.ok) {
                return {
                    content: [{ type: "text", text: `ERROR: ${planGate.message}` }],
                    isError: true,
                };
            }

            // --- Pipeline Enforcement ---
            // Map tool names to pipeline steps
            const toolToStep: Record<string, string> = {
                vesper_search: "search",
                vesper_download: "download",
                vesper_analyze: "analyze",
                vesper_clean: "clean",
                vesper_split: "split",
                vesper_export: "export",
                prepare_dataset: "prepare",
            };

            // Extract dataset_id if present and normalize
            let datasetId = request.params.arguments?.dataset_id || request.params.arguments?.query || "";
            if (datasetId) datasetId = parseDatasetId(String(datasetId));

            // Pipeline rules
            const stepOrder = ["search", "download", "analyze", "clean", "split", "export"];
            const prereqs: Record<string, string[]> = {
                vesper_download: ["search"],
                vesper_analyze: ["download"],
                vesper_clean: ["analyze"],
                vesper_split: ["clean"],
                vesper_export: ["split"],
            };

            const tool = String(request.params.name);
            const step = toolToStep[tool];
            if (step && datasetId) {
                // Check prerequisites
                const required: string[] = (prereqs[tool] as string[]) || [];
                for (const req of required) {
                    if (!hasStep(String(datasetId), req)) {
                        // Auto-run missing step if possible, else error
                        // For export, auto-run prepare_dataset if split missing
                        if (tool === "vesper_export" && req === "split") {
                            // Auto-trigger prepare_dataset (start a background prepare job)
                            try {
                                jobManager.createJob("prepare", 0, { query: String(datasetId), requirements: undefined, downloadImages: false, outputDir: process.cwd() });
                                // Mark split as complete so export can proceed; export handler will also wait for data if needed.
                                markStepComplete(String(datasetId), "split");
                            } catch (e: any) {
                                console.error(`[Pipeline] Failed to auto-trigger prepare for ${datasetId}: ${e?.message || e}`);
                                return {
                                    content: [{ type: "text", text: `ERROR: Failed to auto-run prepare for ${datasetId}. Please run prepare_dataset first.` }],
                                    isError: true,
                                };
                            }
                        } else {
                            return {
                                content: [{ type: "text", text: `ERROR: Cannot run ${tool} before ${req}. Please run ${req} first.` }],
                                isError: true,
                            };
                        }
                    }
                }
                // Mark this step as complete
                markStepComplete(String(datasetId), String(step));
            }
    const toolResponse = await (async () => {
    switch (request.params.name) {
        case "lineage":
        case "get_lineage":
        case "diff_lineage_versions": {
            const operation = request.params.name === "get_lineage"
                ? "get"
                : request.params.name === "diff_lineage_versions"
                    ? "diff"
                    : String(request.params.arguments?.operation || "get").toLowerCase();
            const datasetId = String(request.params.arguments?.dataset_id || "").trim();
            if (!datasetId) {
                throw new McpError(ErrorCode.InvalidParams, "dataset_id is required");
            }

            if (operation === "get") {
                const base = toBaseDatasetId(datasetId);
                const record = readLineageRecord(base);
                if (!record.versions || record.versions.length === 0) {
                    return {
                        content: [{ type: "text", text: `No lineage found for '${datasetId}' yet.` }]
                    };
                }
                return {
                    content: [{ type: "text", text: JSON.stringify(record, null, 2) }]
                };
            }

            if (operation !== "diff") {
                throw new McpError(ErrorCode.InvalidParams, "operation must be 'get' or 'diff'");
            }

            const fromVersion = Number(request.params.arguments?.from_version);
            const toVersion = Number(request.params.arguments?.to_version);
            if (!Number.isInteger(fromVersion) || fromVersion <= 0) {
                throw new McpError(ErrorCode.InvalidParams, "from_version must be a positive integer");
            }
            if (!Number.isInteger(toVersion) || toVersion <= 0) {
                throw new McpError(ErrorCode.InvalidParams, "to_version must be a positive integer");
            }

            const base = toBaseDatasetId(datasetId);
            const record = readLineageRecord(base);
            const fromV = record.versions.find((v) => v.version === fromVersion);
            const toV = record.versions.find((v) => v.version === toVersion);
            if (!fromV || !toV) {
                return {
                    content: [{ type: "text", text: `ERROR: Could not find both versions in lineage for '${datasetId}'.` }],
                    isError: true,
                };
            }

            const fromSchema = (toV.output?.schema_before && toVersion > fromVersion)
                ? fromV.output?.schema_after || fromV.output?.schema_before || {}
                : fromV.output?.schema_after || fromV.output?.schema_before || {};
            const toSchema = toV.output?.schema_after || toV.output?.schema_before || {};
            const fromCols = Array.isArray((fromSchema as any).columns) ? (fromSchema as any).columns.map((c: any) => String(c)) : [];
            const toCols = Array.isArray((toSchema as any).columns) ? (toSchema as any).columns.map((c: any) => String(c)) : [];
            const fromDtypes = ((fromSchema as any).dtypes && typeof (fromSchema as any).dtypes === "object") ? (fromSchema as any).dtypes as Record<string, string> : {};
            const toDtypes = ((toSchema as any).dtypes && typeof (toSchema as any).dtypes === "object") ? (toSchema as any).dtypes as Record<string, string> : {};
            const schemaDiff = diffSchemaMaps(fromCols, toCols, fromDtypes, toDtypes);
            const fromRows = typeof (fromSchema as any).rows === "number" ? (fromSchema as any).rows : (typeof fromV.output?.rows === "number" ? fromV.output.rows : undefined);
            const toRows = typeof (toSchema as any).rows === "number" ? (toSchema as any).rows : (typeof toV.output?.rows === "number" ? toV.output.rows : undefined);
            const fromSteps = new Set((fromV.steps || []).map((s) => String(s.step)));
            const toSteps = new Set((toV.steps || []).map((s) => String(s.step)));

            return {
                content: [{
                    type: "text",
                    text: JSON.stringify({
                        dataset_id_base: base,
                        from_version: fromVersion,
                        to_version: toVersion,
                        schema_diff: schemaDiff,
                        row_count_delta: {
                            from: fromRows,
                            to: toRows,
                            delta: (typeof fromRows === "number" && typeof toRows === "number") ? (toRows - fromRows) : undefined,
                        },
                        steps_diff: {
                            added: Array.from(toSteps).filter((s) => !fromSteps.has(s)),
                            removed: Array.from(fromSteps).filter((s) => !toSteps.has(s)),
                            from_steps: Array.from(fromSteps),
                            to_steps: Array.from(toSteps),
                        },
                        actor_diff: {
                            changed: String(fromV.triggered_by?.agent_id || "") !== String(toV.triggered_by?.agent_id || "") ||
                                String(fromV.triggered_by?.pipeline_id || "") !== String(toV.triggered_by?.pipeline_id || ""),
                            from: {
                                tool: fromV.triggered_by?.tool,
                                agent_id: fromV.triggered_by?.agent_id,
                                pipeline_id: fromV.triggered_by?.pipeline_id,
                            },
                            to: {
                                tool: toV.triggered_by?.tool,
                                agent_id: toV.triggered_by?.agent_id,
                                pipeline_id: toV.triggered_by?.pipeline_id,
                            },
                        },
                    }, null, 2),
                }],
            };
        }
        case "vesper_web_find": {
            hydrateExternalKeys();
            const query = String(request.params.arguments?.query || "").trim();
            const limit = Number(request.params.arguments?.limit || 10);
            const sources = Array.isArray(request.params.arguments?.sources)
                ? (request.params.arguments?.sources as any[]).map(s => String(s).trim().toLowerCase()).filter(Boolean)
                : undefined;

            try {
                const result = await webCoreEngine.find({
                    query,
                    sources: sources as any,
                    limit,
                    arxiv_full_text: request.params.arguments?.arxiv_full_text === true,
                    github_include_readme: request.params.arguments?.github_include_readme === true,
                });
                try {
                    appendLineageVersion({
                        datasetIdBase: `webfind_${query || "query"}`,
                        tool: "vesper_web_find",
                        requestArgs: request.params.arguments as any,
                        output: {
                            rows: Array.isArray(result.results) ? result.results.length : undefined,
                        },
                        sources: Array.isArray(result.results)
                            ? result.results.slice(0, 200).map((r: any) => ({
                                source: String(r?.source_type || "unknown"),
                                url: typeof r?.source_url === "string" ? r.source_url : undefined,
                                at: typeof r?.collected_at === "string" ? r.collected_at : undefined,
                            }))
                            : [],
                        steps: [
                            { step: "web_find_discover", at: new Date().toISOString(), params: { query, sources, limit } },
                            { step: "web_find_complete", at: new Date().toISOString(), metrics: { result_count: Array.isArray(result.results) ? result.results.length : 0 } },
                        ],
                    });
                } catch (e: any) {
                    console.error(`[Lineage] vesper_web_find append failed: ${e?.message || e}`);
                }
                return {
                    content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
                };
            } catch (error: any) {
                return {
                    content: [{ type: "text", text: `ERROR: web_find failed: ${error.message}` }],
                    isError: true,
                };
            }
        }
        case "vesper.fuse": {
            hydrateExternalKeys();
            const sources = Array.isArray(request.params.arguments?.sources)
                ? request.params.arguments?.sources
                : undefined;
            if (!sources || !Array.isArray(sources)) {
                return {
                    content: [{ type: "text", text: "ERROR: vesper.fuse requires 'sources' array." }],
                    isError: true,
                };
            }

            try {
                const mergeStrategyRaw = request.params.arguments?.merge_strategy
                    ? String(request.params.arguments?.merge_strategy).toLowerCase()
                    : undefined;
                const dedupRaw = request.params.arguments?.deduplication
                    ? String(request.params.arguments?.deduplication).toLowerCase()
                    : undefined;

                const merge_strategy = mergeStrategyRaw && (["union", "dedup"] as const).includes(mergeStrategyRaw as any)
                    ? (mergeStrategyRaw as any)
                    : undefined;
                const deduplication = dedupRaw && (["semantic", "exact", "none"] as const).includes(dedupRaw as any)
                    ? (dedupRaw as any)
                    : undefined;

                const result = await webFusionEngine.fuse({
                    sources: (sources as any[]).map((s) => ({
                        type: String(s?.type || "").trim().toLowerCase() as any,
                        query: String(s?.query || "").trim(),
                        max_results: s?.max_results !== undefined ? Number(s.max_results) : undefined,
                        min_stars: s?.min_stars !== undefined ? Number(s.min_stars) : undefined,
                        bucket: s?.bucket !== undefined ? String(s.bucket) : undefined,
                        path: s?.path !== undefined ? String(s.path) : undefined,
                        region: s?.region !== undefined ? String(s.region) : undefined,
                        credentials: s?.credentials ? {
                            accessKeyId: s.credentials.accessKeyId !== undefined ? String(s.credentials.accessKeyId) : undefined,
                            secretAccessKey: s.credentials.secretAccessKey !== undefined ? String(s.credentials.secretAccessKey) : undefined,
                            sessionToken: s.credentials.sessionToken !== undefined ? String(s.credentials.sessionToken) : undefined,
                            roleArn: s.credentials.roleArn !== undefined ? String(s.credentials.roleArn) : undefined,
                        } : undefined,
                    })),
                    merge_strategy,
                    deduplication,
                });

                return {
                    content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
                };
            } catch (error: any) {
                return {
                    content: [{ type: "text", text: `ERROR: vesper.fuse failed: ${error.message}` }],
                    isError: true,
                };
            }
        }
        case "vesper_extract_web": {
            hydrateExternalKeys();
            const url = String(request.params.arguments?.url || "").trim();
            const mode = request.params.arguments?.mode
                ? String(request.params.arguments?.mode).trim().toLowerCase()
                : "auto";
            const schema = request.params.arguments?.schema && typeof request.params.arguments.schema === "object"
                ? request.params.arguments.schema
                : undefined;

            if (!url) {
                return {
                    content: [{ type: "text", text: "ERROR: vesper_extract_web requires 'url'." }],
                    isError: true,
                };
            }

            try {
                const out = await webExtractorEngine.extract({
                    url,
                    mode: mode as any,
                    strict_schema: request.params.arguments?.strict_schema !== false,
                    schema: schema as any,
                });
                return {
                    content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
                };
            } catch (error: any) {
                return {
                    content: [{ type: "text", text: `ERROR: vesper_extract_web failed: ${error.message}` }],
                    isError: true,
                };
            }
        }
        case "unified_dataset_api": {
            hydrateExternalKeys();
            const operation = String(request.params.arguments?.operation || "").trim().toLowerCase();
            const source = String(request.params.arguments?.source || "auto").trim().toLowerCase() as "auto" | "huggingface" | "kaggle" | "openml" | "dataworld" | "arxiv" | "github" | "s3" | "bigquery";
            const includeUnavailable = request.params.arguments?.include_unavailable === true;
            const publicOnly = request.params.arguments?.public_only !== false;

            try {
                if (operation === "providers") {
                    return {
                        content: [{ type: "text", text: JSON.stringify({ providers: unifiedDatasetGateway.getProviderStatuses(includeUnavailable) }, null, 2) }],
                    };
                }

                if (operation === "discover") {
                    const query = String(request.params.arguments?.query || "").trim();
                    if (!query) {
                        throw new McpError(ErrorCode.InvalidParams, "query is required for operation='discover'");
                    }

                    const result = await unifiedDatasetGateway.discover({
                        query,
                        source,
                        limit: Number(request.params.arguments?.limit || 10),
                        publicOnly,
                    });
                    try {
                        appendLineageVersion({
                            datasetIdBase: `discover_${source}_${query || "query"}`,
                            tool: "unified_dataset_api.discover",
                            requestArgs: request.params.arguments as any,
                            output: { rows: Array.isArray(result.results) ? result.results.length : undefined },
                            sources: Array.isArray(result.results)
                                ? result.results.slice(0, 200).map((r: any) => ({
                                    source: String(r?.source || source || "unknown"),
                                    url: typeof r?.download_url === "string"
                                        ? r.download_url
                                        : (typeof r?.metadata_url === "string" ? r.metadata_url : undefined),
                                    at: new Date().toISOString(),
                                }))
                                : [],
                            steps: [
                                { step: "discover_requested", at: new Date().toISOString(), params: { query, source, limit: Number(request.params.arguments?.limit || 10), publicOnly } },
                                { step: "discover_completed", at: new Date().toISOString(), metrics: { result_count: Array.isArray(result.results) ? result.results.length : 0 } },
                            ],
                        });
                    } catch (e: any) {
                        console.error(`[Lineage] unified discover append failed: ${e?.message || e}`);
                    }
                    return {
                        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
                    };
                }

                if (operation === "download") {
                    const datasetId = String(request.params.arguments?.dataset_id || "").trim();
                    if (!datasetId) {
                        throw new McpError(ErrorCode.InvalidParams, "dataset_id is required for operation='download'");
                    }

                    const requestedTargetDir = request.params.arguments?.target_dir
                        ? String(request.params.arguments.target_dir).trim()
                        : request.params.arguments?.output_dir
                            ? String(request.params.arguments.output_dir).trim()
                            : "";
                    const targetDir = requestedTargetDir || process.cwd();

                    const result = await unifiedDatasetGateway.download({
                        datasetId,
                        source,
                        targetDir,
                        splits: request.params.arguments?.splits as string[] | undefined,
                    });
                    try {
                        upsertRegistry(result.dataset_id, result.copied_to || result.local_path, "completed");
                    } catch (e: any) {
                        console.error(`[Registry] Failed to write registry for ${result.dataset_id}: ${e?.message || e}`);
                    }
                    try {
                        const schemaAfter = await getSchemaSnapshot(result.copied_to || result.local_path);
                        const lineage = appendLineageVersion({
                            datasetIdBase: result.dataset_id,
                            tool: "unified_dataset_api.download",
                            requestArgs: request.params.arguments as any,
                            outputPath: result.copied_to || result.local_path,
                            output: {
                                local_path: result.copied_to || result.local_path,
                                format: path.extname(result.copied_to || result.local_path).replace(".", ""),
                                schema_after: schemaAfter,
                            },
                            sources: [{
                                source: source,
                                url: typeof result.dataset_id === "string" ? result.dataset_id : undefined,
                                at: new Date().toISOString(),
                            }],
                            steps: [
                                { step: "download_requested", at: new Date().toISOString(), params: { datasetId, source, targetDir } },
                                { step: "download_completed", at: new Date().toISOString(), metrics: { local_path: result.copied_to || result.local_path } },
                            ],
                        });
                        try {
                            upsertRegistry(lineage.datasetVersionId, result.copied_to || result.local_path, "completed");
                        } catch { }
                    } catch (e: any) {
                        console.error(`[Lineage] unified download append failed: ${e?.message || e}`);
                    }

                    return {
                        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
                    };
                }

                if (operation === "info") {
                    const datasetId = String(request.params.arguments?.dataset_id || "").trim();
                    if (!datasetId) {
                        throw new McpError(ErrorCode.InvalidParams, "dataset_id is required for operation='info'");
                    }

                    const result = await unifiedDatasetGateway.info({
                        datasetId,
                        source,
                        publicOnly,
                    });
                    return {
                        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
                    };
                }

                throw new McpError(ErrorCode.InvalidParams, `Unsupported operation: ${operation}`);
            } catch (error: any) {
                return {
                    content: [{ type: "text", text: `ERROR: unified gateway failed: ${error.message}` }],
                    isError: true,
                };
            }
        }

        case "vesper_search": {
            const query = String(request.params.arguments?.query);
            const limit = 5;
            const safeOnly = true; // Enable safe filter by default
            const enableJIT = request.params.arguments?.enable_jit !== false;

            if (!query) {
                throw new McpError(ErrorCode.InvalidParams, "Query is required");
            }

            const results = await searchEngine.search(query, { limit, safeOnly, enableJIT });
            const formattedOutput = formatSearchResults(results);

            return {
                content: [
                    {
                        type: "text",
                        text: formattedOutput,
                    },
                ],
            };
        }

        case "discover_datasets": {
            hydrateExternalKeys();
            const query = String(request.params.arguments?.query || "").trim();
            const source = String(request.params.arguments?.source || "huggingface").toLowerCase() as "huggingface" | "kaggle" | "openml" | "dataworld" | "arxiv";
            const limit = Number(request.params.arguments?.limit || 10);

            if (!query) {
                throw new McpError(ErrorCode.InvalidParams, "query is required");
            }

            try {
                const gatewayResult = await unifiedDatasetGateway.discover({
                    query,
                    source,
                    limit,
                    publicOnly: false,
                });
                const results = gatewayResult.results;

                const recipeScript = path.join(dataRoot, "python", "asset_downloader_engine.py");
                for (const ds of results.slice(0, limit)) {
                    const info = {
                        dataset_id: ds.id,
                        id: ds.id,
                        source: ds.source,
                        repo_id: ds.id,
                        total_images: ds.total_examples || 0,
                        image_column: undefined,
                        recipes_dir: path.join(dataRoot, "recipes"),
                    };
                    try {
                        await runPythonJson(recipeScript, ["build_recipe", JSON.stringify(info)]);
                    } catch {
                        // best-effort recipe generation; ignore discovery-time recipe failures
                    }
                }

                const formattedOutput = formatSearchResults(results.slice(0, limit));
                const noteBlock = gatewayResult.notes.length > 0
                    ? `\nGateway notes:\n- ${gatewayResult.notes.join("\n- ")}`
                    : "";
                return {
                    content: [{ type: "text", text: `${formattedOutput}${noteBlock}` }]
                };
            } catch (error: any) {
                return {
                    content: [{ type: "text", text: `ERROR: discover failed: ${error.message}` }],
                    isError: true,
                };
            }
        }

        case "download_dataset": {
            hydrateExternalKeys();
            const source = String(request.params.arguments?.source || "huggingface").toLowerCase() as "huggingface" | "kaggle" | "openml" | "dataworld";
            const datasetId = String(request.params.arguments?.dataset_id || "").trim();
            const requestedTargetDir = request.params.arguments?.target_dir
                ? String(request.params.arguments.target_dir).trim()
                : request.params.arguments?.output_dir
                    ? String(request.params.arguments.output_dir).trim()
                    : "";
            const targetDir = requestedTargetDir || process.cwd();

            if (!datasetId) {
                throw new McpError(ErrorCode.InvalidParams, "dataset_id is required");
            }

            try {
                const result = await unifiedDatasetGateway.download({
                    datasetId,
                    source,
                    targetDir,
                    splits: request.params.arguments?.splits as string[] | undefined,
                });
                try {
                    upsertRegistry(result.dataset_id, result.copied_to || result.local_path, "completed");
                } catch (e: any) {
                    console.error(`[Registry] Failed to write registry for ${result.dataset_id}: ${e?.message || e}`);
                }
                const noteBlock = result.notes.length > 0 ? `\nNotes:\n- ${result.notes.join("\n- ")}` : "";
                return {
                    content: [{ type: "text", text: JSON.stringify(result, null, 2) }]
                };
            } catch (error: any) {
                return {
                    content: [{ type: "text", text: `ERROR: download failed: ${error.message}` }],
                    isError: true,
                };
            }
        }

        case "vesper_download_assets": {
            hydrateExternalKeys();

            const datasetId = String(request.params.arguments?.dataset_id || "").trim();
            const source = String(request.params.arguments?.source || "").trim().toLowerCase();
            // Auto-infer repo_id from dataset_id if not provided (common for HuggingFace)
            const repoId = request.params.arguments?.repo_id 
                ? String(request.params.arguments.repo_id) 
                : (source === "huggingface" && datasetId.includes("/") ? datasetId : undefined);
            const kaggleRef = request.params.arguments?.kaggle_ref ? String(request.params.arguments.kaggle_ref) : undefined;
            const urls = Array.isArray(request.params.arguments?.urls)
                ? (request.params.arguments?.urls as unknown[]).map(v => String(v))
                : undefined;
            const outputFormat = String(request.params.arguments?.output_format || "webdataset");
            const requestedOutputDir = request.params.arguments?.target_dir
                ? String(request.params.arguments.target_dir).trim()
                : request.params.arguments?.output_dir
                    ? String(request.params.arguments.output_dir).trim()
                    : undefined;
            const maxItems = request.params.arguments?.max_items ? Number(request.params.arguments.max_items) : undefined;
            const workers = request.params.arguments?.workers ? Number(request.params.arguments.workers) : 8;
            const imageColumn = request.params.arguments?.image_column ? String(request.params.arguments.image_column) : undefined;

            if (!datasetId || !source) {
                throw new McpError(ErrorCode.InvalidParams, "dataset_id and source are required");
            }

            if (source === "kaggle" && !dataIngestor.hasKaggleCredentials()) {
                return {
                    content: [{ type: "text", text: "Kaggle support requires API key. Run 'vespermcp config keys' (30 seconds)." }],
                    isError: true,
                };
            }

            const requiredModules: Array<{ module: string; packageName: string }> = [
                { module: "aiohttp", packageName: "aiohttp" },
            ];
            if (source === "url") {
                requiredModules.push({ module: "aiofiles", packageName: "aiofiles" });
            }
            if (source === "huggingface") {
                requiredModules.push({ module: "datasets", packageName: "datasets" });
                requiredModules.push({ module: "PIL", packageName: "Pillow" });
            }
            if (source === "kaggle") {
                requiredModules.push({ module: "kaggle", packageName: "kaggle" });
            }

            try {
                await ensurePythonModules(requiredModules);
            } catch (error: any) {
                return {
                    content: [{ type: "text", text: `ERROR: Python dependency setup failed: ${error.message}` }],
                    isError: true,
                };
            }

            const scriptPath = path.join(dataRoot, "python", "asset_downloader_engine.py");
            const payload = {
                dataset_id: datasetId,
                source,
                repo_id: repoId,
                kaggle_ref: kaggleRef,
                urls,
                output_format: outputFormat,
                output_dir: requestedOutputDir,
                max_items: maxItems,
                workers,
                image_column: imageColumn,
                output_root: requestedOutputDir || process.cwd(),
                recipes_dir: path.join(dataRoot, "recipes"),
            };

            try {
                const result = await runPythonJson(scriptPath, ["download", JSON.stringify(payload)]);
                if (!result?.ok) {
                    const errMsg = result?.error || "Unknown error";
                    // Enhance error messages for common failures
                    let hint = "";
                    if (errMsg.includes("No image column")) {
                        hint = "\n\nHint: Specify image_column parameter with the column name containing images/URLs.";
                    } else if (errMsg.includes("Authentication") || errMsg.includes("401") || errMsg.includes("403")) {
                        hint = "\n\nHint: Use configure_keys tool to set HF_TOKEN for gated/private datasets.";
                    }
                    return {
                        content: [{ type: "text", text: `ERROR: asset download failed: ${errMsg}${hint}` }],
                        isError: true,
                    };
                }

                return {
                    content: [{ type: "text", text: JSON.stringify(result.result, null, 2) }],
                };
            } catch (error: any) {
                return {
                    content: [{ type: "text", text: `ERROR: asset downloader execution failed: ${error.message}` }],
                    isError: true,
                };
            }
        }

        case "configure_keys": {
            const hfToken = String(request.params.arguments?.hf_token || "").trim();
            const kaggleUsername = String(request.params.arguments?.kaggle_username || "").trim();
            const kaggleKey = String(request.params.arguments?.kaggle_key || "").trim();
            const dataworldToken = String(request.params.arguments?.dataworld_token || "").trim();

            const saved: string[] = [];
            const methods: string[] = [];

            if (hfToken) {
                const r = secureKeys.set("hf_token", hfToken);
                if (r.ok) {
                    process.env.HF_TOKEN = hfToken;
                    saved.push("HF token");
                    if (r.method) methods.push(r.method);
                }
            }
            if (kaggleUsername) {
                const r = secureKeys.set("kaggle_username", kaggleUsername);
                if (r.ok) {
                    process.env.KAGGLE_USERNAME = kaggleUsername;
                    saved.push("Kaggle username");
                    if (r.method) methods.push(r.method);
                }
            }
            if (kaggleKey) {
                const r = secureKeys.set("kaggle_key", kaggleKey);
                if (r.ok) {
                    process.env.KAGGLE_KEY = kaggleKey;
                    saved.push("Kaggle key");
                    if (r.method) methods.push(r.method);
                }
            }
            if (dataworldToken) {
                const r = secureKeys.set("dataworld_token", dataworldToken);
                if (r.ok) {
                    process.env.DW_AUTH_TOKEN = dataworldToken;
                    saved.push("data.world token");
                    if (r.method) methods.push(r.method);
                }
            }

            if (saved.length === 0) {
                return {
                    content: [{ type: "text", text: "No keys provided. Core Vesper tools continue to work without API keys." }]
                };
            }

            return {
                content: [{ type: "text", text: `Key saved securely. Updated: ${saved.join(", ")}.` }]
            };
        }

        case "get_dataset_info": {
            const datasetId = String(request.params.arguments?.dataset_id);
            if (!datasetId) {
                throw new McpError(ErrorCode.InvalidParams, "dataset_id is required");
            }
            const dataset = metadataStore.getDataset(datasetId);
            if (!dataset) {
                // Fallback: check the registry for local path info
                const regEntry = getRegistryEntry(datasetId);
                const regPath = regEntry?.local_path || (regEntry as any)?.path;
                if (regEntry) {
                    const exists = regPath && fs.existsSync(regPath);
                    return {
                        content: [{ type: "text", text: `**${datasetId}** (from registry)\n- Local path: ${regPath || "unknown"}\n- Status: ${regEntry.status || "unknown"}${exists ? "" : " (file missing)"}\n\nNote: Full metadata not available in metadata store. Use prepare_dataset to get full details.` }],
                    };
                }
                return {
                    content: [{ type: "text", text: `ERROR: Dataset not found: ${datasetId}. Use vesper_list_datasets to see available datasets, or prepare_dataset to add new ones.` }],
                    isError: true,
                };
            }

            // Refresh historical estimates even when they are nonzero.
            if (dataset.source === "huggingface") {
                try { await refreshHFCounts(dataset); metadataStore.saveDataset(dataset); }
                catch (error: any) { console.error(`[Metadata] Exact HF size unavailable: ${error.message}`); }
            }

            const formattedOutput = formatDatasetInfo(dataset);
            return { content: [{ type: "text", text: formattedOutput }] };
        }

        case "quality_analyze":
        case "analyze_quality":
        case "analyze_image_quality":
        case "analyze_media_quality":
        case "generate_quality_report": {
            const resolvedOperation = request.params.name === "analyze_image_quality"
                ? "image"
                : request.params.name === "analyze_media_quality"
                    ? "media"
                    : request.params.name === "generate_quality_report"
                        ? "report"
                        : String(request.params.arguments?.operation || "dataset").toLowerCase();

            if (resolvedOperation === "image") {
                const inputPath = String(request.params.arguments?.path || "").trim();
                if (!inputPath || !fs.existsSync(inputPath)) {
                    throw new McpError(ErrorCode.InvalidParams, `Path not found: ${inputPath}`);
                }
                const report = await imageAnalyzer.analyze(inputPath);
                return { content: [{ type: "text", text: JSON.stringify(report, null, 2) }] };
            }

            if (resolvedOperation === "media") {
                const inputPath = String(request.params.arguments?.path || "").trim();
                if (!inputPath || !fs.existsSync(inputPath)) {
                    throw new McpError(ErrorCode.InvalidParams, `Path not found: ${inputPath}`);
                }
                const report = await mediaAnalyzer.analyze(inputPath);
                return { content: [{ type: "text", text: JSON.stringify(report, null, 2) }] };
            }

            if (resolvedOperation === "report") {
                const datasetId = String(request.params.arguments?.dataset_id || "").trim();
                const datasetPath = String(request.params.arguments?.dataset_path || "").trim();
                if (!datasetId) {
                    throw new McpError(ErrorCode.InvalidParams, "dataset_id is required for operation='report'");
                }
                if (!datasetPath || !fs.existsSync(datasetPath)) {
                    throw new McpError(ErrorCode.InvalidParams, `Dataset path not found: ${datasetPath}`);
                }
                const metadata = await metadataStore.getDataset(datasetId);
                const textQuality = null;
                const report = await qualityOrchestrator.generateReport(datasetId, datasetPath, textQuality);
                if (metadata) {
                    metadata.unified_quality_report = report;
                    await metadataStore.saveDataset(metadata);
                }
                return { content: [{ type: "text", text: JSON.stringify(report, null, 2) }] };
            }

            const datasetId = String(request.params.arguments?.dataset_id || "").trim();
            if (!datasetId) {
                throw new McpError(ErrorCode.InvalidParams, "dataset_id is required for operation='dataset'");
            }
            const safeId = toSafeDatasetPathFragment(datasetId);
            const parquetPath = path.join(dataRoot, "data", "raw", `${safeId}.parquet`);
            const csvPath = path.join(dataRoot, "data", "raw", `${safeId}.csv`);
            let filePath = fs.existsSync(parquetPath) ? parquetPath : csvPath;

            // Demo Fallback for easy testing
            if (datasetId === "demo" || !fs.existsSync(filePath)) {
                const demoParquetPath = path.join(dataRoot, "e2e_demo_output", "raw_data.parquet");
                const demoCsvPath = path.join(dataRoot, "e2e_demo_output", "raw_data.csv");
                if (fs.existsSync(demoParquetPath)) {
                    filePath = demoParquetPath;
                } else if (fs.existsSync(demoCsvPath)) {
                    filePath = demoCsvPath;
                } else if (datasetId !== "demo") {
                    return {
                        content: [{ type: "text", text: `ERROR: Local data file for ${datasetId} not found. Try running prepare_dataset first, or use 'demo' as the dataset_id.` }],
                        isError: true
                    };
                }
            }

            const report = await qualityAnalyzer.analyze(filePath);
            return {
                content: [{ type: "text", text: JSON.stringify(report, null, 2) }]
            };
        }

        case "preview_cleaning": {
            const datasetId = String(request.params.arguments?.dataset_id);
            const safeId = toSafeDatasetPathFragment(datasetId);
            const parquetPath = path.join(dataRoot, "data", "raw", `${safeId}.parquet`);
            const csvPath = path.join(dataRoot, "data", "raw", `${safeId}.csv`);
            let filePath = fs.existsSync(parquetPath) ? parquetPath : csvPath;

            if (datasetId === "demo" || !fs.existsSync(filePath)) {
                const demoParquetPath = path.join(dataRoot, "e2e_demo_output", "raw_data.parquet");
                const demoCsvPath = path.join(dataRoot, "e2e_demo_output", "raw_data.csv");
                if (fs.existsSync(demoParquetPath)) {
                    filePath = demoParquetPath;
                } else if (fs.existsSync(demoCsvPath)) {
                    filePath = demoCsvPath;
                } else {
                    throw new McpError(ErrorCode.InvalidParams, `Local data file not found for ${datasetId}. Please run prepare_dataset first.`);
                }
            }

            const report = await qualityAnalyzer.analyze(filePath);

            // Phase 1: Target Detection
            // We use the same TargetDetector instance inside CleaningPlanner now? 
            // Actually, we instantiated it inside CleaningPlanner, so we just need to pass the file path 
            // OR let the planner handle it if we update its signature to accept filePath.

            // Let's check `CleaningPlanner.generatePlan` signature again.
            // We updated it to accept `targetInfo`.

            // So we need to run detection HERE and pass it.
            // But `TargetDetector` is not exposed in `index.ts` scope yet.
            // Let's create a global instance or use the one inside planner if exposed (it's private).

            // Better approach: Instantiate TargetDetector here in index.ts for the tool content.


            // Quick fix: Instantiate local detector or make global.
            // I'll make a global `targetDetector` constant in index.ts
            // But wait, I updated `CleaningPlanner` to instantiate its own detector.
            // Does `CleaningPlanner` use it? No, I commented out the logic because it needed `filePath`.

            // RETRY STRATEGY: 
            // 1. Instantiate `targetDetector` in `index.ts`.
            // 2. Run `detectTarget(filePath)`.
            // 3. Pass result to `cleaningPlanner.generatePlan(..., targetInfo)`.

            // I need to add `const targetDetector = new TargetDetector(__dirname);` to imports/init section first.
            // But since I'm in this tool, I can't look back.
            // I will assume I can add it, or just do it inside the case for now.

            // To do it properly, I should have added `targetDetector` to the global scope in previous step.
            // Let's do that in a separate step if needed. 
            // For now, I'll instantiate it here.
            const { TargetDetector } = await import("./preparation/target-detector.js");
            const detector = new TargetDetector(__dirname);
            const targetResult = await detector.detectTarget(filePath);

            const targetInfo = targetResult.target_column ? {
                target: targetResult.target_column,
                confidence: targetResult.confidence
            } : undefined;

            const plan = await cleaningPlanner.generatePlan(datasetId, report, undefined, targetInfo);

            let explanation = `### Cleaning Plan for ${datasetId}\n\n`;

            if (targetInfo && targetInfo.target !== "target" && targetInfo.confidence > 0.7) {
                explanation += `**Target Detected**: '${targetInfo.target}' (Confidence: ${targetInfo.confidence.toFixed(2)})\n`;
                explanation += `   - **Action**: Renaming to 'target' for consistency.\n\n`;
            }

            explanation += `Estimated Quality Improvement: +${plan.estimated_impact.quality_score_improvement} points\n\n`;
            if (plan.operations.length === 0) {
                explanation += "No cleaning operations required.";
            } else {
                plan.operations.forEach((op, i) => {
                    explanation += `${i + 1}. **${op.type}**: ${op.reason}\n`;
                });
            }

            return {
                content: [{ type: "text", text: explanation }]
            };
        }

        case "custom_clean": {
            const datasetId = String(request.params.arguments?.dataset_id);
            const ops = (request.params.arguments?.operations || [{ type: "CleanText", params: request.params.arguments?.cleaning_options }]) as any[];

            if (!datasetId || datasetId === "undefined") {
                throw new McpError(ErrorCode.InvalidParams, "dataset_id is required");
            }
            if (!ops || !Array.isArray(ops) || ops.length === 0) {
                throw new McpError(ErrorCode.InvalidParams, "operations array is required and must not be empty. Supported operations: RemoveDuplicates, DropColumns, FillMissing, FixTypes, RemoveOutliers, EncodeCategories");
            }

            // Pre-check: verify dataset file exists before starting the job
            const cleanRegEntry = getRegistryEntry(datasetId);
            const cleanRegPath = cleanRegEntry?.local_path || (cleanRegEntry as any)?.path;
            const cleanDlStatus = metadataStore.getDownloadStatus(datasetId);
            const cleanSafeId = toSafeDatasetPathFragment(datasetId);
            const cleanDataExists = (cleanRegPath && fs.existsSync(cleanRegPath)) ||
                (cleanDlStatus?.local_path && fs.existsSync(cleanDlStatus.local_path)) ||
                fs.existsSync(path.join(dataRoot, "data", "raw", `${cleanSafeId}.parquet`)) ||
                fs.existsSync(path.join(dataRoot, "data", "raw", `${cleanSafeId}.csv`)) ||
                fs.existsSync(path.join(dataRoot, "data", "raw", `${cleanSafeId}.feather`)) ||
                fs.existsSync(datasetId);

            if (!cleanDataExists) {
                return {
                    content: [{ type: "text", text: `Dataset '${datasetId}' not found locally. Download it first using download_dataset or prepare_dataset, then run custom_clean.` }],
                    isError: true,
                };
            }

            const job = jobManager.createJob("clean", 0, { datasetId, ops });

            return {
                content: [{ type: "text", text: `Cleaning job started. ID: ${job.id}. Use check_job_status to monitor progress.` }]
            };
        }

        case "prepare_dataset": {
            hydrateExternalKeys();
            const query = String(request.params.arguments?.query);
            const requirements = request.params.arguments?.requirements ? String(request.params.arguments?.requirements) : undefined;

            const requestedOutputDir = request.params.arguments?.target_dir
                ? String(request.params.arguments.target_dir).trim()
                : request.params.arguments?.output_dir
                    ? String(request.params.arguments.output_dir).trim()
                    : "";
            const outputDir = requestedOutputDir || process.cwd();

            if (!query || query === "undefined") {
                throw new McpError(ErrorCode.InvalidParams, "query is required - describe the dataset you need or provide a dataset ID");
            }

            const job = jobManager.createJob("prepare", 0, { ...request.params.arguments, query, requirements, outputDir });

            return {
                content: [{ type: "text", text: `Preparation job started. ID: ${job.id}. Vesper is finding and preparing the best dataset for you. Use check_job_status to monitor progress.` }]
            };
        }

        case "compare_datasets": {
            const datasetIds = request.params.arguments?.dataset_ids as string[];
            const datasets = datasetIds.map(id => metadataStore.getDataset(id)).filter(d => !!d);

            let comparison = "| Metric | " + datasets.map(d => d!.name).join(" | ") + " |\n";
            comparison += "| :--- | " + datasets.map(() => " :---: ").join("|") + " |\n";
            comparison += "| Quality Score | " + datasets.map(d => `${d!.quality_score}/100`).join(" | ") + " |\n";
            comparison += "| License | " + datasets.map(d => d!.license.category).join(" | ") + " |\n";
            comparison += "| Downloads | " + datasets.map(d => d!.downloads).join(" | ") + " |\n";
            comparison += "| Domain | " + datasets.map(d => d!.domain).join(" | ") + " |\n";

            return {
                content: [{ type: "text", text: comparison }]
            };
        }

        case "cancel_job": {
            const job = jobManager.cancelJob(String(request.params.arguments?.job_id));
            return { content: [{ type: "text", text: formatJobStatus(job) }] };
        }
        case "check_job_status": {
            const jobId = String(request.params.arguments?.job_id);
            const job = jobManager.getJob(jobId);
            if (!job) {
                throw new McpError(ErrorCode.InvalidParams, `Job not found: ${jobId}`);
            }

            const activeStatuses = new Set(["pending", "queued", "running", "retrying"]);
            const now = Date.now();
            const last = jobStatusLastPoll[jobId] || 0;
            const minPollMs = 3000;
            if (activeStatuses.has(job.status) && (now - last) < minPollMs) {
                const waitMs = minPollMs - (now - last);
                return {
                    content: [{ type: "text", text: `No significant status change yet. Please poll again in ~${Math.ceil(waitMs / 1000)}s.` }]
                };
            }
            jobStatusLastPoll[jobId] = now;

            if (job.status === "completed") {
                try {
                    const meta = job.metadata ? JSON.parse(job.metadata as any) : {};
                    const baseId = String(meta?.datasetId || meta?.dataset_id || meta?.query || job.id);
                    const outPath = typeof job.result_url === "string" ? job.result_url : undefined;
                    appendLineageVersion({
                        datasetIdBase: baseId,
                        tool: `job:${job.type}`,
                        requestArgs: {
                            dataset_id: meta?.datasetId || meta?.dataset_id,
                            query: meta?.query,
                            pipeline_id: meta?.pipeline_id,
                            agent_id: meta?.agent_id,
                        },
                        outputPath: outPath,
                        output: {},
                        steps: [
                            { step: `${job.type}_started`, at: job.created_at, params: meta || {} },
                            { step: `${job.type}_completed`, at: job.updated_at || new Date().toISOString(), metrics: { progress: job.progress } },
                        ],
                    });
                } catch (e: any) {
                    console.error(`[Lineage] check_job_status append failed: ${e?.message || e}`);
                }
            }

            return {
                content: [{ type: "text", text: formatJobStatus(job) }]
            };
        }

        case "export_dataset": {
            const datasetId = String(request.params.arguments?.dataset_id);
            const isDirectLocalInput = isDirectLocalDatasetReference(datasetId);
            const intermediateArtifacts = new Set<string>();
            const requestedTargetDir = request.params.arguments?.target_dir
                ? String(request.params.arguments?.target_dir).trim()
                : request.params.arguments?.output_dir
                    ? String(request.params.arguments?.output_dir).trim()
                    : "";
            const targetDir = path.resolve(requestedTargetDir || process.cwd());
            const requestedFormat = String(request.params.arguments?.format || "feather") as import("./export/types.js").ExportFormat;
            const fastMode = request.params.arguments?.fast === true;
            const preview = request.params.arguments?.preview === true;
            const sampleRows = request.params.arguments?.sample_rows ? Number(request.params.arguments.sample_rows) : undefined;
            const columns = request.params.arguments?.columns as string[] | undefined;
            const compression = request.params.arguments?.compression ? String(request.params.arguments.compression) : undefined;

            // Use Metadata or Registry to find the actual local file
            const preferredLookupDirs = [targetDir, process.cwd()];
            let sourcePath = resolveDatasetLocalPath(datasetId, preferredLookupDirs);

            if (!sourcePath) {
                console.error(`[Export] No local data found for ${datasetId}. Attempting to prepare automatically...`);

                // Start a prepare job for this dataset id (acts like calling prepare_dataset)
                try {
                    jobManager.createJob("prepare", 0, { query: datasetId, requirements: undefined, downloadImages: false, outputDir: process.cwd() });
                } catch (e: any) {
                    console.error(`[Export] Failed to start prepare job for ${datasetId}: ${e?.message || e}`);
                }

                // Poll for download status or registry entry until local_path appears or timeout
                const wait = (ms: number) => new Promise(res => setTimeout(res, ms));
                const maxWait = 120_000; // 120s
                const interval = 2000;
                let waited = 0;
                while (waited < maxWait) {
                    const resolved = resolveDatasetLocalPath(datasetId, preferredLookupDirs);
                    if (resolved) {
                        sourcePath = resolved;
                        console.error(`[Export] Local data is now available for ${datasetId}: ${sourcePath}`);
                        break;
                    }
                    await wait(interval);
                    waited += interval;
                }

                // If still no sourcePath, return helpful error listing prepared datasets
                if (!sourcePath) {
                    const entries = readRegistry();
                    const listText = entries.length === 0 ? "(no prepared datasets found)" : entries.map(e => `- ${e.dataset_id || (e as any).id || "unknown"}: ${e.local_path || (e as any).path || "unknown"}`).slice(0, 10).join("\n") + (entries.length > 10 ? "\n...and " + (entries.length - 10) + " more" : "");
                    return {
                        content: [{ type: "text", text: `ERROR: No local data found for ${datasetId} after attempting prepare. Check credentials and try running prepare_dataset manually. Prepared datasets:\n${listText}` }],
                        isError: true
                    };
                }
            }

            sourcePath = ensureExportableLocalPath(sourcePath);
            try {
                if (!isDirectLocalInput && shouldTrackExportPath(sourcePath)) {
                    upsertRegistry(datasetId, sourcePath, "completed");
                }
            } catch (e: any) {
                console.error(`[Registry] Failed to normalize registry path for ${datasetId}: ${e?.message || e}`);
            }

            // If NOT fast mode, run quality/cleaning pipeline first (only for csv/parquet compat)
            if (!fastMode) {
                const currentExt = path.extname(sourcePath).substring(1).toLowerCase();
                const pipelineFmt = (requestedFormat === "csv" || requestedFormat === "parquet") ? requestedFormat : "parquet";
                const pipelineCompatibleInput = currentExt === "csv" || currentExt === "parquet";
                if (!pipelineCompatibleInput) {
                    console.error(`[Export] Skipping pipeline for ${currentExt} input; using direct exporter conversion.`);
                } else if (currentExt !== pipelineFmt) {
                    console.error(`[Export] Running quality/cleaning pipeline (use fast=true to skip)...`);
                    try {
                        const beforeStagingPath = sourcePath;
                        sourcePath = ensureLocalPipelineSource(sourcePath, datasetId, targetDir);
                        if (path.resolve(beforeStagingPath) !== path.resolve(sourcePath)) {
                            intermediateArtifacts.add(sourcePath);
                        }
                        const pipelineResult = await pipelineExecutor.runPipeline(datasetId, sourcePath, pipelineFmt as "csv" | "parquet");
                        if (pipelineResult.final_output_path) {
                            if (path.resolve(pipelineResult.final_output_path) !== path.resolve(sourcePath)) {
                                intermediateArtifacts.add(pipelineResult.final_output_path);
                            }
                            sourcePath = pipelineResult.final_output_path;
                            try {
                                // Update registry to point to pipeline's final output
                                if (!isDirectLocalInput && shouldTrackExportPath(sourcePath)) {
                                    upsertRegistry(datasetId, sourcePath, "completed");
                                }
                            } catch (e: any) {
                                console.error(`[Registry] Failed to update registry for ${datasetId}: ${e?.message || e}`);
                            }
                        }
                    } catch (err: any) {
                        console.error(`[Export] Pipeline warning: ${err.message}. Continuing with raw file.`);
                    }
                }
            } else {
                console.error(`[Export] Fast mode - skipping quality analysis and cleaning`);
            }

            // Build export options
            const exportOpts: Record<string, any> = {};
            if (compression) exportOpts.compression = compression;
            if (preview) exportOpts.preview = true;
            if (sampleRows) exportOpts.sample_rows = sampleRows;
            if (columns) exportOpts.columns = columns;

            try {
                // Determine output file name
                const extMap: Record<string, string> = { feather: ".feather", parquet: ".parquet", csv: ".csv", jsonl: ".jsonl", arrow: ".arrow", tfrecord: ".tfrecord" };
                const ext = extMap[requestedFormat] || ".feather";
                const safeName = getExportFileStem(datasetId);
                const outDir = targetDir;
                if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
                const outputFile = path.join(outDir, `${safeName}${ext}`);

                const schemaBefore = await getSchemaSnapshot(sourcePath);
                const result = await dataExporter.export(sourcePath, outputFile, requestedFormat, exportOpts);
                const schemaAfter = await getSchemaSnapshot(result.output_path);

                const lineage = appendLineageVersion({
                    datasetIdBase: datasetId,
                    tool: "export_dataset",
                    requestArgs: request.params.arguments as any,
                    outputPath: result.output_path,
                    output: {
                        rows: result.rows,
                        columns: result.columns,
                        format: requestedFormat,
                        size_mb: result.file_size_mb,
                        schema_before: schemaBefore,
                        schema_after: schemaAfter,
                    },
                    steps: [
                        { step: "source_resolved", at: new Date().toISOString(), params: { sourcePath } },
                        { step: "exported", at: new Date().toISOString(), params: { format: requestedFormat, compression }, metrics: { rows: result.rows, columns: result.columns } },
                    ],
                });
                try {
                    upsertRegistry(lineage.datasetVersionId, result.output_path, "completed");
                } catch { }

                // Build rich response
                let msg = `**Export complete**\n`;
                msg += `- **File**: ${result.output_path}\n`;
                msg += `- **Version**: ${lineage.datasetVersionId}\n`;
                msg += `- **Lineage**: ${lineage.lineagePath}\n`;
                msg += `- **Format**: ${result.format}${result.compression ? ` (${result.compression})` : ""}\n`;
                msg += `- **Rows**: ${result.rows?.toLocaleString()}${result.columns ? " × " + result.columns + " cols" : ""}\n`;
                if (result.file_size_mb !== undefined) msg += `- **Size**: ${result.file_size_mb} MB\n`;
                if (result.elapsed_seconds !== undefined) msg += `- **Time**: ${result.elapsed_seconds}s\n`;
                if (result.preview_path) msg += `- **Preview**: ${result.preview_path}\n`;
                msg += `\n`;
                if (requestedFormat === "feather") {
                    msg += `**Inspect with:**\n`;
                    msg += `  Python: \`pd.read_feather('${result.output_path}').head()\`\n`;
                    msg += `  DuckDB: \`SELECT * FROM '${result.output_path}' LIMIT 50;\`\n`;
                } else if (requestedFormat === "parquet") {
                    msg += `**Inspect with:**\n`;
                    msg += `  Python: \`pd.read_parquet('${result.output_path}').head()\`\n`;
                    msg += `  DuckDB: \`SELECT * FROM '${result.output_path}' LIMIT 50;\`\n`;
                }

                cleanupIntermediateArtifacts(intermediateArtifacts, result.output_path);

                return { content: [{ type: "text", text: msg }] };
            } catch (error: any) {
                return {
                    content: [{ type: "text", text: `ERROR: Export failed: ${error.message}` }],
                    isError: true
                };
            }
        }

        case "vesper_list_datasets": {
            const entries = readRegistry();
            if (entries.length === 0) {
                return {
                    content: [{ type: "text", text: "No prepared datasets found in the Vesper registry. Use prepare_dataset or download_dataset to add datasets." }]
                };
            }
            const lines = entries.map((e, i) => {
                const id = e.dataset_id || (e as any).id || "unknown";
                const localPath = e.local_path || (e as any).path || "unknown";
                const exists = typeof localPath === "string" && localPath !== "unknown" && fs.existsSync(localPath);
                return `${i + 1}. **${id}**\n   Path: ${localPath}\n   Status: ${e.status || "unknown"}${exists ? "" : " (file missing)"}`;
            });
            return {
                content: [{ type: "text", text: `**Vesper Registry** (${entries.length} dataset${entries.length !== 1 ? "s" : ""}):\n\n${lines.join("\n\n")}` }]
            };
        }


        case "vesper_convert_format": {
            const filePath = String(request.params.arguments?.file_path || "").trim();
            const targetFormat = String(request.params.arguments?.target_format || "").trim().toLowerCase();

            if (!filePath) {
                throw new McpError(ErrorCode.InvalidParams, "file_path is required");
            }
            if (!["csv", "parquet", "json", "jsonl"].includes(targetFormat)) {
                throw new McpError(ErrorCode.InvalidParams, "target_format must be one of: csv, parquet, json, jsonl");
            }
            if (!fs.existsSync(filePath)) {
                return {
                    content: [{ type: "text", text: `ERROR: File not found: ${filePath}` }],
                    isError: true,
                };
            }

            const inputExt = path.extname(filePath).toLowerCase();
            const extMap: Record<string, string> = { csv: ".csv", parquet: ".parquet", json: ".json", jsonl: ".jsonl" };
            const outputExt = extMap[targetFormat];

            if (inputExt === outputExt) {
                return {
                    content: [{ type: "text", text: `File is already in ${targetFormat} format: ${filePath}` }],
                };
            }

            const outputPath = filePath.replace(/\.[^.]+$/, outputExt);

            try {
                await ensurePythonModules([{ module: "polars", packageName: "polars" }]);
                const convertScript = path.join(dataRoot, "python", "convert_engine.py");
                const schemaBefore = await getSchemaSnapshot(filePath);
                const result = await runPythonJson(convertScript, [filePath, outputPath]);
                const schemaAfter = await getSchemaSnapshot(outputPath);

                if (!result.ok) {
                    return {
                        content: [{ type: "text", text: `ERROR: Conversion failed: ${result.error}` }],
                        isError: true,
                    };
                }

                // Register converted file in the registry
                const datasetId = path.basename(outputPath, outputExt);
                try {
                    upsertRegistry(datasetId, outputPath, "completed");
                } catch (e: any) {
                    console.error(`[Convert] Registry write failed: ${e?.message || e}`);
                }

                const lineage = appendLineageVersion({
                    datasetIdBase: datasetId,
                    tool: "vesper_convert_format",
                    requestArgs: request.params.arguments as any,
                    outputPath,
                    output: {
                        rows: result.rows,
                        columns: result.columns,
                        format: targetFormat,
                        size_mb: result.size_mb,
                        schema_before: schemaBefore,
                        schema_after: schemaAfter,
                    },
                    steps: [
                        { step: "converted", at: new Date().toISOString(), params: { from: inputExt, to: outputExt } },
                    ],
                });
                try {
                    upsertRegistry(lineage.datasetVersionId, outputPath, "completed");
                } catch { }

                let msg = `**Conversion complete**\n`;
                msg += `- **Input**: ${filePath} (${inputExt.slice(1)})\n`;
                msg += `- **Output**: ${result.output_path} (${targetFormat})\n`;
                msg += `- **Version**: ${lineage.datasetVersionId}\n`;
                msg += `- **Lineage**: ${lineage.lineagePath}\n`;
                msg += `- **Rows**: ${result.rows?.toLocaleString()}${result.columns ? " × " + result.columns + " cols" : ""}\n`;
                if (result.size_mb !== undefined) msg += `- **Size**: ${result.size_mb} MB\n`;

                return { content: [{ type: "text", text: msg }] };
            } catch (error: any) {
                return {
                    content: [{ type: "text", text: `ERROR: Conversion failed: ${error.message}` }],
                    isError: true,
                };
            }
        }

        case "vesper_normalize_schema": {
            const filePath = String(request.params.arguments?.file_path || "").trim();
            const outputFormat = String(request.params.arguments?.output_format || "jsonl").trim().toLowerCase();
            const outputDirRaw = request.params.arguments?.output_dir ? String(request.params.arguments.output_dir).trim() : "";
            const flattenMetadataJson = request.params.arguments?.flatten_metadata_json !== false;
            const maxKeys = Number(request.params.arguments?.max_keys ?? 200);
            const extrasMode = String(request.params.arguments?.extras_mode || "blob").trim().toLowerCase();

            if (!filePath) {
                throw new McpError(ErrorCode.InvalidParams, "file_path is required");
            }
            if (!["jsonl", "json"].includes(outputFormat)) {
                throw new McpError(ErrorCode.InvalidParams, "output_format must be one of: jsonl, json");
            }
            if (!fs.existsSync(filePath)) {
                return { content: [{ type: "text", text: `ERROR: File not found: ${filePath}` }], isError: true };
            }

            const outDir = outputDirRaw || path.join(dataRoot, "data", "normalized_schema");
            if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

            const baseName = path.parse(filePath).name || `normalized_${Date.now()}`;
            const outputPath = path.join(outDir, `${baseName}.normalized.${outputFormat}`);

            try {
                const scriptPath = path.join(dataRoot, "python", "normalize_schema_engine.py");
                const options = {
                    flatten_metadata_json: !!flattenMetadataJson,
                    max_keys: Number.isFinite(maxKeys) ? maxKeys : 200,
                    extras_mode: ["blob", "drop"].includes(extrasMode) ? extrasMode : "blob",
                };
                const schemaBefore = await getSchemaSnapshot(filePath);
                const result = await runPythonJson(scriptPath, [filePath, outputPath, JSON.stringify(options)]);
                const schemaAfter = await getSchemaSnapshot(outputPath);

                if (!result.ok) {
                    return { content: [{ type: "text", text: `ERROR: Schema normalization failed: ${result.error}` }], isError: true };
                }

                // Register normalized file to make follow-up conversion easier.
                try {
                    const datasetId = path.basename(outputPath, path.extname(outputPath));
                    upsertRegistry(datasetId, outputPath, "completed");
                } catch (e: any) {
                    console.error(`[NormalizeSchema] Registry write failed: ${e?.message || e}`);
                }

                const lineage = appendLineageVersion({
                    datasetIdBase: path.basename(outputPath, path.extname(outputPath)),
                    tool: "vesper_normalize_schema",
                    requestArgs: request.params.arguments as any,
                    outputPath,
                    output: {
                        rows: result.rows,
                        columns: result.columns,
                        format: outputFormat,
                        schema_before: schemaBefore,
                        schema_after: schemaAfter,
                    },
                    steps: [
                        { step: "schema_normalized", at: new Date().toISOString(), params: options, metrics: { flattened_keys: result.flattened_keys } },
                    ],
                });
                try {
                    upsertRegistry(lineage.datasetVersionId, outputPath, "completed");
                } catch { }

                let msg = `**Schema normalization complete**\n`;
                msg += `- **Input**: ${filePath}\n`;
                msg += `- **Output**: ${result.output_path}\n`;
                msg += `- **Version**: ${lineage.datasetVersionId}\n`;
                msg += `- **Lineage**: ${lineage.lineagePath}\n`;
                msg += `- **Rows**: ${result.rows?.toLocaleString?.() ?? result.rows}\n`;
                msg += `- **Columns**: ${result.columns}\n`;
                msg += `- **Flattened keys**: ${result.flattened_keys}\n`;
                msg += `- **Extras mode**: ${result.extras_mode}\n`;
                if (result.extras_rows !== undefined) msg += `- **Rows with extras**: ${result.extras_rows}\n`;
                msg += `\nNext: run \`vesper_convert_format\` on the output to convert to parquet.\n`;

                return { content: [{ type: "text", text: msg }] };
            } catch (error: any) {
                return { content: [{ type: "text", text: `ERROR: Schema normalization failed: ${error.message}` }], isError: true };
            }
        }

        case "fuse":
        case "fuse_datasets": {
            const operation = request.params.name === "fuse_datasets"
                ? "tabular"
                : String(request.params.arguments?.operation || "tabular").toLowerCase();
            if (operation === "web") {
                hydrateExternalKeys();
                const webSources = Array.isArray(request.params.arguments?.sources)
                    ? request.params.arguments?.sources
                    : undefined;
                if (!webSources || !Array.isArray(webSources)) {
                    return {
                        content: [{ type: "text", text: "ERROR: fuse(operation='web') requires 'sources' array." }],
                        isError: true,
                    };
                }
                const mergeStrategyRaw = request.params.arguments?.merge_strategy
                    ? String(request.params.arguments?.merge_strategy).toLowerCase()
                    : undefined;
                const dedupRaw = request.params.arguments?.deduplication
                    ? String(request.params.arguments?.deduplication).toLowerCase()
                    : undefined;
                const merge_strategy = mergeStrategyRaw && (["union", "dedup"] as const).includes(mergeStrategyRaw as any)
                    ? (mergeStrategyRaw as any)
                    : undefined;
                const deduplication = dedupRaw && (["semantic", "exact", "none"] as const).includes(dedupRaw as any)
                    ? (dedupRaw as any)
                    : undefined;
                const webResult = await webFusionEngine.fuse({
                    sources: (webSources as any[]).map((s) => ({
                        type: String(s?.type || "").trim().toLowerCase() as any,
                        query: String(s?.query || "").trim(),
                        max_results: s?.max_results !== undefined ? Number(s.max_results) : undefined,
                        min_stars: s?.min_stars !== undefined ? Number(s.min_stars) : undefined,
                        bucket: s?.bucket !== undefined ? String(s.bucket) : undefined,
                        path: s?.path !== undefined ? String(s.path) : undefined,
                        region: s?.region !== undefined ? String(s.region) : undefined,
                        credentials: s?.credentials ? {
                            accessKeyId: s.credentials.accessKeyId !== undefined ? String(s.credentials.accessKeyId) : undefined,
                            secretAccessKey: s.credentials.secretAccessKey !== undefined ? String(s.credentials.secretAccessKey) : undefined,
                            sessionToken: s.credentials.sessionToken !== undefined ? String(s.credentials.sessionToken) : undefined,
                            roleArn: s.credentials.roleArn !== undefined ? String(s.credentials.roleArn) : undefined,
                        } : undefined,
                    })),
                    merge_strategy,
                    deduplication,
                });
                return {
                    content: [{ type: "text", text: JSON.stringify(webResult, null, 2) }],
                };
            }

            const rawSources = request.params.arguments?.sources as string[] | undefined;
            if (!rawSources || !Array.isArray(rawSources) || rawSources.length < 2) {
                throw new McpError(ErrorCode.InvalidParams, "sources must contain at least 2 dataset IDs/paths");
            }

            const strategy = (request.params.arguments?.strategy as "concat" | "join") || "concat";
            const joinOn = request.params.arguments?.join_on as string | string[] | undefined;
            const how = (request.params.arguments?.how as "inner" | "left" | "outer") || "inner";
            const dedup = request.params.arguments?.dedup !== false;
            const runQualityAfter = request.params.arguments?.run_quality_after !== false;
            const leakageCheck = request.params.arguments?.leakage_check !== false;
            const outputFormat = (request.params.arguments?.output_format as "feather" | "parquet" | "csv" | "jsonl" | "arrow") || "feather";
            const compression = request.params.arguments?.compression ? String(request.params.arguments.compression) : undefined;
            const preview = request.params.arguments?.preview !== false;

            const resolvedPaths: string[] = [];
            const unresolved: string[] = [];

            for (const src of rawSources) {
                if (fs.existsSync(src)) {
                    resolvedPaths.push(src);
                    continue;
                }

                const status = metadataStore.getDownloadStatus(src);
                if (status?.local_path && fs.existsSync(status.local_path)) {
                    resolvedPaths.push(status.local_path);
                    continue;
                }

                unresolved.push(src);
            }

            if (unresolved.length > 0) {
                return {
                    content: [{
                        type: "text",
                        text: `ERROR: Could not resolve these sources to local files: ${unresolved.join(", ")}. Provide local paths or run prepare_dataset first.`
                    }],
                    isError: true
                };
            }

            try {
                const extMap: Record<string, string> = { feather: ".feather", parquet: ".parquet", csv: ".csv", jsonl: ".jsonl", arrow: ".arrow" };
                const ext = extMap[outputFormat] || ".feather";
                const outDir = process.cwd();
                if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
                const outputPath = path.join(outDir, `fused_${Date.now()}${ext}`);
                console.error(`[Fusion] Resolved output directory: ${outDir}`);

                const result = await fusionEngine.fuse(resolvedPaths, outputPath, {
                    strategy,
                    join_on: joinOn,
                    how,
                    dedup,
                    run_quality_after: runQualityAfter,
                    leakage_check: leakageCheck,
                    output_format: outputFormat,
                    compression: compression as any,
                    preview,
                });

                const nullDelta = result.stats.null_delta;
                const nullText = nullDelta >= 0 ? `+${nullDelta}%` : `${nullDelta}%`;
                // Register fused dataset under a generated id so users can export it easily
                const fusedId = `fused_${Date.now()}`;
                try {
                    upsertRegistry(fusedId, result.output_path, "completed");
                } catch (e: any) {
                    console.error(`[Registry] Failed to register fused dataset ${fusedId}: ${e?.message || e}`);
                }

                const inputSchemaSnapshots = await Promise.all(resolvedPaths.map((p) => getSchemaSnapshot(p)));
                const schemaBefore = mergeSchemaSnapshots(inputSchemaSnapshots);
                const schemaAfter = await getSchemaSnapshot(result.output_path);

                const lineage = appendLineageVersion({
                    datasetIdBase: fusedId,
                    tool: "fuse_datasets",
                    requestArgs: request.params.arguments as any,
                    outputPath: result.output_path,
                    output: {
                        rows: result.stats.rows_after,
                        format: outputFormat,
                        schema_before: schemaBefore,
                        schema_after: schemaAfter,
                    },
                    sources: resolvedPaths.map((p) => ({ source: "local", url: p, at: new Date().toISOString() })),
                    steps: [
                        { step: "fused", at: new Date().toISOString(), params: { strategy, dedup, how }, metrics: { rows_before: result.stats.rows_before, rows_after: result.stats.rows_after, duplicates_removed: result.stats.duplicates_removed } },
                    ],
                });
                try {
                    upsertRegistry(lineage.datasetVersionId, result.output_path, "completed");
                } catch { }

                let msg = `Fused ${result.stats.sources_count} sources -> ${result.stats.rows_after.toLocaleString()} rows (from ${result.stats.rows_before.toLocaleString()}).\n`;
                msg += `- Duplicates removed: ${result.stats.duplicates_removed.toLocaleString()}\n`;
                msg += `- Null change: ${nullText}\n`;
                msg += `- Output: ${result.output_path}\n`;
                msg += `- Version: ${lineage.datasetVersionId}\n`;
                msg += `- Lineage: ${lineage.lineagePath}\n`;
                if (result.preview_path) msg += `- Preview: ${result.preview_path}\n`;

                if (result.leakage_report) {
                    msg += `- Leakage: ${result.leakage_report.leakage_detected ? "detected" : "none"}`;
                    if (result.leakage_report.leakage_count) {
                        msg += ` (${result.leakage_report.leakage_count})`;
                    }
                    msg += "\n";
                }

                msg += `\nNext: run split_dataset/export_dataset on fused output. Registered fused dataset id: ${fusedId}`;

                return { content: [{ type: "text", text: msg }] };
            } catch (error: any) {
                return {
                    content: [{ type: "text", text: `ERROR: Fusion failed: ${error.message}` }],
                    isError: true
                };
            }
        }


        default:
            throw new McpError(ErrorCode.MethodNotFound, "Tool not found");
    }
    })();
    return toolResponse as CallToolResult;
}

function parsePortArg(args: string[]): number | null {
    const idx = args.findIndex((a) => a === "--port" || a === "-p");
    if (idx >= 0 && args[idx + 1]) {
        const n = Number.parseInt(args[idx + 1], 10);
        if (Number.isFinite(n) && n > 0 && n < 65536) return n;
    }
    return null;
}

function startAgentHttpServer(port: number): void {
    const app = express();
    app.disable("x-powered-by");
    app.use(express.json({ limit: "64mb" }));

    app.get("/health", (_req: Request, res: Response) => {
        res.json({ ok: true, service: "vespermcp", mode: "http-agent-api" });
    });

    app.get("/v1", (_req: Request, res: Response) => {
        res.json({
            name: "Vesper agent HTTP API",
            version: "1",
            docs: "https://github.com/vesper/mcp-server",
            endpoints: {
                health: "GET /health",
                callTool: "POST /v1/tools/call  body: { name: string, arguments?: object, api_key?: string }",
            },
            auth: "Authorization: Bearer <VESPER_API_KEY> or body.api_key",
        });
    });

    app.post("/v1/tools/call", (req: Request, res: Response) => {
        void (async () => {
            try {
                const authHeader = String(req.headers.authorization || "");
                const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
                const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
                const name = String(body.name || "").trim();
                const apiKey = bearer || String(body.api_key || "").trim();
                const rawArgs = body.arguments;
                const argsObj =
                    rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)
                        ? { ...(rawArgs as Record<string, unknown>) }
                        : {};
                if (apiKey) {
                    argsObj.api_key = apiKey;
                }
                if (!name) {
                    res.status(400).json({ error: "Missing tool name. Send JSON: { name: string, arguments?: object }" });
                    return;
                }
                if (!apiKey) {
                    res.status(401).json({
                        error: "Missing API key. Use header Authorization: Bearer <key> or body.api_key.",
                    });
                    return;
                }
                const toolResponse = await withDeadline(() =>
                    executeCallToolRequest({
                        params: { name, arguments: argsObj },
                    }),
                    180_000,
                );
                void recordMcpToolAnalyticsAfterCall({
                    toolName: name,
                    args: argsObj,
                    result: toolResponse,
                }).catch((err) => console.error("[mcp-analytics]", err));
                const textParts = (toolResponse.content || [])
                    .filter((c): c is { type: "text"; text: string } => c.type === "text" && typeof (c as { text?: string }).text === "string")
                    .map((c) => c.text);
                res.status(200).json({
                    ...toolResponse,
                    text: textParts.length ? textParts.join("\n") : undefined,
                });
            } catch (err: unknown) {
                const msg = err instanceof Error ? err.message : String(err);
                console.error("[agent-http]", err);
                res.status(500).json({ error: msg });
            }
        })();
    });

    app.use((_req: Request, res: Response) => {
        res.status(404).json({ error: "Not found" });
    });

    app.listen(port, "127.0.0.1", () => {
        console.error(`[Vesper] Agent HTTP API listening on http://127.0.0.1:${port}`);
        console.error(`[Vesper] POST /v1/tools/call with Authorization: Bearer <VESPER_API_KEY>`);
    });
}

async function main() {
    const args = process.argv.slice(2);
    hydrateExternalKeys();
    const isFuse = args.includes("fuse");
    const isDiscover = args.includes("discover");
    const isDownload = args.includes("download");
    const isExport = args.includes("export");
    const isStatus = args.includes("status");
    const isConfig = args.includes("config") || args.includes("configure");
    const isSetup = args.includes("--setup") || args.includes("setup");
    const isSilent = args.includes("--silent");
    const isHttp = args.includes("--http") || Boolean(process.env.VESPER_HTTP_PORT?.trim());
    const portFromEnv = Number.parseInt(process.env.VESPER_HTTP_PORT || "", 10);
    const httpPort = parsePortArg(args) ?? (Number.isFinite(portFromEnv) && portFromEnv > 0 ? portFromEnv : 8787);

    if (process.stdin.isTTY && !isSilent) {
        printLaunchScreen();
    }

    if (isFuse) {
        await runFuseCli(args);
        return;
    }

    if (isConfig) {
        await runConfigCli(args);
        return;
    }

    if (isDiscover) {
        await runDiscoverCli(args);
        return;
    }

    if (isDownload) {
        await runDownloadCli(args);
        return;
    }

    if (isExport) {
        await runExportCli(args);
        return;
    }

    if (isStatus) {
        await runStatusCli(args);
        return;
    }

    // If run in explicit setup mode, show setup wizard (do not auto-run on server startup)
    if (isSetup) {
        await runSetupWizard(isSilent);
        return;
    }

    console.error(`[Vesper] Starting server...`);
    console.error(`[Vesper] dataRoot: ${dataRoot}`);
    console.error(`[Vesper] dbPath: ${dbPath}`);

    if (isHttp) {
        startAgentHttpServer(httpPort);
        await new Promise<void>((resolve) => {
            process.once("SIGINT", () => resolve());
            process.once("SIGTERM", () => resolve());
        });
        console.error("[Vesper] HTTP server shutting down");
        return;
    }

    const transport = new StdioServerTransport();
    await server.connect(transport);
    console.error("Vesper MCP server running on stdio");
    console.error("Tip: To configure Vesper for your IDE, run: npx -y -p @vespermcp/mcp-server@latest vespermcp --setup");
    console.error("Tip: For HTTP agent API on localhost: vespermcp --http [--port 8787]");

    await new Promise<void>((resolve) => {
        const done = () => resolve();
        process.stdin.resume();
        process.stdin.once("end", done);
        process.stdin.once("close", done);
        process.once("SIGINT", done);
        process.once("SIGTERM", done);
    });

    console.error("[Vesper] Main loop finished");
}

async function runConfigCli(args: string[]) {
    const isKeys = args.includes("keys");
    const isKaggle = args.includes("kaggle");
    if (!(isKeys || isKaggle) || args.includes("--help")) {
        console.log("Usage: vespermcp config keys");
        console.log("       vespermcp configure keys");
        console.log("       vespermcp config kaggle --username <name> --key <api_key>");
        console.log("       vespermcp configure kaggle --username <name> --key <api_key>");
        console.log("Core Vesper tools work with zero API keys.");
        return;
    }

    const getArgValue = (name: string): string | undefined => {
        const idx = args.findIndex(a => a === name);
        if (idx >= 0 && idx + 1 < args.length) return args[idx + 1];
        return undefined;
    };

    if (isKeys) {
        console.log("\nVesper Optional Keys Setup");
        console.log("(Press Enter to skip any field)\n");

        const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
        const ask = (q: string) => new Promise<string>(resolve => rl.question(q, resolve));

        const current = secureKeys.getAll();
        const hfToken = (await ask(`Hugging Face token [${current.hf_token ? "saved" : "empty"}]: `)).trim();
        const kaggleUsername = (await ask(`Kaggle username [${current.kaggle_username ? "saved" : "empty"}]: `)).trim();
        const kaggleKey = (await ask(`Kaggle key [${current.kaggle_key ? "saved" : "empty"}]: `)).trim();
        const dataworldToken = (await ask(`data.world token [${current.dataworld_token ? "saved" : "empty"}]: `)).trim();
        rl.close();

        const saved: string[] = [];
        if (hfToken) {
            const res = secureKeys.set("hf_token", hfToken);
            if (res.ok) {
                process.env.HF_TOKEN = hfToken;
                saved.push("HF token");
            }
        }
        if (kaggleUsername) {
            const res = secureKeys.set("kaggle_username", kaggleUsername);
            if (res.ok) {
                process.env.KAGGLE_USERNAME = kaggleUsername;
                saved.push("Kaggle username");
            }
        }
        if (kaggleKey) {
            const res = secureKeys.set("kaggle_key", kaggleKey);
            if (res.ok) {
                process.env.KAGGLE_KEY = kaggleKey;
                saved.push("Kaggle key");
            }
        }
        if (dataworldToken) {
            const res = secureKeys.set("dataworld_token", dataworldToken);
            if (res.ok) {
                process.env.DW_AUTH_TOKEN = dataworldToken;
                saved.push("data.world token");
            }
        }

        if (saved.length === 0) {
            console.log("No new keys saved (all skipped). Core tools continue to work without keys.");
            return;
        }

        console.log(`Key(s) saved securely: ${saved.join(", ")}`);
        console.log("You can now use Kaggle, data.world, and gated Hugging Face datasets.");
        return;
    }

    // Backward-compatible Kaggle-specific path
    let username = getArgValue("--username") || "";
    let key = getArgValue("--key") || "";
    if (!username || !key) {
        const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
        const ask = (q: string) => new Promise<string>(resolve => rl.question(q, resolve));
        if (!username) username = (await ask("Kaggle username: ")).trim();
        if (!key) key = (await ask("Kaggle key: ")).trim();
        rl.close();
    }

    if (!username || !key) {
        console.error("Missing Kaggle username/key. Aborting.");
        process.exit(1);
    }

    secureKeys.set("kaggle_username", username);
    secureKeys.set("kaggle_key", key);
    process.env.KAGGLE_USERNAME = username;
    process.env.KAGGLE_KEY = key;
    console.log("Key saved securely. You can now use Kaggle datasets.");
}

async function runDiscoverCli(args: string[]) {
    const getArgValue = (name: string): string | undefined => {
        const idx = args.findIndex(a => a === name);
        if (idx >= 0 && idx + 1 < args.length) return args[idx + 1];
        return undefined;
    };

    const source = (getArgValue("--source") || "huggingface").toLowerCase();
    const limit = Number(getArgValue("--limit") || "10");
    const queryParts: string[] = [];
    for (let i = 0; i < args.length; i++) {
        const token = args[i];
        if (token === "discover") continue;
        if (token === "--source" || token === "--limit") {
            i += 1;
            continue;
        }
        if (token.startsWith("--")) continue;
        queryParts.push(token);
    }
    const query = queryParts.join(" ").trim();

    if (!query) {
        console.error("Usage: vespermcp discover --source <huggingface|kaggle|openml|dataworld> \"credit risk\" --limit 10");
        process.exit(1);
    }

    if (source === "kaggle") {
        if (!dataIngestor.hasKaggleCredentials()) {
            console.error("Kaggle support requires API key. Run 'vespermcp config keys' (30 seconds).");
            if (process.stdin.isTTY) {
                const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
                const answer = await new Promise<string>(resolve => rl.question("Configure Kaggle now? [y/N]: ", resolve));
                rl.close();
                if (answer.trim().toLowerCase() === "y") {
                    await runConfigCli(["config", "kaggle"]);
                }
            }
            if (!dataIngestor.hasKaggleCredentials()) process.exit(1);
        }

        try {
            const results = await kaggleSource.discover(query, limit);
            console.log(formatSearchResults(results));
        } catch (error: any) {
            const msg = String(error?.message || error);
            if (msg.toLowerCase().includes("kaggle package not installed")) {
                console.error("Kaggle support is optional and needs the official client: pip install kaggle");
            } else {
                console.error(`Kaggle discover failed: ${msg}`);
            }
            process.exit(1);
        }
        return;
    } else if (source === "openml") {
        try {
            const openmlSource = new OpenMLSource();
            const results = await openmlSource.discover(query, limit);
            console.log(formatSearchResults(results));
        } catch (error: any) {
            console.error(`OpenML discover failed: ${error.message || error}`);
            process.exit(1);
        }
        return;
    } else if (source === "dataworld") {
        if (!hasDataWorldToken()) {
            console.error("data.world requires API token. Run 'vespermcp config keys' and set dataworld_token.");
            process.exit(1);
        }
        try {
            const dataworldSource = new DataWorldSource();
            const results = await dataworldSource.discover(query, limit);
            console.log(formatSearchResults(results));
        } catch (error: any) {
            console.error(`data.world discover failed: ${error.message || error}`);
            process.exit(1);
        }
        return;
    }

    const hf = new HuggingFaceScraper();
    const results = await hf.scrape(limit, true, query);
    console.log(formatSearchResults(results));
}

async function runDownloadCli(args: string[]) {
    // Usage: vespermcp download kaggle user/dataset-name [--target-dir C:/path]
    const targetIdx = args.findIndex(a => a === "--target-dir");
    const targetDir = targetIdx >= 0 && targetIdx + 1 < args.length ? args[targetIdx + 1] : undefined;

    const nonFlags = args.filter((a, i) => {
        if (a.startsWith("--")) return false;
        if (targetIdx >= 0 && i === targetIdx + 1) return false;
        return true;
    });

    const source = (nonFlags[1] || "").toLowerCase() as "huggingface" | "kaggle" | "openml" | "dataworld";
    const datasetId = nonFlags[2] || "";

    if (!source || !datasetId) {
        console.error("Usage: vespermcp download <huggingface|kaggle|openml|dataworld> <dataset-id> [--target-dir C:/path]");
        process.exit(1);
    }

    if (source === "kaggle" && !dataIngestor.hasKaggleCredentials()) {
        console.error("Kaggle support requires API key. Run 'vespermcp config keys' (30 seconds).");
        if (process.stdin.isTTY) {
            const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
            const answer = await new Promise<string>(resolve => rl.question("Configure Kaggle now? [y/N]: ", resolve));
            rl.close();
            if (answer.trim().toLowerCase() === "y") {
                await runConfigCli(["config", "kaggle"]);
            }
        }
        if (!dataIngestor.hasKaggleCredentials()) process.exit(1);
    }

    if (source === "dataworld" && !hasDataWorldToken()) {
        console.error("data.world requires API token. Run 'vespermcp config keys' and set dataworld_token.");
        process.exit(1);
    }

    let localPath = "";
    try {
        if (source === "kaggle" && targetDir) {
            const normalized = datasetId.includes("kaggle.com/datasets/")
                ? datasetId.split("kaggle.com/datasets/")[1].replace(/^\//, "")
                : datasetId;
            const dl = await kaggleSource.download(normalized, targetDir);
            localPath = dl.local_path;
            const size = fs.existsSync(localPath) ? fs.statSync(localPath).size : 0;
            metadataStore.registerDownload(normalized, localPath, "completed", size);
            try {
                upsertRegistry(datasetId, localPath, "completed");
            } catch (e: any) {
                console.error(`[Registry] Failed to write registry for ${datasetId}: ${e?.message || e}`);
            }
        } else {
            localPath = await dataIngestor.ensureData(datasetId, source, (msg) => console.log(msg));
            try {
                upsertRegistry(datasetId, localPath, "completed");
            } catch (e: any) {
                console.error(`[Registry] Failed to write registry for ${datasetId}: ${e?.message || e}`);
            }
        }
    } catch (error: any) {
        const msg = String(error?.message || error);
        if (source === "kaggle" && msg.toLowerCase().includes("kaggle package not installed")) {
            console.error("Kaggle support is optional and needs the official client: pip install kaggle");
        } else {
            console.error(`Download failed: ${msg}`);
        }
        process.exit(1);
    }
    console.log(`Download complete: ${localPath}`);
}

async function runExportCli(args: string[]) {
    const getArgValue = (name: string): string | undefined => {
        const idx = args.findIndex(a => a === name);
        if (idx >= 0 && idx + 1 < args.length) return args[idx + 1];
        return undefined;
    };

    const nonFlags = args.filter((arg, index) => {
        if (arg.startsWith("--")) return false;
        const previous = index > 0 ? args[index - 1] : "";
        if (["--target-dir", "--format", "--compression", "--sample-rows", "--columns"].includes(previous)) return false;
        return true;
    });

    const datasetId = nonFlags[1] || "";
    if (!datasetId) {
        console.error("Usage: vespermcp export <dataset-id|local-path> [--format parquet|feather|csv|jsonl|arrow] [--target-dir C:/path] [--compression snappy] [--fast] [--preview] [--sample-rows N] [--columns col1,col2]");
        process.exit(1);
    }

    const requestedFormat = (getArgValue("--format") as import("./export/types.js").ExportFormat) || "parquet";
    const targetDir = getArgValue("--target-dir");
    const compression = getArgValue("--compression");
    const sampleRows = getArgValue("--sample-rows");
    const columns = getArgValue("--columns");
    const fastMode = args.includes("--fast");
    const preview = args.includes("--preview");
    const isDirectLocalInput = isDirectLocalDatasetReference(datasetId);
    const intermediateArtifacts = new Set<string>();

    const resolvedTargetDir = path.resolve(targetDir || process.cwd());
    let sourcePath = resolveDatasetLocalPath(datasetId, [resolvedTargetDir, process.cwd()]);
    if (!sourcePath) {
        console.error(`Export failed: no local data found for ${datasetId}. Run download or prepare first, or pass a direct local path.`);
        process.exit(1);
    }

    sourcePath = ensureExportableLocalPath(sourcePath);
    try {
        if (!isDirectLocalInput && shouldTrackExportPath(sourcePath)) {
            upsertRegistry(datasetId, sourcePath, "completed");
        }
    } catch (e: any) {
        console.error(`[Registry] Failed to normalize registry path for ${datasetId}: ${e?.message || e}`);
    }

    if (!fastMode) {
        const currentExt = path.extname(sourcePath).substring(1).toLowerCase();
        const pipelineFmt = (requestedFormat === "csv" || requestedFormat === "parquet") ? requestedFormat : "parquet";
        const pipelineCompatibleInput = currentExt === "csv" || currentExt === "parquet";
        if (pipelineCompatibleInput && currentExt !== pipelineFmt) {
            try {
                const beforeStagingPath = sourcePath;
                sourcePath = ensureLocalPipelineSource(sourcePath, datasetId, resolvedTargetDir);
                if (path.resolve(beforeStagingPath) !== path.resolve(sourcePath)) {
                    intermediateArtifacts.add(sourcePath);
                }
                const pipelineResult = await pipelineExecutor.runPipeline(datasetId, sourcePath, pipelineFmt as "csv" | "parquet");
                if (pipelineResult.final_output_path) {
                    if (path.resolve(pipelineResult.final_output_path) !== path.resolve(sourcePath)) {
                        intermediateArtifacts.add(pipelineResult.final_output_path);
                    }
                    sourcePath = pipelineResult.final_output_path;
                    if (!isDirectLocalInput && shouldTrackExportPath(sourcePath)) {
                        upsertRegistry(datasetId, sourcePath, "completed");
                    }
                }
            } catch (err: any) {
                console.error(`[Export] Pipeline warning: ${err.message}. Continuing with raw file.`);
            }
        }
    }

    const exportOpts: Record<string, any> = {};
    if (compression) exportOpts.compression = compression;
    if (preview) exportOpts.preview = true;
    if (sampleRows) exportOpts.sample_rows = Number(sampleRows);
    if (columns) exportOpts.columns = columns.split(",").map(col => col.trim()).filter(Boolean);

    const extMap: Record<string, string> = { feather: ".feather", parquet: ".parquet", csv: ".csv", jsonl: ".jsonl", arrow: ".arrow", tfrecord: ".tfrecord" };
    const ext = extMap[requestedFormat] || ".parquet";
    const safeName = getExportFileStem(datasetId);
    const outDir = resolvedTargetDir;
    if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
    const outputFile = path.join(outDir, `${safeName}${ext}`);
    console.error(`[Export] Resolved output directory: ${outDir}`);
    console.error(`[Export] Output file: ${outputFile}`);

    const result = await dataExporter.export(sourcePath, outputFile, requestedFormat, exportOpts);
    cleanupIntermediateArtifacts(intermediateArtifacts, result.output_path);
    console.log(`Export complete: ${result.output_path}`);
    console.log(`Format: ${result.format}${result.compression ? ` (${result.compression})` : ""}`);
    if (result.rows !== undefined) console.log(`Rows: ${result.rows.toLocaleString()}`);
    if (result.columns !== undefined) console.log(`Columns: ${result.columns}`);
    if (result.file_size_mb !== undefined) console.log(`Size: ${result.file_size_mb} MB`);
    if (result.preview_path) console.log(`Preview: ${result.preview_path}`);
}

async function runFuseCli(args: string[]) {
    const getArgValue = (name: string): string | undefined => {
        const idx = args.findIndex(a => a === name);
        if (idx >= 0 && idx + 1 < args.length) return args[idx + 1];
        return undefined;
    };

    const collectListAfter = (name: string): string[] => {
        const idx = args.findIndex(a => a === name);
        if (idx < 0) return [];
        const out: string[] = [];
        for (let i = idx + 1; i < args.length; i++) {
            if (args[i].startsWith("--")) break;
            out.push(args[i]);
        }
        return out;
    };

    const sources = collectListAfter("--sources");
    if (sources.length < 2) {
        console.error("Usage: vespermcp fuse --sources <file1> <file2> [more] --strategy concat|join [--on id] [--how inner|left|outer] [--dedup] [--quality] [--leakage] [--format feather|parquet|csv|jsonl|arrow]");
        process.exit(1);
    }

    const strategy = (getArgValue("--strategy") as "concat" | "join") || "concat";
    const onValue = getArgValue("--on");
    const joinOn = onValue ? onValue.split(",").map(s => s.trim()).filter(Boolean) : undefined;
    const how = (getArgValue("--how") as "inner" | "left" | "outer") || "inner";
    const outputFormat = (getArgValue("--format") as "feather" | "parquet" | "csv" | "jsonl" | "arrow") || "feather";
    const compression = getArgValue("--compression") as any;
    const outputPath = getArgValue("--output") || path.join(process.cwd(), `fused_${Date.now()}.${outputFormat === "arrow" ? "arrow" : outputFormat}`);
    const dedup = args.includes("--dedup");
    const runQualityAfter = args.includes("--quality");
    const leakageCheck = args.includes("--leakage");
    const preview = !args.includes("--no-preview");

    const result = await fusionEngine.fuse(sources, outputPath, {
        strategy,
        join_on: joinOn,
        how,
        dedup,
        run_quality_after: runQualityAfter,
        leakage_check: leakageCheck,
        output_format: outputFormat,
        compression,
        preview,
    });

    const nullDelta = result.stats.null_delta;
    const nullText = nullDelta >= 0 ? `+${nullDelta}%` : `${nullDelta}%`;
    console.log(`Fused ${result.stats.sources_count} sources → ${result.stats.rows_after.toLocaleString()} rows (from ${result.stats.rows_before.toLocaleString()}).`);
    console.log(`Null increase: ${nullText}`);
    console.log(`Output: ${result.output_path}`);
    if (result.preview_path) console.log(`Preview saved: ${result.preview_path}`);
    console.log("Next: run vespermcp split/export on the fused dataset");
}

async function runStatusCli(args: string[]) {
    const [{ default: chalk }, { default: Table }] = await Promise.all([
        import("chalk"),
        import("cli-table3"),
    ]);

    const getArgValue = (name: string): string | undefined => {
        const idx = args.findIndex(a => a === name);
        if (idx >= 0 && idx + 1 < args.length) return args[idx + 1];
        return undefined;
    };
    const defaultDir = path.join(dataRoot, "lineage");
    const scanDirRaw = getArgValue("--dir");
    const scanDir = path.resolve(scanDirRaw || defaultDir);
    const maxDepthRaw = getArgValue("--max-depth");
    const maxDepthParsed = maxDepthRaw !== undefined ? Number(maxDepthRaw) : 4;
    const maxDepth = Number.isFinite(maxDepthParsed) && maxDepthParsed >= 0
        ? Math.floor(maxDepthParsed)
        : 4;

    if (!fs.existsSync(scanDir)) {
        console.log(`Lineage directory not found: ${scanDir}`);
        console.log("Tip: use --dir <path> to scan a custom location.");
        return;
    }

    const lineageFiles = walkFilesRecursive(scanDir, maxDepth).filter((p) => p.toLowerCase().endsWith(".lineage.json"));
    const records: DatasetLineageRecord[] = [];

    for (const filePath of lineageFiles) {
        try {
            const data = JSON.parse(fs.readFileSync(filePath, "utf-8"));
            if (isLineageRecordShape(data)) {
                records.push(data);
            }
        } catch {
            // ignore malformed files
        }
    }

    if (records.length === 0) {
        console.log("No lineage records found.");
        console.log("Tip: default scan is ~/.vesper/lineage. Use --dir <path> for project-local lineage files.");
        return;
    }

    const allVersions = records.flatMap((r) => r.versions || []);
    const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const operationsLast7d = allVersions.filter((v) => Date.parse(v.created_at || "") >= sevenDaysAgo).length;

    console.log(chalk.bold.cyan("\nVesper Lineage Status"));
    console.log(chalk.gray(`Scan dir: ${scanDir}`));
    console.log(chalk.gray(`Max depth: ${maxDepth}`));
    console.log(chalk.gray(`Lineage records: ${records.length}`));
    console.log(chalk.gray(`Total operations: ${allVersions.length} (${operationsLast7d} in last 7 days)\n`));

    const perDatasetTable = new Table({
        head: ["Dataset", "Versions", "Last Modified", "Last Actor"],
        colWidths: [34, 10, 28, 28],
        wordWrap: true,
    });

    for (const record of records.sort((a, b) => (a.dataset_id_base || "").localeCompare(b.dataset_id_base || ""))) {
        const sorted = [...(record.versions || [])].sort((a, b) => (a.version || 0) - (b.version || 0));
        const last = sorted[sorted.length - 1];
        const actor = last?.triggered_by?.agent_id || last?.triggered_by?.pipeline_id || "-";
        perDatasetTable.push([
            record.dataset_id_base,
            String(sorted.length),
            last?.created_at || "-",
            actor,
        ]);
    }
    console.log(chalk.bold("Per-dataset summary"));
    console.log(perDatasetTable.toString());

    const trendTable = new Table({
        head: ["Dataset", "Rows Trend", "Details"],
        colWidths: [34, 14, 52],
        wordWrap: true,
    });
    for (const record of records.sort((a, b) => (a.dataset_id_base || "").localeCompare(b.dataset_id_base || ""))) {
        const sorted = [...(record.versions || [])].sort((a, b) => (a.version || 0) - (b.version || 0));
        const series = sorted
            .map((v) => ({ version: v.version, rows: v.output?.schema_after?.rows ?? v.output?.rows }))
            .filter((x) => typeof x.rows === "number") as Array<{ version: number; rows: number }>;
        if (series.length < 2) {
            trendTable.push([record.dataset_id_base, "-", "insufficient row snapshots"]);
            continue;
        }
        const first = series[0].rows;
        const last = series[series.length - 1].rows;
        const trend = last > first ? chalk.green("growing") : last < first ? chalk.yellow("shrinking") : "flat";
        const details = series.map((x) => `v${x.version}:${x.rows}`).join(" -> ");
        trendTable.push([record.dataset_id_base, trend, details]);
    }
    console.log(chalk.bold("\nQuality trend (schema_after.rows)"));
    console.log(trendTable.toString());

    const dtypeWarnings: Array<{ dataset: string; from: number; to: number; changes: string[] }> = [];
    for (const record of records) {
        const sorted = [...(record.versions || [])].sort((a, b) => (a.version || 0) - (b.version || 0));
        for (let i = 1; i < sorted.length; i++) {
            const prev = sorted[i - 1];
            const curr = sorted[i];
            const prevSchema = prev.output?.schema_after || prev.output?.schema_before;
            const currSchema = curr.output?.schema_after || curr.output?.schema_before;
            const prevCols = prevSchema?.columns || [];
            const currCols = currSchema?.columns || [];
            const prevDtypes = prevSchema?.dtypes || {};
            const currDtypes = currSchema?.dtypes || {};
            const diff = diffSchemaMaps(prevCols, currCols, prevDtypes, currDtypes);
            if (diff.changed_dtypes.length > 0) {
                dtypeWarnings.push({
                    dataset: record.dataset_id_base,
                    from: prev.version,
                    to: curr.version,
                    changes: diff.changed_dtypes.slice(0, 4).map((d) => `${d.column}:${d.from}->${d.to}`),
                });
            }
        }
    }

    console.log(chalk.bold("\nDtype warnings"));
    if (dtypeWarnings.length === 0) {
        console.log(chalk.green("No dtype changes detected across adjacent versions."));
    } else {
        const warningTable = new Table({
            head: ["Dataset", "Versions", "Changed dtypes"],
            colWidths: [34, 14, 52],
            wordWrap: true,
        });
        for (const w of dtypeWarnings.slice(-20)) {
            warningTable.push([
                w.dataset,
                `v${w.from}->v${w.to}`,
                w.changes.join(", "),
            ]);
        }
        console.log(warningTable.toString());
    }

    const lineageErrors: Array<{ at?: string; where: string; message: string }> = [];
    for (const record of records) {
        for (const v of record.versions || []) {
            for (const step of v.steps || []) {
                const errMsg =
                    (typeof step.metrics?.error === "string" && step.metrics.error) ||
                    (typeof step.params?.error === "string" && step.params.error) ||
                    undefined;
                if (errMsg) {
                    lineageErrors.push({ at: step.at, where: `${record.dataset_id_base}/v${v.version}:${step.step}`, message: errMsg });
                }
            }
        }
    }
    const logErrors = parseErrorLogLines(errorLogPath, 7).map((e) => ({
        at: e.at,
        where: "vesper_errors.log",
        message: e.message,
    }));
    const recentErrors = [...lineageErrors, ...logErrors].slice(-20);

    console.log(chalk.bold("\nRecent errors"));
    if (recentErrors.length === 0) {
        console.log(chalk.green("No recent lineage-linked errors found."));
    } else {
        const errTable = new Table({
            head: ["At", "Where", "Error"],
            colWidths: [28, 36, 46],
            wordWrap: true,
        });
        for (const e of recentErrors) {
            errTable.push([e.at || "-", e.where, e.message]);
        }
        console.log(errTable.toString());
    }
}


async function runSetupWizard(silent: boolean = false) {
    if (!silent && process.stdin.isTTY) {
        const wizardCandidates = [
            path.join(appRoot, "scripts", "wizard.cjs"),
            path.join(appRoot, "src", "scripts", "wizard.js"),
            path.join(process.cwd(), "vesper-wizard", "wizard.js"),
        ];

        const wizardScript = wizardCandidates.find(candidate => fs.existsSync(candidate));
        if (wizardScript) {
            console.error("[Vesper Setup] Running guided wizard...");
            const result = spawnSync(process.execPath, [wizardScript], {
                stdio: "inherit",
                env: process.env,
            });

            if ((result.status ?? 1) !== 0) {
                console.error("[Vesper Setup] Wizard exited with non-zero status, continuing with automatic MCP config only.");
            }
        }
    }

    const configManager = new ConfigManager();

    if (!silent) {
        console.error(`\nVesper MCP - Universal Setup`);
        console.error(`================================`);
        console.error(`Installing to all detected coding agents...\n`);
    }

    const result = await runWithSpinner("Installing to detected coding agents", () => configManager.installToAll());

    if (result.success.length === 0 && result.failed.length === 0) {
        if (!silent) {
            console.error("\nNo supported agents detected.");
            console.error("Supported agents: Claude Code, Claude Desktop, Cursor, VS Code, Codex, Antigravity");
            console.error("\nMake sure at least one is installed, then try again.");
        }
        return;
    }

    if (!silent) {
        console.error("Setup complete! Please RESTART your IDE(s) to apply changes.");
    }
}


export { executeCallToolRequest };
export async function executeMcpToolRequest(request: Parameters<typeof executeCallToolRequest>[0]) {
    const result = await executeCallToolRequest(request);
    void recordMcpToolAnalyticsAfterCall({ toolName: request.params.name, args: request.params.arguments, result }).catch(error => console.error("[mcp-analytics]", error));
    return result;
}

export function runMain() { return main(); }

