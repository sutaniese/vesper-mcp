export function parseDatasetId(id: string): string {
    const trimmed = id.trim();
    if (/^(kaggle:|hf:|huggingface:|openml:|dataworld:|arxiv:|github:|http|https):/i.test(trimmed)) return trimmed;
    if (trimmed.includes("/") && !trimmed.includes(":")) return `kaggle:${trimmed}`;
    return trimmed;
}
