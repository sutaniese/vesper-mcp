import { it, expect, vi, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { dataset } from "../src/sources/normalize.js";
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.doUnmock("node:child_process");
  vi.doUnmock("../src/utils/node-extras.js");
  vi.resetModules();
});
const root = () =>
  vi.stubEnv(
    "VESPER_DATA_ROOT",
    fs.mkdtempSync(path.join(os.tmpdir(), "vesper-173-vectors-"))
  );
it("embeds only short metadata, never card JSON, with a tokenizer ceiling of 256 tokens", async () => {
  root();
  vi.resetModules();
  const { embeddingText } = await import("../src/search/hybrid.js");
  const card = dataset("test", "reviews", {
    title: "Reviews",
    description: "a ".repeat(10000),
    tags: ["sentiment"],
    card: { hidden: "PRIVATE_CARD ".repeat(24000) },
  });
  const text = embeddingText(card);
  expect(text.length).toBeLessThanOrEqual(1024);
  expect(text.split(/\s+/).length).toBeLessThanOrEqual(256);
  expect(text).not.toContain("PRIVATE_CARD");
  let ceiling = 0;
  const extractor = Object.assign(
    vi.fn(async () => {
      ceiling = extractor.tokenizer.model_max_length;
      return { data: new Float32Array([1, 0]) };
    }),
    { tokenizer: { model_max_length: 512 } }
  );
  vi.doMock("../src/utils/node-extras.js", () => ({
    optionalImport: async () => ({ pipeline: async () => extractor, env: {} }),
  }));
  const { Embedder } = await import("../src/search/embedder.js");
  await Embedder.getInstance().embed(text);
  expect(ceiling).toBe(256);
});
it("BM25 shortlists at most 60 candidates before neural inference and reports timing/backend", async () => {
  root();
  vi.stubEnv("VESPER_EMBEDDINGS", "transformer");
  vi.resetModules();
  const neural = await import("../src/search/neural.js");
  const embed = vi
    .spyOn(neural, "neuralVectors")
    .mockImplementation(async (texts, options) => {
      options?.onStats?.({
        cache_hits: 0,
        cache_misses: texts.length,
        computed_vectors: texts.length,
        query_cached: false,
      });
      return texts.map(() => [1, 0]);
    });
  const { hybridRank } = await import("../src/search/hybrid.js");
  const cards = Array.from({ length: 500 }, (_, i) =>
    dataset("test", "review" + i, {
      title: "reviews sentiment classification " + i,
      description: "review ".repeat(i === 499 ? 100 : 1),
      task: "text-classification",
      modality: "text",
    })
  );
  const result = await hybridRank(cards, "reviews sentiment classification", 5);
  expect(embed.mock.calls[0][0]).toHaveLength(61);
  expect(result.results[0].score_details).toMatchObject({
    embedding_backend: "multilingual-minilm",
    embedding_candidates: 60,
    embedding_timed_out: false,
    embedding_token_limit: 256,
  });
  expect(result.results[0].score_details.ranking_ms).toBeGreaterThanOrEqual(0);
});
it("deadline returns fallback even if inference ignores abort, with one actionable warning per response", async () => {
  root();
  vi.stubEnv("VESPER_EMBEDDINGS", "transformer");
  vi.stubEnv("VESPER_EMBEDDING_BUDGET_MS", "15");
  vi.resetModules();
  const neural = await import("../src/search/neural.js");
  vi.spyOn(neural, "neuralVectors").mockImplementation(
    () => new Promise(() => {})
  );
  const { hybridRank } = await import("../src/search/hybrid.js");
  const cards = [dataset("test", "sentiment", { title: "sentiment" })];
  for (let i = 0; i < 2; i++) {
    const start = performance.now();
    const result = await hybridRank(cards, "sentiment", 1);
    expect(performance.now() - start).toBeLessThan(1000);
    expect(result.results[0].score_details).toMatchObject({
      embedding_backend: "local-concepts-v1",
      embedding_timed_out: true,
    });
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatch(
      /Neural ranking timed out.*VESPER_EMBEDDING_BUDGET_MS/
    );
  }
});
it("progress storms cannot reset the total neural budget", async () => {
  root();
  vi.resetModules();
  let stopped = false;
  vi.doMock("node:child_process", async () => ({
    ...(await vi.importActual<any>("node:child_process")),
    fork: () => {
      const child = new EventEmitter() as any;
      child.unref = () => {};
      child.channel = { unref() {} };
      child.send = ({ id }: any) => {
        const timer = setInterval(
          () => child.emit("message", { id, phase: "inference" }),
          2
        );
        setTimeout(() => {
          clearInterval(timer);
          stopped = true;
        }, 100);
      };
      return child;
    },
  }));
  const { neuralVectors } = await import("../src/search/neural.js");
  const start = performance.now();
  await expect(
    neuralVectors(["uncached"], { budgetMs: 20 })
  ).rejects.toMatchObject({ code: "NEURAL_BUDGET_EXCEEDED" });
  expect(performance.now() - start).toBeLessThan(1000);
  expect(stopped).toBe(false);
});
it("persists SHA1 model/text vectors across processes, skips inference on a warm query, and rejects corrupt entries", async () => {
  root();
  vi.resetModules();
  const cache = await import("../src/search/vector-cache.js");
  expect(cache.vectorKey("hello")).toBe(
    createHash("sha1")
      .update(cache.VECTOR_MODEL_ID)
      .update("hello")
      .digest("hex")
  );
  expect(cache.writeVector("hello", [1, 0])).toBe(true);
  expect(cache.writeVector("document", [0, 1])).toBe(true);
  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import {neuralVectors} from './build/search/neural.js'; console.log(JSON.stringify(await neuralVectors(['hello','document'],{onStats:s=>console.log(JSON.stringify(s))})));`,
    ],
    { encoding: "utf8", env: process.env }
  );
  expect(child.status, child.stderr).toBe(0);
  expect(child.stdout).toContain('"computed_vectors":0');
  expect(child.stdout).toContain("[[1,0],[0,1]]");
  fs.writeFileSync(cache.vectorFile("hello"), "{broken");
  expect(cache.readVector("hello")).toBeUndefined();
  fs.writeFileSync(
    cache.vectorFile("hello"),
    JSON.stringify({ model: "different-model", vector: [1, 0] })
  );
  expect(cache.readVector("hello")).toBeUndefined();
  expect(cache.readVector("changed")).toBeUndefined();
});
it("the real worker saves completed vectors before a later inference times out, and a new process reuses them", async () => {
  root();
  vi.resetModules();
  const directory = path.join(
    process.env.VESPER_DATA_ROOT!,
    "node-extras",
    "text",
    "node_modules",
    "@xenova",
    "transformers"
  );
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(
    path.join(directory, "package.json"),
    JSON.stringify({
      name: "@xenova/transformers",
      type: "module",
      main: "index.js",
    })
  );
  // Deterministic model fixture: exercise the production IPC/cache/termination path without weights.
  fs.writeFileSync(
    path.join(directory, "index.js"),
    `export const env={};export async function pipeline(){return Object.assign(async text=>{if(text==='slow')await new Promise(r=>setTimeout(r,3000));return {data:new Float32Array([1,0])};},{tokenizer:{model_max_length:512}});}`
  );
  const runner = path.join(process.env.VESPER_DATA_ROOT!, "run.mjs");
  fs.writeFileSync(
    runner,
    `import {neuralVectors} from ${JSON.stringify(pathToFileURL(path.resolve("build/search/neural.js")).href)};try{await neuralVectors(['query','document','slow'],{budgetMs:1000});process.exitCode=1;}catch(e){console.log(e.code);console.error(e.message);}`
  );
  const first = spawnSync(process.execPath, [runner], {
    encoding: "utf8",
    env: process.env,
    timeout: 5000,
  });
  expect(first.status, first.stderr).toBe(0);
  expect(first.stdout).toContain("NEURAL_BUDGET_EXCEEDED");
  const { readVector } = await import("../src/search/vector-cache.js");
  expect(readVector("query")).toEqual([1, 0]);
  expect(readVector("document")).toEqual([1, 0]);
  expect(readVector("slow")).toBeUndefined();
  fs.rmSync(directory, { recursive: true });
  const warm = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import {neuralVectors} from './build/search/neural.js';console.log(JSON.stringify(await neuralVectors(['query','document'],{budgetMs:10,onStats:s=>console.log(JSON.stringify(s))})));`,
    ],
    { encoding: "utf8", env: process.env, timeout: 3000 }
  );
  expect(warm.status, warm.stderr).toBe(0);
  expect(warm.stdout).toContain('"computed_vectors":0');
  expect(warm.stdout).toContain('"cache_hits":2');
});
