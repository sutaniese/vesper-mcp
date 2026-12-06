import { it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { testPython } from "./python.js";
const require = createRequire(import.meta.url),
  config = require("../scripts/client-config.cjs"),
  entry = path.resolve("build/index.js");
const run = (args: string[], env: any) =>
  new Promise<{ code: number | null; stdout: string; stderr: string }>(
    (resolve, reject) => {
      const child = spawn(process.execPath, [entry, ...args], { env });
      let stdout = "",
        stderr = "";
      child.stdout.on("data", (d) => (stdout += d));
      child.stderr.on("data", (d) => (stderr += d));
      child.on("error", reject);
      child.on("close", (code) => resolve({ code, stdout, stderr }));
    }
  );
it("doctor distinguishes another managed install and setup --repair safely repoints all clients to the running server", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vesper-repair-173-")),
    home = path.join(root, "clients"),
    old = path.join(
      root,
      "servers",
      "1.7.2",
      "node_modules",
      "@vespermcp",
      "mcp-server",
      "build",
      "index.js"
    );
  const env = {
    ...process.env,
    VESPER_DATA_ROOT: root,
    VESPER_CONFIG_HOME: home,
    APPDATA: path.join(home, "AppData"),
    VESPER_PYTHON: testPython,
    VESPER_EMBEDDINGS: "local",
    VESPER_SERVER_PACKAGE: "intentionally-invalid-must-not-install",
  };
  const clients = config.clients(home, process.platform, env),
    originals = new Map<string, string>();
  for (const client of clients) {
    config.writeClient(client, {
      command: process.execPath,
      args: [old],
      env: { HF_TOKEN: "private-test-sentinel", VESPER_DATA_ROOT: root },
    });
    originals.set(client.path, fs.readFileSync(client.path, "utf8"));
  }
  const before = JSON.parse(
    (await run(["doctor", "--offline", "--json"], env)).stdout
  );
  for (const client of clients) {
    const check = before.checks.find((c: any) => c.name === client.name);
    expect(check.detail).toBe(`points at a different Vesper install (${old})`);
    expect(check.fix).toContain("vespermcp setup --repair");
    expect(check.detail).not.toContain("malformed");
  }
  const fixed = await run(["setup", "--repair", "--json"], env);
  expect(fixed.code, fixed.stderr).toBe(0);
  const report = JSON.parse(fixed.stdout);
  expect(report.server_version).toBe("1.7.3");
  expect(report.clients).toHaveLength(6);
  expect(fixed.stdout).not.toContain("private-test-sentinel");
  for (const client of clients) {
    const value = config.readClient(client);
    expect(value.args).toEqual([entry]);
    expect(value.env.HF_TOKEN).toBe("private-test-sentinel");
    if (client.format === "toml") expect(value.startup_timeout_sec).toBe(180);
    const backup = report.clients.find(
      (r: any) => r.path === client.path
    ).backup;
    expect(fs.readFileSync(backup, "utf8")).toBe(originals.get(client.path));
  }
  expect(fs.existsSync(path.join(root, "servers"))).toBe(false);
  const after = JSON.parse(
    (await run(["doctor", "--offline", "--json"], env)).stdout
  );
  for (const client of clients)
    expect(after.checks.find((c: any) => c.name === client.name).ok).toBe(true);
}, 20000);
it("repair leaves malformed JSON/TOML byte-for-byte unchanged and repairs the other clients", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vesper-repair-invalid-")),
    home = path.join(root, "clients");
  const env = {
    ...process.env,
    VESPER_DATA_ROOT: root,
    VESPER_CONFIG_HOME: home,
    APPDATA: path.join(home, "AppData"),
  };
  const clients = config.clients(home, process.platform, env);
  for (const client of clients.slice(0, 2)) {
    fs.mkdirSync(path.dirname(client.path), { recursive: true });
    fs.writeFileSync(client.path, "this is malformed {{");
  }
  const result = await run(["setup", "--repair", "--json"], env);
  expect(result.code).toBe(1);
  const report = JSON.parse(result.stdout);
  expect(report.status).toBe("partial");
  expect(report.clients.filter((r: any) => r.status === "failed")).toHaveLength(
    2
  );
  for (const client of clients.slice(0, 2)) {
    expect(fs.readFileSync(client.path, "utf8")).toBe("this is malformed {{");
    expect(
      fs
        .readdirSync(path.dirname(client.path))
        .filter((n) => n.includes(".bak"))
    ).toEqual([]);
  }
  for (const client of clients.slice(2))
    expect(config.readClient(client).args).toEqual([entry]);
}, 15000);
