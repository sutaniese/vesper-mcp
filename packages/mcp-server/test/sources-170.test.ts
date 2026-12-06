import { beforeAll, afterAll, describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { sourceFixture, searchCases } from "../scripts/source-fixture.mjs";
import { testPython } from "./python.js";
import {
  allSources,
  sourceById,
  sourceStatus,
  registerSource,
} from "../src/sources/registry.js";
import { search, inspect, download } from "../src/core/providers.js";
import { call, execute } from "../src/core/service.js";
import { rankHybrid, hybridRank } from "../src/search/hybrid.js";
import { dataset } from "../src/sources/normalize.js";
let provider: any, root: string;
beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "vesper-sources-170-"));
  provider = await sourceFixture(testPython, { searchEval: true });
  for (const [key, value] of Object.entries({
    ...provider.env,
    VESPER_DATA_ROOT: root,
    VESPER_PYTHON: testPython,
  }))
    vi.stubEnv(key, value as string);
}, 30000);
afterAll(async () => {
  await provider.close();
  vi.unstubAllEnvs();
});
const required = [
  "id",
  "source",
  "title",
  "description",
  "task",
  "languages",
  "modality",
  "license",
  "rows",
  "approximate",
  "splits",
  "size",
  "url",
  "requires_key",
  "gated",
];
const cases = [
  ["huggingface", "vesper-eval/kazakh-sentiment", 120],
  ["kaggle", "vesper-eval/public-sentiment", 4],
  ["openml", "61", 3],
  ["uci", "53", 3],
  ["zenodo", "123", 3],
  ["figshare", "456", 3],
  ["dryad", "10.5061/dryad.example", 3],
  ["github", "example/reviews", 3],
  ["ckan", "reviews", 3],
  ["arxiv", "2401.00001", 120],
  ["semantic-scholar", "paper1", 3],
  ["web", null, 2],
] as const;
describe("source HTTP contracts and real downloads", () => {
  it.each(cases)(
    "%s searches, inspects, downloads real files and declares keys/rate limits",
    async (id, record, count) => {
      const source = sourceById(id);
      expect(source.requiredKeys).toBeInstanceOf(Array);
      expect(source.optionalKeys).toBeInstanceOf(Array);
      expect(source.rateLimit.requests).toBeGreaterThan(0);
      // Rate limits are exercised in separate tests; keep HTTP fixtures fast.
      source.rateLimit = { requests: 1000, perSeconds: 1 };
      const rows = await source.search("review sentiment", { limit: 4 });
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows)
        for (const key of required) expect(row).toHaveProperty(key);
      const selected = record || provider.base + "/page";
      const card = await source.inspect(selected, { sample: 0 });
      expect(card.source).toBe(id);
      for (const key of required) expect(card).toHaveProperty(key);
      expect(card.rows === null || Number.isSafeInteger(card.rows)).toBe(true);
      const result = await source.download(
        selected,
        undefined,
        path.join(root, "downloads", id)
      );
      expect(result.files.length).toBeGreaterThan(0);
      expect(result.files.reduce((n, f) => n + (f.rows || 0), 0)).toBe(count);
      expect(fs.existsSync(result.manifest_path)).toBe(true);
      for (const file of result.files)
        expect(fs.existsSync(file.path)).toBe(true);
    },
    30000
  );
  it("supports the European DCAT/SPARQL portal alongside CKAN", async () => {
    const source = sourceById("ckan");
    const rows = await source.search("reviews", { limit: 5 });
    const european = rows.find(
      (r) => r.url === "https://data.europa.eu/data/reviews"
    )!;
    expect(european).toBeDefined();
    expect(european.license.id).toBe("CC-BY-4.0");
    const card = await source.inspect(european.id);
    expect(card.resources).toHaveLength(1);
    const dl = await source.download(
      european.id,
      undefined,
      path.join(root, "europe")
    );
    expect(dl.files[0].rows).toBe(3);
  });
  it.each(["tavily", "brave", "exa", "firecrawl"])(
    "uses the %s BYOK provider and always marks web license unknown",
    async (providerId) => {
      vi.stubEnv("VESPER_WEB_PROVIDER", providerId);
      vi.stubEnv(
        providerId.toUpperCase() + "_API_KEY",
        "fixture-" + providerId
      );
      try {
        const source = sourceById("web");
        source.rateLimit = { requests: 1000, perSeconds: 1 };
        const rows = await source.search("review", { limit: 1 });
        expect(rows[0].license.id).toBe("unknown");
        const result = await source.download(
          rows[0].id,
          undefined,
          path.join(root, providerId)
        );
        expect(result.warnings.join(" ")).toMatch(/unknown license/);
        expect(result.files[0].rows).toBe(providerId === "firecrawl" ? 1 : 2);
      } finally {
        vi.stubEnv("VESPER_WEB_PROVIDER", "tavily");
      }
    }
  );
  it("returns actionable partial responses for missing required keys", async () => {
    vi.stubEnv("KAGGLE_USERNAME", "");
    vi.stubEnv("KAGGLE_KEY", "");
    vi.stubEnv("KAGGLE_API_TOKEN", "");
    try {
      expect(sourceStatus(sourceById("kaggle")).enabled).toBe(false);
      const result = await call("vesper_download", {
        dataset: "kaggle:owner/data",
      });
      expect(result.structuredContent).toMatchObject({
        status: "partial",
        requires_key: {
          provider: "kaggle",
          command: "vespermcp keys set kaggle",
          signup_url: "https://www.kaggle.com/settings",
        },
      });
      const found = await search({ query: "iris", sources: ["kaggle"] });
      expect(found.requires_keys[0].provider).toBe("kaggle");
    } finally {
      vi.stubEnv("KAGGLE_USERNAME", "fixture-user");
      vi.stubEnv("KAGGLE_KEY", "fixture-key");
    }
  });
  it("HF401 yields partial + accept-terms URL + HF_TOKEN for inspect and queued downloads", async () => {
    const direct = await call("vesper_inspect", {
      dataset: "hf:issai/kazsandra",
    });
    expect(direct.structuredContent).toMatchObject({
      status: "partial",
      gated: true,
      requires_key: { provider: "huggingface" },
    });
    expect(direct.structuredContent.error).toMatch(
      /accept terms at https:\/\/huggingface.co\/datasets\/issai\/kazsandra and set HF_TOKEN/
    );
    const pending = await execute("vesper_download", {
      dataset: "hf:issai/kazsandra",
    });
    let terminal: any;
    for (let i = 0; i < 200; i++) {
      terminal = await execute("vesper_job", {
        action: "status",
        job_id: pending.job_id,
      });
      if (!["queued", "running"].includes(terminal.state)) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(terminal).toMatchObject({
      state: "partial",
      status: "partial",
      gated: true,
    });
    expect(terminal.error).not.toMatch(/^HTTP/);
  });
  it("rejects unsupported split selections rather than silently ignoring them", async () => {
    await expect(
      download({ dataset: "zenodo:123", splits: ["train"] })
    ).rejects.toThrow(/split/);
  });
});
describe("source failures and plugin extensions", () => {
  it.each(cases)(
    "%s reports HTTP failures instead of pretending success",
    async (id) => {
      const names: Record<string, string> = {
        huggingface: "VESPER_HF_API_URL",
        kaggle: "VESPER_KAGGLE_API_URL",
        openml: "VESPER_OPENML_API_URL",
        uci: "VESPER_UCI_API_URL",
        zenodo: "VESPER_ZENODO_API_URL",
        figshare: "VESPER_FIGSHARE_API_URL",
        dryad: "VESPER_DRYAD_API_URL",
        github: "VESPER_GITHUB_API_URL",
        arxiv: "VESPER_ARXIV_API_URL",
        "semantic-scholar": "VESPER_SEMANTIC_SCHOLAR_API_URL",
        web: "VESPER_TAVILY_API_URL",
        ckan: "VESPER_CKAN_URLS",
      };
      const key = names[id],
        prior = process.env[key];
      vi.stubEnv(
        key,
        id === "ckan"
          ? JSON.stringify([provider.base + "/error/ckan"])
          : provider.base + "/error/" + id
      );
      try {
        const source = sourceById(id);
        source.rateLimit = { requests: 1000, perSeconds: 1 };
        await expect(source.search("iris", { limit: 1 })).rejects.toThrow(
          /HTTP 503/
        );
      } finally {
        vi.stubEnv(key, prior!);
      }
    }
  );
  it("does not overwrite colliding resource filenames or ignore unsupported configs", async () => {
    const source = sourceById("zenodo");
    source.inspect = async () =>
      dataset("zenodo", "collision", {
        resources: [
          { url: provider.base + "/data/one.csv", name: "data.csv" },
          { url: provider.base + "/data/two.csv", name: "data.csv" },
        ],
      });
    const result = await source.download(
      "collision",
      undefined,
      path.join(root, "collision")
    );
    expect(new Set(result.files.map((f) => f.path)).size).toBe(2);
    expect(result.files.map((f) => f.rows)).toEqual([3, 3]);
    await expect(
      source.download("collision", undefined, root, {
        configs: ["not-supported"],
      })
    ).rejects.toThrow(/configs are unsupported/);
  });
  it("supports a registered web strategy while preserving license warnings", async () => {
    const { registerWebProvider } = await import("../src/sources/web.js");
    registerWebProvider(
      {
        id: "test-provider",
        search: async () => [
          {
            url: provider.base + "/page",
            title: "Plugin table",
            description: "review sentiment",
          },
        ],
        extract: async () =>
          "<table><tr><th>id</th></tr><tr><td>1</td></tr></table>",
      },
      "tavily"
    );
    vi.stubEnv("VESPER_WEB_PROVIDER", "test-provider");
    try {
      const source = sourceById("web");
      const rows = await source.search("reviews", {});
      expect(rows[0].license.id).toBe("unknown");
      const result = await source.download(
        rows[0].id,
        undefined,
        path.join(root, "web-plugin")
      );
      expect(result.files[0].rows).toBe(1);
      expect(result.warnings.join(" ")).toMatch(/unknown license/);
    } finally {
      vi.stubEnv("VESPER_WEB_PROVIDER", "tavily");
    }
  });
});
describe("cross-source search and ranking", () => {
  it.each(searchCases)(
    "finds expected datasets in top5 for $query",
    async ({ query, expected }) => {
      const found = await search({
        query,
        sources: ["huggingface", "openml"],
        limit: 5,
      });
      expect(found.results.length).toBeLessThanOrEqual(5);
      expect(found.results.map((r) => r.id)).toEqual(
        expect.arrayContaining(expected)
      );
    }
  );
  it("accepts sources filters, strict task/language/modality filters and offline search", async () => {
    const a = await search({
      query: "sentiment reviews",
      sources: ["huggingface"],
      task: "text-classification",
      languages: ["kk"],
      modality: "text",
      limit: 3,
    });
    expect(a.results.length).toBeGreaterThan(0);
    expect(
      a.results.every(
        (r) =>
          r.source === "huggingface" &&
          r.languages.includes("kk") &&
          r.task === "text-classification" &&
          r.modality === "text"
      )
    ).toBe(true);
    const b = await search({
      query: "sentiment reviews",
      sources: ["huggingface"],
      offline: true,
      limit: 1,
    });
    expect(b.results).toHaveLength(1);
    expect(b.source_statuses).toEqual([]);
  });
  it("BM25 includes names/tags/card text, neural vectors contribute, and unknown licenses rank lower", () => {
    const a = dataset("test", "a", {
        title: "unrelated",
        license: "mit",
        card: { text: "obscureword" },
      }),
      b = dataset("test", "b", { title: "obscureword", license: "unknown" });
    expect(rankHybrid([a, b], "obscureword", 2).map((r) => r.id)).toContain(
      "a"
    );
    const equal = dataset("test", "c", { ...a, id: "c", license: "unknown" });
    expect(rankHybrid([equal, a], "obscureword", 2)[0].id).toBe("a");
    const ranked = rankHybrid([a, b], "obscureword", 2, {
      query: [1, 0],
      documents: [
        [0, 1],
        [1, 0],
      ],
      backend: "test-neural",
    });
    expect(
      ranked.find((r) => r.id === "b")!.score_details.embedding_cosine
    ).toBe(1);
    expect(ranked[0].score_details.embedding_backend).toBe("test-neural");
  });
  it("runs sources in parallel with per-source timeouts and dedupes canonical URLs", async () => {
    const source = (id: string, delay: number) => ({
      id,
      title: id,
      requiredKeys: [],
      optionalKeys: [],
      rateLimit: { requests: 100, perSeconds: 1 },
      async search() {
        await new Promise((r) => setTimeout(r, delay));
        return [
          dataset(id, id, {
            title: "sentiment reviews",
            url: "https://example.org/same",
            license: "mit",
          }),
        ];
      },
      async inspect() {
        throw new Error("unused");
      },
      async download() {
        throw new Error("unused");
      },
      async ping() {},
    });
    registerSource(source("test-fast-a", 30));
    registerSource(source("test-fast-b", 30));
    registerSource(source("test-slow", 500));
    vi.stubEnv("VESPER_SOURCE_TIMEOUT_MS", "100");
    try {
      const begin = Date.now();
      const found = await search({
        query: "sentiment reviews",
        sources: ["test-fast-a", "test-fast-b", "test-slow"],
        limit: 10,
      });
      expect(Date.now() - begin).toBeLessThan(400);
      expect(found.results).toHaveLength(1);
      expect((found.results[0] as any).alternate_sources).toHaveLength(1);
      expect(found.warnings.join(" ")).toMatch(/test-slow.*timed out/);
    } finally {
      vi.stubEnv("VESPER_SOURCE_TIMEOUT_MS", "8000");
    }
  });
});
