import {
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  vi,
} from "vitest";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { ZenodoSource, OpenMLSource } from "../src/sources/catalogs.js";
import { HuggingFaceSource } from "../src/sources/huggingface.js";
import { SemanticScholarSource } from "../src/sources/papers.js";
import { CKANSource } from "../src/sources/ckan.js";
import { search, collapseRepositoryCopies } from "../src/core/providers.js";
import { rankHybrid } from "../src/search/hybrid.js";
import { dataset } from "../src/sources/normalize.js";
import * as registry from "../src/sources/registry.js";
import * as hub from "../src/core/hub.js";
import { clientMatchesRunningServer } from "../src/core/doctor.js";
import { validate } from "../src/core/validation.js";
import { testPython } from "./python.js";
let server: http.Server,
  base: string,
  root: string,
  s2Mode = "429";
const requests: string[] = [];
const csv = "text,label\nПривет,1\n";
const copies = Array.from({ length: 20 }, (_, i) => ({
  id: `copy${i}/kinopoisk`,
  description: "Russian product review sentiment classification",
  downloads: 10 + i,
  tags: ["language:ru", "task_categories:text-classification"],
  cardData: { language: ["ru"], license: "mit" },
}));
const review = {
  id: "mteb/RuReviewsClassification",
  description: "Russian product review sentiment classification",
  downloads: 1000,
  tags: [
    "language:ru",
    "task_categories:text-classification",
    "task_ids:sentiment-classification",
  ],
  cardData: { language: ["ru"], license: "mit" },
};
beforeAll(async () => {
  server = http.createServer((req, res) => {
    const u = new URL(req.url!, base);
    requests.push(req.url!);
    const p = u.pathname;
    const json = (v: any, status = 200) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(v));
    };
    if (p === "/zenodo/records") {
      const size = Number(u.searchParams.get("size"));
      if (size > 25) {
        json({ message: "size cap 25" }, 400);
        return;
      }
      json({
        hits: {
          hits: [
            {
              id: 1,
              metadata: { title: "Sentiment reviews", license: { id: "mit" } },
              links: { html: "https://zenodo.org/records/1" },
              files: [],
            },
          ],
        },
      });
      return;
    }
    if (p.includes("/openml/data/list/data_name/")) {
      const word = decodeURIComponent(p.split("/data_name/")[1].split("/")[0]);
      if (word === "iris")
        json({
          data: {
            dataset: [{ did: 61, name: "iris", NumberOfInstances: 150 }],
          },
        });
      else if (word === "bad") json({ error: { code: "999" } }, 412);
      else json({ error: { code: "372", message: "No results" } }, 412);
      return;
    }
    if (p === "/openml/data/list/status/active") {
      json({
        data: {
          dataset: [
            { did: 2, name: "house_prices", NumberOfInstances: 1460 },
            { did: 3, name: "house_16H", NumberOfInstances: 22784 },
            { did: 4, name: "Titanic", NumberOfInstances: 1309 },
          ],
        },
      });
      return;
    }
    if (p === "/api/datasets") {
      const q = u.searchParams.get("search"),
        tags = u.searchParams.getAll("filter");
      if (q === "RuReviewsClassification") {
        json([
          { ...review, id: "copy/RuReviewsClassification", downloads: 1 },
          review,
        ]);
        return;
      }
      if (
        q === "reviews" &&
        tags.includes("language:ru") &&
        u.searchParams.get("sort") === "downloads" &&
        Number(u.searchParams.get("limit")) >= 500
      )
        json([review, ...copies]);
      else json(copies);
      return;
    }
    if (p === "/s2/paper/search") {
      if (s2Mode === "429") json({}, 429);
      else
        json({
          data: [
            {
              paperId: "iris",
              title: "Iris flower analysis",
              abstract: "Classification of flower measurements",
            },
            {
              paperId: "sentiment",
              title: "Sentiment analysis of reviews",
              abstract: "Polarity estimation for product reviews",
            },
          ],
        });
      return;
    }
    if (p === "/data.csv") {
      res.end(csv);
      return;
    }
    if (p === "/unknown.csv") {
      res.writeHead(200, { "content-type": "text/csv" });
      res.write(csv);
      res.end("long text to exceed a tiny byte budget,0\n");
      return;
    }
    json({}, 404);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
});
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "vesper-172-"));
  vi.stubEnv("VESPER_DATA_ROOT", root);
  vi.stubEnv("VESPER_KEYCHAIN", "file");
  vi.stubEnv("VESPER_EMBEDDINGS", "local");
  vi.stubEnv("VESPER_PYTHON", testPython);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});
