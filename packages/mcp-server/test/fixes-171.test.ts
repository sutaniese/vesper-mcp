import { beforeAll, afterAll, afterEach, it, expect, vi } from "vitest";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getJson, userAgent } from "../src/sources/http.js";
import {
  OpenMLSource,
  FigshareSource,
  DryadSource,
} from "../src/sources/catalogs.js";
import { CKANSource } from "../src/sources/ckan.js";
import { SemanticScholarSource, ArxivSource } from "../src/sources/papers.js";
import { downloadFile, search } from "../src/core/providers.js";
import { rankHybrid } from "../src/search/hybrid.js";
import { dataset } from "../src/sources/normalize.js";
import { KeyStore } from "../src/config/keys.js";
import { registerSource } from "../src/sources/registry.js";
let base: string, server: http.Server;
const requests: Array<{ url: string; ua?: string }> = [];
let s2Calls = 0;
beforeAll(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url!, base);
    requests.push({ url: req.url!, ua: req.headers["user-agent"] });
    const json = (data: any, status = 200) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(data));
    };
    const p = url.pathname;
    if (p === "/ua") {
      json({ ua: req.headers["user-agent"] });
      return;
    }
    if (p === "/data.csv") {
      res.end("text,label\nПривет,1\n");
      return;
    }
    if (p === "/data/list/status/active") {
      json({
        data: { dataset: [{ did: 1, name: "iris", NumberOfInstances: 3 }] },
      });
      return;
    }
    if (p.includes("/data/list/data_name/")) {
      const word = p.split("/data_name/")[1].split("/")[0];
      if (word === "missing" || word === "regression")
        json({ error: { code: "372", message: "No results" } }, 412);
      else if (word === "bad")
        json({ error: { code: "999", message: "Bad request" } }, 412);
      else
        json({
          data: {
            dataset: [
              {
                did: word === "house" ? 2 : 1,
                name: word,
                NumberOfInstances: 3,
              },
            ],
          },
        });
      return;
    }
    if (p === "/europa/api/hub/search/search") {
      json({
        result: {
          results: [
            {
              id: "water",
              title: { en: "Water quality" },
              description: { en: "table" },
              license: "CC-BY-4.0",
              distribution: [
                { download_url: base + "/data.csv", format: "CSV" },
              ],
            },
          ],
        },
      });
      return;
    }
    if (p.startsWith("/slow/")) return; // server teardown closes the cancelled HTTP request
    if (p === "/figshare/articles/1") {
      json({
        id: 1,
        title: "<b>Human</b> &amp; readable",
        files: [
          { name: "Human readable data.csv", download_url: base + "/data.csv" },
        ],
      });
      return;
    }
    if (p.startsWith("/s2/")) {
      s2Calls++;
      if (s2Calls % 2 === 1) json({}, 429);
      else json({ data: [{ paperId: "p", title: "Iris paper" }] });
      return;
    }
    if (p.startsWith("/arxiv/query")) {
      res.end(
        "<feed><entry><id>https://arxiv.org/abs/2401.00001</id><title>A particular research paper title</title><summary>https://github.com/paper/repo https://github.com/unrelated/repo</summary></entry></feed>"
      );
      return;
    }
    if (p.startsWith("/html/")) {
      res.end(
        '<a href="https://github.com/paper/repo">code</a><a href="https://github.com/unrelated/repo">navigation</a>'
      );
      return;
    }
    if (p === "/github/repos/paper/repo/readme") {
      res.end("Implementation of https://arxiv.org/abs/2401.00001");
      return;
    }
    if (p === "/github/repos/unrelated/repo/readme") {
      res.end("Another dataset project");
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
afterEach(() => vi.unstubAllEnvs());
it("sends a descriptive versioned User-Agent on metadata and actual file requests", async () => {
  expect(userAgent).toMatch(/^vesper\/1\.7\.3 \(\+https:\/\/github.com\//);
  expect((await getJson(base + "/ua")).ua).toBe(userAgent);
  const dest = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), "vesper-ua-")),
    "data.csv"
  );
  await downloadFile(base + "/data.csv", dest);
  expect(requests.at(-1)?.ua).toBe(userAgent);
});
it("OpenML 412/372 means empty results; multi-word queries try significant words and other 412 errors remain failures", async () => {
  vi.stubEnv("VESPER_OPENML_API_URL", base);
  const source = new OpenMLSource();
  source.rateLimit = { requests: 100, perSeconds: 1 };
  expect(await source.search("missing", {})).toEqual([]);
  expect(
    (await source.search("missing house prices regression", {})).map(
      (r) => r.title
    )
  ).toContain("house");
  await expect(source.search("bad", {})).rejects.toThrow(/HTTP 412/);
});
it("CKAN hub search survives a slow portal and removes the dead data.gov default", async () => {
  expect(new CKANSource().portals()).not.toContain("https://catalog.data.gov");
  vi.stubEnv(
    "VESPER_CKAN_URLS",
    JSON.stringify([base + "/slow", base + "/europa"])
  );
  vi.stubEnv("VESPER_EUROPA_API_URL", base + "/europa");
  vi.stubEnv("VESPER_PORTAL_TIMEOUT_MS", "80");
  const warnings: string[] = [];
  const rows = await new CKANSource().search("water", {
    onWarning: (w) => warnings.push(w),
  });
  expect(rows).toHaveLength(1);
  expect(rows[0].title).toBe("Water quality");
  expect(warnings.join(" ")).toMatch(/slow.*timed out/);
  expect(
    requests.some((r) =>
      r.url.includes("/api/hub/search/search?q=water&limit=")
    )
  ).toBe(true);
});
it("Figshare strips title HTML and keeps readable downloaded filenames", async () => {
  vi.stubEnv("VESPER_FIGSHARE_API_URL", base + "/figshare");
  const source = new FigshareSource();
  const card = await source.inspect("1");
  expect(card.title).toBe("Human & readable");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vesper-figshare-"));
  const result = await source.download("1", undefined, root);
  expect(path.basename(result.files[0].path)).toBe("Human readable data.csv");
});
it("Dryad authorization failures are actionable partial problems", async () => {
  const source = new DryadSource();
  vi.spyOn(source, "inspect").mockRejectedValue(
    new Error("Download HTTP 401: datadryad.org")
  );
  await expect(
    source.download("10.5061/dryad.example", undefined, "unused")
  ).rejects.toThrow(/requires authorization.*sign in.*local files/s);
});
it("Semantic Scholar retries one 429 with bounded backoff", async () => {
  s2Calls = 0;
  vi.stubEnv("VESPER_SEMANTIC_SCHOLAR_API_URL", base + "/s2");
  const source = new SemanticScholarSource();
  source.rateLimit = { requests: 100, perSeconds: 1 };
  const start = Date.now();
  const rows = await source.search("iris", {});
  expect(rows).toHaveLength(1);
  expect(s2Calls).toBe(2);
  expect(Date.now() - start).toBeLessThan(2000);
});
it("arXiv returns only GitHub repos whose README mentions the paper", async () => {
  vi.stubEnv("VESPER_ARXIV_API_URL", base + "/arxiv");
  vi.stubEnv("VESPER_ARXIV_HTML_URL", base + "/html");
  vi.stubEnv("VESPER_GITHUB_API_URL", base + "/github");
  const source = new ArxivSource();
  source.rateLimit = { requests: 100, perSeconds: 1 };
  const card = await source.inspect("2401.00001");
  expect(card.related_datasets?.map((r) => r.id)).toEqual(["paper/repo"]);
});
it("ranks sentiment task IDs/language above unannotated repositories and drops unrelated chest image matches", () => {
  const relevant = dataset("huggingface", "mteb/RuReviewsClassification", {
    title: "RuReviewsClassification",
    task: "text-classification",
    languages: ["ru"],
    modality: "text",
    tags: ["task_ids:sentiment-classification"],
  });
  const distractors = Array.from({ length: 10 }, (_, i) =>
    dataset(i % 2 ? "github" : "kaggle", "other" + i, {
      title: "Russian product review sentiment classification",
      modality: "tabular",
    })
  );
  expect(
    rankHybrid(
      [...distractors, relevant],
      "Russian product review sentiment classification",
      5
    ).map((r) => r.id)
  ).toContain(relevant.id);
  const image = dataset("huggingface", "chest-data", {
    title: "Chest X-ray pneumonia images",
    modality: "image",
  });
  const irrelevant = ["house-plant-species", "textures"].map((id) =>
    dataset("kaggle", id, {
      title: id + " classification images",
      modality: "image",
    })
  );
  expect(
    rankHybrid([...irrelevant, image], "chest x-ray pneumonia images", 5).map(
      (r) => r.id
    )
  ).toEqual(["chest-data"]);
});
it("a keychain exception reports a plaintext private fallback path", () => {
  vi.stubEnv("VESPER_KEYCHAIN", "file");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vesper-keys-fail-"));
  const store = new KeyStore(root, {
    name: "broken",
    get: () => undefined,
    set: () => {
      throw new Error("unavailable");
    },
    remove: () => {},
  });
  expect(store.set("hf", "fixture-token")).toMatchObject({
    backend: "file",
    plaintext: true,
    path: path.join(root, "huggingface.json"),
  });
});

