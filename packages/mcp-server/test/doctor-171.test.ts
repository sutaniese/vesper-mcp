import { it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { sourceFixture } from "../scripts/source-fixture.mjs";
import { testPython } from "./python.js";
const require = createRequire(import.meta.url);
it("doctor prints human output by default, JSON only with --json, and exits 0 for optional failures", async () => {
  const provider = await sourceFixture(testPython);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vesper-doctor-171-"));
  const entry = path.resolve("build/index.js");
  const env = {
    ...(process.env as Record<string, string>),
    ...provider.env,
    VESPER_DATA_ROOT: root,
    VESPER_CONFIG_HOME: path.join(root, "clients"),
    VESPER_PYTHON: testPython,
    VESPER_SEMANTIC_SCHOLAR_API_URL: provider.base + "/error/s2",
  };
  const common = require("../scripts/runtime-common.cjs");
  const managed = path.join(
    root,
    ".venv",
    process.platform === "win32" ? "Scripts" : "bin",
    process.platform === "win32" ? "python.exe" : "python"
  );
  fs.mkdirSync(path.dirname(managed), { recursive: true });
  fs.writeFileSync(managed, "");
  fs.writeFileSync(
    path.join(root, "install.json"),
    JSON.stringify({ server_entry: path.join(root, "stale-managed-entry.js") })
  );
  const config = require("../scripts/client-config.cjs");
  for (const client of config.clients(env.VESPER_CONFIG_HOME))
    config.writeClient(client, { command: process.execPath, args: [entry] });
  const run = (args: string[]) =>
    new Promise<{ stdout: string; code: number | null }>((resolve, reject) => {
      const child = spawn(process.execPath, [entry, "doctor", ...args], {
        env,
      });
      let stdout = "",
        stderr = "";
      child.stdout.on("data", (d) => (stdout += d));
      child.stderr.on("data", (d) => (stderr += d));
      child.on("error", reject);
      child.on("close", (code) => resolve({ stdout, code }));
    });
  try {
    const human = await run([]);
    expect(human.code).toBe(0);
    expect(human.stdout).toContain("data.gov removed from defaults");
    expect(human.stdout).toContain("core checks OK");
    expect(
      human.stdout.split("\n").some((line) => line.trim().startsWith("{"))
    ).toBe(false);
    const machine = await run(["--json"]);
    expect(machine.code).toBe(0);
    const report = JSON.parse(machine.stdout);
    expect(report.exit_code).toBe(0);
    expect(report.status).toBe("partial");
    expect(
      report.sources.find((s: any) => s.source === "semantic-scholar").ping
    ).toBe("partial");
    expect(report.sources.find((s: any) => s.source === "ckan").ping).toBe(
      "succeeded"
    );
  } finally {
    await provider.close();
  }
}, 20000);
