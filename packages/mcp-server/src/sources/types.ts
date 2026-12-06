import type { FileResult } from "../core/contracts.js";
import type { DatasetLicense } from "../metadata/types.js";
export interface Dataset {
  id: string;
  source: string;
  title: string;
  description: string;
  task: string;
  languages: string[];
  modality: string;
  license: DatasetLicense;
  rows: number | null;
  approximate: boolean;
  splits: Array<{
    name?: string;
    split?: string;
    config?: string;
    rows?: number | null;
    num_examples?: number | null;
  }>;
  size: number | null;
  url: string;
  requires_key: boolean;
  gated: boolean;
  num_examples: number | null;
  updated_at?: string;
  downloads?: number;
  tags?: string[];
  card?: any;
  configs?: string[];
  columns?: any;
  sample_rows?: any[];
  score?: number;
  score_details?: any;
  resources?: Resource[];
  related_datasets?: Array<{ source: string; id: string; url: string }>;
}
export interface Resource {
  url: string;
  name: string;
  format?: string;
  bytes?: number;
  split?: string;
  config?: string;
  headers?: Record<string, string>;
}
export interface Filters {
  limit?: number;
  task?: string;
  languages?: string[];
  modality?: string;
  signal?: AbortSignal;
  onWarning?: (warning: string) => void;
}
export interface DownloadOptions {
  confirm?: boolean;
  max_bytes?: number;
  splits?: string[];
  configs?: string[];
  signal?: AbortSignal;
}
export interface DownloadResult {
  files: FileResult[];
  warnings: string[];
  manifest_path: string;
  card?: Dataset;
  related_datasets?: Dataset[];
}
export interface Source {
  id: string;
  title: string;
  requiredKeys: string[];
  optionalKeys: string[];
  rateLimit: { requests: number; perSeconds: number };
  signupUrl?: string;
  search(query: string, filters: Filters): Promise<Dataset[]>;
  inspect(
    id: string,
    options?: { sample?: number; signal?: AbortSignal }
  ): Promise<Dataset>;
  download(
    id: string,
    splits: string[] | undefined,
    dest: string,
    options?: DownloadOptions
  ): Promise<DownloadResult>;
  ping(signal?: AbortSignal): Promise<void>;
}
