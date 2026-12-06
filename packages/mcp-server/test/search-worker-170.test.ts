import { it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { sourceFixture } from "../scripts/source-fixture.mjs";
import { testPython } from "./python.js";
it("neural first-use work is isolated, time bounded, reports fallback and keeps MCP responsive", async () => {
  const provider = await sourceFixture(testPython);
  const env = {
    ...(process.env as Record<string, string>),
    ...provider.env,
    VESPER_DATA_ROOT: fs.mkdtempSync(path.join(os.tmpdir(), "vesper-neural-")),
    VESPER_EMBEDDINGS: "transformer",
    VESPER_EMBEDDING_BUDGET_MS: "1",
  };
  const client = new Client({ name: "neural-worker-regression", version: "1" });
  let stderr = "";
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.resolve("build/index.js")],
    env,
    stderr: "pipe",
  });
  transport.stderr?.on("data", (d) => {
    stderr += d;
  });
  try {
    const init = Date.now();
    await client.connect(transport);
    expect(Date.now() - init).toBeLessThan(2000);
    const search = client.callTool({
      name: "vesper_search",
      arguments: {
        query: "Kazakh sentiment",
        sources: ["huggingface"],
        limit: 2,
      },
    });
    const status = Date.now();
    await client.callTool({
      name: "vesper_job",
      arguments: { action: "list" },
    });
    expect(Date.now() - status).toBeLessThan(1000);
    const result = await search;
    expect(result.structuredContent).toMatchObject({
      status: "partial",
      data: { embedding_backend: "local-concepts-v1" },
    });
    expect((result.structuredContent!.warnings as string[]).join(" ")).toMatch(
      /Neural ranking timed out/
    );
    const again = await client.callTool({
      name: "vesper_search",
      arguments: {
        query: "Kazakh sentiment",
        sources: ["huggingface"],
        limit: 2,
      },
    });
    expect(
      (again.structuredContent!.warnings as string[]).filter((w) =>
        w.includes("Neural ranking timed out")
      )
    ).toHaveLength(1);
    expect(stderr).not.toContain("fixture-web-key");
  } finally {
    await client.close();
    await provider.close();
  }
}, 15000);
