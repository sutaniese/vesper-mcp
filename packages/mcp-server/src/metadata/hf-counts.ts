import type { DatasetMetadata, DatasetSplit } from "./types.js";
// A size_categories range is a classification, never an exact row count.
export function cardCounts(cardData: any): { splits: DatasetSplit[]; total: number } {
    const infos = Array.isArray(cardData?.dataset_info) ? cardData.dataset_info : [cardData?.dataset_info];
    const info = infos.find((x: any) => x?.config_name === "default") || infos.find(Boolean);
    const splits = (info?.splits || []).map((s: any) => ({ name: s.name, num_examples: Number(s.num_examples ?? s.numExamples ?? 0), size_bytes: Number(s.num_bytes ?? s.sizeBytes ?? 0) }));
    return { splits, total: splits.reduce((n: number, s: DatasetSplit) => n + s.num_examples, 0) };
}
export function sizeCounts(data: any): { splits: DatasetSplit[]; total: number; config?: string } {
    const configs = data?.size?.configs || [];
    const config = configs.find((c: any) => c.config === "default") || configs[0];
    const configName = config?.config ?? data?.size?.splits?.[0]?.config;
    const splits = (data?.size?.splits || []).filter((s: any) => s.config === configName).map((s: any) => ({ name: s.split, num_examples: Number(s.num_rows ?? 0), size_bytes: Number(s.num_bytes_parquet_files ?? 0) }));
    return { config: configName, splits, total: splits.length ? splits.reduce((n: number, s: DatasetSplit) => n + s.num_examples, 0) : Number(config?.num_rows ?? 0) };
}
export function normalizeStoredMetadata(dataset: DatasetMetadata): DatasetMetadata {
    if (dataset.license?.category === "unknown" || !dataset.license?.id?.trim() || ["none", "n/a"].includes(dataset.license.id.toLowerCase())) {
        dataset.license = { id: "unknown", category: "unknown", usage_restrictions: [], warnings: ["License information unknown"] };
    }
    if (dataset.source === "huggingface" && dataset.row_count_version !== 2) {
        // Invalidate historical midpoint estimates; real split sizes can be retained.
        dataset.total_examples = (dataset.splits || []).reduce((n, s) => n + Number(s.num_examples || 0), 0);
        dataset.row_count_source = dataset.total_examples ? "split_metadata" : "unknown";
    }
    return dataset;
}
export async function refreshHFCounts(dataset: DatasetMetadata): Promise<DatasetMetadata> {
    if (dataset.source !== "huggingface") return dataset;
    const response = await fetch(`https://datasets-server.huggingface.co/size?dataset=${encodeURIComponent(dataset.id.replace(/^(hf|huggingface):/, ""))}`, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error(`HF size API returned ${response.status}`);
    const counts = sizeCounts(await response.json());
    dataset.total_examples = counts.total;
    dataset.splits = counts.splits;
    dataset.row_count_version = 2;
    dataset.row_count_source = "huggingface_size_api";
    dataset.has_train_split = counts.splits.some(s => s.name === "train");
    dataset.has_test_split = counts.splits.some(s => s.name === "test");
    dataset.has_validation_split = counts.splits.some(s => ["val", "validation"].includes(s.name));
    return dataset;
}