it("optional Semantic Scholar rate limits do not downgrade unrelated source results", async () => {
  vi.stubEnv(
    "VESPER_DATA_ROOT",
    fs.mkdtempSync(path.join(os.tmpdir(), "vesper-rate-limit-"))
  );
  vi.stubEnv("VESPER_KEYCHAIN", "file");
  vi.stubEnv("VESPER_EMBEDDINGS", "local");
  const { allSources } = await import("../src/sources/registry.js");
  const { SourceProblem } = await import("../src/sources/errors.js");
  for (const original of allSources())
    registerSource({
      ...original,
      requiredKeys: [],
      optionalKeys: [],
      search: async () => {
        if (original.id === "semantic-scholar")
          throw new SourceProblem(
            "Semantic Scholar rate limited; set S2_API_KEY",
            original.id,
            { rate_limited: true }
          );
        return original.id === "huggingface"
          ? [dataset("huggingface", "sentiment", { title: "sentiment" })]
          : [];
      },
      inspect: async () => {
        throw new Error("unused");
      },
      download: async () => {
        throw new Error("unused");
      },
      ping: async () => {},
    });
  const found = await search({ query: "sentiment" });
  expect(found.warnings).toEqual([]);
  expect(found.results).toHaveLength(1);
  expect(
    found.source_statuses.find((s) => s.source === "semantic-scholar")
  ).toMatchObject({
    status: "rate_limited",
    error: expect.stringContaining("S2_API_KEY"),
  });
});