it("caps Zenodo anonymous search at 25 for default multi-source fanout", async () => {
  vi.stubEnv("VESPER_ZENODO_API_URL", base + "/zenodo");
  const zenodo = new ZenodoSource();
  const fake = { ...zenodo, id: "empty-source", search: async () => [] };
  vi.spyOn(registry, "allSources").mockReturnValue([zenodo, fake]);
  const result = await search({ query: "sentiment reviews", limit: 10 });
  expect(result.source_statuses.find((s) => s.source === "zenodo").status).toBe(
    "succeeded"
  );
  expect(result.warnings.some((w) => /zenodo.*400/i.test(w))).toBe(false);
  expect(result.results).toHaveLength(1);
  const request = new URL(
    requests.findLast((r) => r.startsWith("/zenodo/records"))!,
    base
  );
  expect(request.searchParams.get("size")).toBe("25");
  await zenodo.search("reviews", { limit: 5 });
  expect(new URL(requests.at(-1)!, base).searchParams.get("size")).toBe("5");
});
it("OpenML matches name fragments from the active catalog instead of sending wildcard exact names", async () => {
  vi.stubEnv("VESPER_OPENML_API_URL", base + "/openml");
  const source = new OpenMLSource();
  source.rateLimit = { requests: 100, perSeconds: 1 };
  for (const q of ["house", "house prices regression", "titanic"])
    expect((await source.search(q, {})).length, q).toBeGreaterThan(0);
  expect(await source.search("nonexistent-dataset-name", {})).toEqual([]);
  expect((await source.search("iris", {}))[0].id).toBe("61");
  await expect(source.search("bad", {})).rejects.toThrow(/412/);
  expect(
    requests
      .filter((r) => r.includes("/data_name/"))
      .every((r) => !r.includes("%25"))
  ).toBe(true);
  expect(
    requests.filter((r) => r === "/openml/data/list/status/active")
  ).toHaveLength(1);
});
it("widens HF recall through task/language and all individual keywords, then collapses name copies by downloads", async () => {
  vi.stubEnv("VESPER_HF_API_URL", base);
  const result = await search({
    query: "Russian product review sentiment classification",
    sources: ["huggingface"],
    limit: 5,
  });
  expect(result.results.map((r) => r.id)).toContain(review.id);
  expect(
    result.results.filter((r) => r.id.endsWith("/kinopoisk"))
  ).toHaveLength(1);
  expect(result.results.find((r) => r.id.endsWith("/kinopoisk"))!.id).toBe(
    "copy19/kinopoisk"
  );
  const urls = requests
    .filter((r) => r.startsWith("/api/datasets?"))
    .map((r) => new URL(r, base));
  for (const word of [
    "russian",
    "product",
    "review",
    "sentiment",
    "classification",
  ])
    expect(
      urls.some((u) => u.searchParams.get("search") === word),
      word
    ).toBe(true);
  expect(
    urls.some(
      (u) =>
        u.searchParams
          .getAll("filter")
          .includes("task_ids:sentiment-classification") &&
        u.searchParams.getAll("filter").includes("language:ru")
    )
  ).toBe(true);
  expect(
    urls.some(
      (u) =>
        u.searchParams.get("search") === "reviews" &&
        u.searchParams.getAll("filter").includes("language:ru")
    )
  ).toBe(true);
  expect(
    urls.some((u) => u.searchParams.get("search") === "reviews russian")
  ).toBe(true);
  const byName = await search({
    query: "RuReviewsClassification",
    sources: ["huggingface"],
    limit: 5,
  });
  expect(byName.results[0].id).toBe(review.id);
});
it("does not collapse same-name datasets with incompatible languages and preserves alternate owners", () => {
  const rows = [
    dataset("huggingface", "a/reviews", { downloads: 1, languages: ["ru"] }),
    dataset("huggingface", "b/reviews", { downloads: 10, languages: ["ru"] }),
    dataset("huggingface", "c/reviews", { downloads: 2, languages: ["en"] }),
  ];
  const result = collapseRepositoryCopies(rows);
  expect(result.map((r) => r.id)).toEqual(["b/reviews", "c/reviews"]);
  expect((result[0] as any).alternate_sources).toEqual([
    { source: "huggingface", id: "a/reviews" },
  ]);
});
it("never returns unrelated cached iris papers when a live sentiment query is rate limited", async () => {
  vi.stubEnv("VESPER_SEMANTIC_SCHOLAR_API_URL", base + "/s2");
  s2Mode = "429";
  hub.cacheCard(
    dataset("semantic-scholar", "iris", {
      title: "Iris flower analysis",
      description: "Research about flower measurements",
      task: "research-paper",
    }) as any
  );
  const result = await search({
    query: "sentiment analysis",
    source: "semantic-scholar",
  });
  expect(result.results).toEqual([]);
  expect(result.warnings.join(" ")).toContain("S2_API_KEY");
  const q = requests
    .filter((r) => r.startsWith("/s2/paper/search?"))
    .map((r) => new URL(r, base).searchParams.get("query"));
  expect(q.every((v) => v === "sentiment analysis")).toBe(true);
  const offline = await search({
    query: "sentiment analysis",
    source: "semantic-scholar",
    offline: true,
  });
  expect(offline.results).toEqual([]);
});
it("passes the exact Scholar query and filters unrelated successful paper results", async () => {
  vi.stubEnv("VESPER_SEMANTIC_SCHOLAR_API_URL", base + "/s2");
  s2Mode = "200";
  const source = new SemanticScholarSource();
  source.rateLimit = { requests: 100, perSeconds: 1 };
  expect(
    (await source.search("sentiment analysis", {})).map((r) => r.id)
  ).toEqual(["sentiment"]);
  expect(new URL(requests.at(-1)!, base).searchParams.get("query")).toBe(
    "sentiment analysis"
  );
});
it("blocks a >500 MiB Zenodo transfer before file I/O until explicitly authorized", async () => {
  const source = new ZenodoSource();
  const size = 600 * 1024 * 1024;
  vi.spyOn(source, "inspect").mockResolvedValue(
    dataset("zenodo", "large", {
      resources: [{ url: base + "/data.csv", name: "data.csv", bytes: size }],
    })
  );
  const target = path.join(root, "large");
  let problem: any;
  try {
    await source.download("large", undefined, target);
  } catch (e) {
    problem = e;
  }
  expect(problem.details.requires_confirmation).toMatchObject({
    estimated_bytes: size,
    retry: { confirm: true },
  });
  expect(fs.existsSync(target)).toBe(false);
  const transfer = vi
    .spyOn(hub, "downloadFile")
    .mockImplementation(async (_url, dest) => {
      fs.writeFileSync(dest, csv);
    });
  const allowed = await source.download("large", undefined, target, {
    confirm: true,
  });
  expect(transfer).toHaveBeenCalledTimes(1);
  expect(allowed.warnings.join(" ")).toContain("Large zenodo download");
  await expect(
    source.download("large", undefined, target, { max_bytes: size - 1 })
  ).rejects.toThrow(/exceeds max_bytes/);
  const budgeted = await source.download("large", undefined, target, {
    max_bytes: size,
  });
  expect(budgeted.files[0].rows).toBe(1);
});
it("enforces an explicit byte budget on unknown/chunked data before creating a completed file", async () => {
  const source = new ZenodoSource();
  vi.spyOn(source, "inspect").mockResolvedValue(
    dataset("zenodo", "unknown", {
      resources: [{ url: base + "/unknown.csv", name: "unknown.csv" }],
    })
  );
  const target = path.join(root, "unknown");
  await expect(
    source.download("unknown", undefined, target, { max_bytes: 10 })
  ).rejects.toThrow(/explicit max_bytes/);
  expect(fs.existsSync(path.join(target, "unknown.csv"))).toBe(false);
});
it("CKAN downloads one preferred format, retains CSV shards and applies the size gate after selection", async () => {
  const source = new CKANSource();
  vi.spyOn(source, "inspect").mockResolvedValue(
    dataset("ckan", "formats", {
      resources: [
        {
          url: base + "/data.csv",
          name: "part1.csv",
          format: "CSV",
          bytes: Buffer.byteLength(csv),
        },
        {
          url: base + "/data.csv",
          name: "part2.csv",
          format: "text/csv",
          bytes: Buffer.byteLength(csv),
        },
        {
          url: base + "/unneeded.json",
          name: "csv_metadata.json",
          format: "JSON",
          bytes: 900 * 1024 * 1024,
        },
        {
          url: base + "/unneeded.parquet",
          name: "data.parquet",
          format: "PARQUET",
          bytes: 100,
        },
      ],
    })
  );
  const start = requests.length;
  const result = await source.download(
    "formats",
    undefined,
    path.join(root, "formats")
  );
  expect(result.files.map((f) => path.basename(f.path))).toEqual([
    "part1.csv",
    "part2.csv",
  ]);
  expect(result.warnings.join(" ")).toMatch(/skipped 2/);
  expect(requests.slice(start).every((r) => r === "/data.csv")).toBe(true);
});
it("validates confirmation/budgets and accepts the running global entry despite stale managed metadata", () => {
  expect(() =>
    validate("vesper_download", {
      dataset: "zenodo:1",
      confirm: true,
      max_bytes: 900000000,
    })
  ).not.toThrow();
  expect(() =>
    validate("vesper_download", { dataset: "zenodo:1", max_bytes: -1 })
  ).toThrow();
  const entry = path.join(root, "global", "build", "index.js");
  fs.mkdirSync(path.dirname(entry), { recursive: true });
  fs.writeFileSync(entry, "");
  expect(
    clientMatchesRunningServer(
      { command: process.execPath, args: [entry] },
      entry
    )
  ).toBe(true);
  expect(
    clientMatchesRunningServer({ command: "node", args: [entry] }, entry)
  ).toBe(true);
  expect(
    clientMatchesRunningServer(
      { command: "node", args: [path.join(root, "stale.js")] },
      entry
    )
  ).toBe(false);
  if (process.platform !== "win32") {
    const bin = path.join(root, "bin");
    fs.mkdirSync(bin);
    fs.symlinkSync(entry, path.join(bin, "vespermcp"));
    vi.stubEnv("PATH", bin + path.delimiter + process.env.PATH);
    expect(
      clientMatchesRunningServer({ command: "vespermcp", args: [] }, entry)
    ).toBe(true);
  }
});
it("keys set mentions only environment names that are actually set, never their values", () => {
  for (const set of [false, true]) {
    const env = {
      ...process.env,
      VESPER_DATA_ROOT: root,
      VESPER_KEYCHAIN: "file",
      HF_TOKEN: set ? "env-secret" : "",
      HUGGINGFACE_TOKEN: "",
    };
    const result = spawnSync(
      process.execPath,
      ["build/index.js", "keys", "set", "hf"],
      { input: "fixture-key\n", env, encoding: "utf8" }
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).not.toContain("env-secret");
    expect(result.stdout).not.toContain("HUGGINGFACE_TOKEN");
    if (set)
      expect(result.stdout).toContain(
        "Environment variables currently set: HF_TOKEN"
      );
    else
      expect(result.stdout).toContain(
        "No environment override is currently set"
      );
  }
});
