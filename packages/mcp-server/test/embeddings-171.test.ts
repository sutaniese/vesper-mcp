import { it, expect, vi, afterEach } from "vitest";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
afterEach(() => {
  vi.unstubAllEnvs();
  vi.doUnmock("node:child_process");
  vi.resetModules();
});
it("reports the embedding failure cause once per session and retries on the next search", async () => {
  vi.stubEnv("VESPER_EMBEDDINGS", "transformer");
  vi.resetModules();
  const neural = await import("../src/search/neural.js");
  const embed = vi
    .spyOn(neural, "neuralVectors")
    .mockRejectedValueOnce(
      new Error(
        'Embedding extra install/load failed. Run npm install --prefix "/tmp/test/node-extras" @xenova/transformers@2.17.2'
      )
    )
    .mockRejectedValueOnce(new Error("Offline model download"))
    .mockResolvedValue([
      [1, 0],
      [1, 0],
    ]);
  const { hybridRank } = await import("../src/search/hybrid.js");
  const { dataset } = await import("../src/sources/normalize.js");
  const cards = [dataset("test", "sentiment", { title: "sentiment" })];
  const first = await hybridRank(cards, "sentiment", 1);
  expect(first.warnings[0]).toContain("extra install/load failed");
  expect(first.warnings[0]).toContain("npm install --prefix");
  expect((await hybridRank(cards, "sentiment", 1)).warnings).toEqual([]);
  expect(
    (await hybridRank(cards, "sentiment", 1)).results[0].score_details
      .embedding_backend
  ).toBe("multilingual-minilm");
  expect(embed).toHaveBeenCalledTimes(3);
  embed.mockRestore();
});
it("does not retain the five-minute failure cooldown in the isolated worker", async () => {
  vi.resetModules();
  let calls = 0;
  vi.doMock("node:child_process", async () => {
    const actual = await vi.importActual<any>("node:child_process");
    return {
      ...actual,
      fork: () => {
        const child = new EventEmitter() as any;
        child.unref = () => {};
        child.channel = { unref() {} };
        child.send = ({ id }: any) =>
          queueMicrotask(() => {
            calls++;
            child.emit(
              "message",
              calls === 1
                ? {
                    id,
                    error:
                      "Extra install failed; run npm install --prefix managed/node-extras @xenova/transformers@2.17.2",
                  }
                : { id, vectors: [[1, 0]] }
            );
          });
        return child;
      },
    };
  });
  const { neuralVectors } = await import("../src/search/neural.js");
  await expect(neuralVectors(["text"])).rejects.toThrow(/Extra install failed/);
  await expect(neuralVectors(["text"])).resolves.toEqual([[1, 0]]);
  expect(calls).toBe(2);
});
it("resolves an installed managed extra instead of an older bundled copy", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vesper-extra-resolve-"));
  const moduleDir = path.join(
    root,
    "node-extras",
    "node_modules",
    "@xenova",
    "transformers"
  );
  fs.mkdirSync(moduleDir, { recursive: true });
  fs.writeFileSync(
    path.join(moduleDir, "package.json"),
    JSON.stringify({
      name: "@xenova/transformers",
      type: "module",
      main: "index.js",
    })
  );
  fs.writeFileSync(
    path.join(moduleDir, "index.js"),
    'export const managedSentinel="managed-ready";'
  );
  const result = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      'import {optionalImport} from "./build/utils/node-extras.js"; console.log((await optionalImport("@xenova/transformers")).managedSentinel)',
    ],
    { encoding: "utf8", env: { ...process.env, VESPER_DATA_ROOT: root } }
  );
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout.trim()).toBe("managed-ready");
});
