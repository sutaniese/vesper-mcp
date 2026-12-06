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
import { SemanticScholarSource } from "../src/sources/papers.js";
let server: http.Server,
  base: string,
  root: string,
  mode = "ok",
  times: number[],
  queries: string[],
  retryAfter: string | undefined;
beforeAll(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url!, base);
    times.push(Date.now());
    queries.push(url.searchParams.get("query") || "");
    if (mode === "limited" || (mode === "retry" && times.length < 3)) {
      res.writeHead(429, {
        "content-type": "application/json",
        ...(retryAfter ? { "retry-after": retryAfter } : {}),
      });
      res.end("{}");
      return;
    }
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        data: [
          {
            paperId: "sentiment",
            title: url.searchParams.get("query") + " datasets",
            abstract: "Sentiment analysis of product reviews",
          },
          {
            paperId: "iris",
            title: "Iris flower measurements",
            abstract: "Botany",
          },
        ],
      })
    );
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "vesper-s2-173-"));
  vi.stubEnv("VESPER_DATA_ROOT", root);
  vi.stubEnv("VESPER_SEMANTIC_SCHOLAR_API_URL", base);
  vi.stubEnv("S2_API_KEY", "");
  vi.stubEnv("SEMANTIC_SCHOLAR_API_KEY", "");
  mode = "ok";
  times = [];
  queries = [];
  retryAfter = undefined;
});
afterEach(() => vi.unstubAllEnvs());
it("persists a five minute result cache across source instances, keyed by exact query and key identity", async () => {
  const first = await new SemanticScholarSource().search("sentiment analysis", {
    limit: 5,
  });
  expect(first.map((x) => x.id)).toEqual(["sentiment"]);
  const warm = new SemanticScholarSource();
  await warm.search("sentiment analysis", { limit: 5 });
  expect(times).toHaveLength(1);
  expect(warm.cacheInfo?.hit).toBe(true);
  await warm.search("Russian sentiment", { limit: 5 });
  expect(queries).toEqual(["sentiment analysis", "Russian sentiment"]);
  vi.stubEnv("S2_API_KEY", "new-private-key");
  await new SemanticScholarSource().search("sentiment analysis", { limit: 5 });
  expect(times).toHaveLength(3);
  expect(
    fs.readdirSync(path.join(root, "cache", "semantic-scholar")).join()
  ).not.toContain("new-private-key");
});
it("does not serve expired results", async () => {
  await new SemanticScholarSource().search("sentiment analysis", { limit: 5 });
  const folder = path.join(root, "cache", "semantic-scholar"),
    file = path.join(folder, fs.readdirSync(folder)[0]),
    cached = JSON.parse(fs.readFileSync(file, "utf8"));
  cached.expires = Date.now() - 1;
  fs.writeFileSync(file, JSON.stringify(cached));
  await new SemanticScholarSource().search("sentiment analysis", { limit: 5 });
  expect(times).toHaveLength(2);
});
it("retries exponentially, honors Retry-After, and still filters unrelated papers", async () => {
  mode = "retry";
  retryAfter = "0.6";
  const found = await new SemanticScholarSource().search("sentiment analysis", {
    limit: 5,
  });
  expect(found.map((x) => x.id)).toEqual(["sentiment"]);
  expect(times).toHaveLength(3);
  expect(times[1] - times[0]).toBeGreaterThanOrEqual(580);
  expect(times[2] - times[1]).toBeGreaterThanOrEqual(980);
});
it("persists rate-limit cooldown without poisoning other queries or discarding cached results", async () => {
  await new SemanticScholarSource().search("sentiment analysis", { limit: 5 });
  times = [];
  mode = "limited";
  await expect(
    new SemanticScholarSource().search("Russian sentiment", { limit: 5 })
  ).rejects.toThrow(/rate limited.*S2_API_KEY/);
  expect(times).toHaveLength(3);
  await expect(
    new SemanticScholarSource().search("other query", { limit: 5 })
  ).rejects.toThrow(/rate limited.*S2_API_KEY/);
  expect(times).toHaveLength(3);
  const cached = await new SemanticScholarSource().search(
    "sentiment analysis",
    { limit: 5 }
  );
  expect(cached.map((x) => x.id)).toEqual(["sentiment"]);
  expect(times).toHaveLength(3);
});
it("does not retry ahead of a long Retry-After", async () => {
  mode = "limited";
  retryAfter = "60";
  const start = Date.now();
  await expect(
    new SemanticScholarSource().search("sentiment analysis", { limit: 5 })
  ).rejects.toThrow(/retry after 60 seconds.*S2_API_KEY/);
  expect(times).toHaveLength(1);
  expect(Date.now() - start).toBeLessThan(2000);
});
