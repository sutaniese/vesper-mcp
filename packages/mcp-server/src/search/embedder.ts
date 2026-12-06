import { EMBEDDING_MODEL, EMBEDDING_TOKEN_LIMIT } from "./vector-cache.js";
import { optionalImport } from "../utils/node-extras.js";
export class Embedder {
  private static instance: Embedder;
  private extractor: any = null;
  private loading: Promise<void> | null = null;
  private modelName = EMBEDDING_MODEL;

  private constructor() {}

  public static getInstance(): Embedder {
    if (!Embedder.instance) {
      Embedder.instance = new Embedder();
    }
    return Embedder.instance;
  }

  async init(progress?: (phase: string) => void) {
    if (this.extractor) return;

    if (this.loading) return this.loading;
    this.loading = this.load(progress).catch((error) => {
      this.loading = null;
      throw error;
    });
    return this.loading;
  }

  private async load(progress?: (phase: string) => void) {
    console.error(`Loading embedding model: ${this.modelName}...`);
    progress?.("extra-install");
    let transformers: typeof import("@xenova/transformers");
    try {
      transformers = await optionalImport<
        typeof import("@xenova/transformers")
      >("@xenova/transformers", { textOnly: true });
    } catch (error: any) {
      const { getVesperDataRoot } = await import("../utils/python-runtime.js");
      throw new Error(
        `Embedding extra install/load failed: ${error.message}. Run npm install --prefix "${getVesperDataRoot()}/node-extras/text" @xenova/transformers@2.17.2 --ignore-scripts --include=optional, then retry vesper_search.`
      );
    }
    const { pipeline, env } = transformers;
    const { getVesperDataRoot } = await import("../utils/python-runtime.js");
    const path = await import("node:path");
    env.cacheDir = path.join(getVesperDataRoot(), "models");
    env.allowLocalModels = false;
    env.useBrowserCache = false;
    progress?.("model-load");
    try {
      this.extractor = await pipeline("feature-extraction", this.modelName);
      // Transformers 2.x feature-extraction ignores max_length in call options.
      // Its tokenizer reads this ceiling, including special tokens.
      this.extractor.tokenizer.model_max_length = Math.min(
        this.extractor.tokenizer.model_max_length || EMBEDDING_TOKEN_LIMIT,
        EMBEDDING_TOKEN_LIMIT
      );
    } catch (error: any) {
      const reason =
        /offline|fetch|network|ENOTFOUND|ECONN|Failed to fetch/i.test(
          error.message
        )
          ? "offline/network prevented model download"
          : "model download/load failed";
      throw new Error(
        `Embeddings ${reason}: ${error.message}. Allow https://huggingface.co and its model file hosts, then retry vesper_search; set VESPER_EMBEDDING_BUDGET_MS=120000 for a slow download, or VESPER_EMBEDDINGS=local for offline search.`
      );
    }
    console.error("Embedding model loaded successfully.");
  }

  async embed(
    text: string,
    progress?: (phase: string) => void
  ): Promise<Float32Array> {
    if (!this.extractor) {
      await this.init(progress);
    }

    progress?.("inference");
    const result = await this.extractor(text, {
      truncation: true,
      max_length: EMBEDDING_TOKEN_LIMIT,
      pooling: "mean",
      normalize: true,
    });

    // result.data is already a Float32Array in Xenova/transformers
    return result.data;
  }
}
