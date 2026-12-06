import fs from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import os from "node:os";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import {
  resolvePythonCommand,
  getManagedPythonPath,
} from "../utils/python-runtime.js";
import { dataRoot } from "./storage.js";
import { probe } from "./probe.js";
import {
  allSources,
  sourceStatus,
  assertSourceEnabled,
} from "../sources/registry.js";
import { withDeadline } from "../jobs/context.js";
import { redact } from "../config/keys.js";
const require = createRequire(import.meta.url);
export function clientMatchesRunningServer(
  value: any,
  entry = fileURLToPath(new URL("../index.js", import.meta.url))
) {
  const canonical = (file: string) => {
    try {
      file = fs.realpathSync(file);
    } catch {
      file = path.resolve(file);
    }
    return process.platform === "win32" ? file.toLowerCase() : file;
  };
  if (!value || typeof value.command !== "string") return false;
  const args = value.args === undefined ? [] : value.args;
  if (
    !Array.isArray(args) ||
    !args.every(
      (arg: any) => typeof arg === "string" && !arg.includes("@latest")
    )
  )
    return false;
  const target = canonical(entry);
  if (
    (canonical(value.command || "") === canonical(process.execPath) ||
      /^(node|node.exe)$/i.test(value.command || "")) &&
    args.some(
      (arg: string) => !arg.startsWith("-") && canonical(arg) === target
    )
  )
    return true;
  if (
    !/^vespermcp(?:\.(?:cmd|ps1))?$/i.test(
      path.basename(value.command || "")
    ) ||
    args.length
  )
    return false;
  const candidates = path.isAbsolute(value.command)
    ? [value.command]
    : (process.env.PATH || "")
        .split(path.delimiter)
        .flatMap((dir) => [
          path.join(dir, value.command),
          path.join(dir, value.command + ".cmd"),
          path.join(dir, value.command + ".ps1"),
        ]);
  const file = candidates.find((file) => {
    try {
      return fs.statSync(file).isFile();
    } catch {
      return false;
    }
  });
  if (!file) return false;
  return (() => {
    try {
      if (!fs.existsSync(file)) return false;
      if (canonical(file) === target) return true;
      if (/\.(cmd|ps1)$/i.test(file)) {
        const expected = path.join(
          path.dirname(file),
          "node_modules",
          "@vespermcp",
          "mcp-server",
          "build",
          "index.js"
        );
        return (
          canonical(expected) === target &&
          fs
            .readFileSync(file, "utf8")
            .replace(/\\/g, "/")
            .includes("node_modules/@vespermcp/mcp-server/build/index.js")
        );
      }
      return false;
    } catch {
      return false;
    }
  })();
}
export async function doctor(offline = false, json = false) {
  const checks: Array<{
    name: string;
    ok: boolean;
    detail: string;
    fix?: string;
    essential?: boolean;
  }> = [];
  const check = (
    name: string,
    ok: boolean,
    detail: string,
    fix?: string,
    essential = true
  ) => checks.push({ name, ok, detail, essential, ...(!ok ? { fix } : {}) });
  check(
    "Node",
    Number(process.versions.node.split(".")[0]) >= 20,
    process.version,
    "Install Node.js 20+ and rerun setup."
  );
  let command: string | undefined;
  try {
    command = resolvePythonCommand();
    const value = spawnSync(command, ["--version"], {
      encoding: "utf8",
      timeout: 5000,
    });
    check(
      "Python",
      value.status === 0,
      (value.stdout || value.stderr).trim(),
      "Install Python 3.10+ and rerun setup."
    );
  } catch (error: any) {
    check(
      "Python",
      false,
      error.message,
      "Install Python 3.10+ and rerun setup."
    );
  }
  check(
    "Managed venv",
    fs.existsSync(getManagedPythonPath()),
    getManagedPythonPath(),
    "Run npx -y @vespermcp/setup to create the managed venv."
  );
  if (command) {
    const value = spawnSync(
      command,
      ["-c", "import polars;print(polars.__version__)"],
      { encoding: "utf8", timeout: 5000 }
    );
    check(
      "Core dependencies",
      value.status === 0 && value.stdout.trim() === "1.2.1",
      value.stdout.trim() || "Polars not importable",
      "Rerun setup; it installs Polars using uv or pip."
    );
  }
  try {
    const location = fs.existsSync(dataRoot()) ? dataRoot() : os.homedir();
    const disk = fs.statfsSync(location);
    const free = Number(disk.bavail) * Number(disk.bsize);
    check(
      "Disk space",
      free >= 512 * 1024 * 1024,
      `${Math.round(free / 1024 / 1024)} MiB free`,
      "Free at least 512 MiB; larger datasets need more."
    );
  } catch (error: any) {
    check(
      "Disk space",
      false,
      error.message,
      "Check permissions on your home directory."
    );
  }
  const sources = await Promise.all(
    allSources().map(async (source) => {
      const status = sourceStatus(source);
      if (!status.enabled) return { ...status, ping: "skipped_missing_key" };
      if (offline) return { ...status, ping: "skipped_offline" };
      try {
        await withDeadline(
          () => source.ping(),
          Number(process.env.VESPER_SOURCE_TIMEOUT_MS) || 8000
        );
        check(source.title, true, "API reachable", undefined, false);
        return { ...status, ping: "succeeded" };
      } catch (error: any) {
        const message = redact(error.message);
        check(
          source.title,
          false,
          message,
          "Check network/rate limits; source key options are listed below.",
          false
        );
        return { ...status, ping: "partial", error: message };
      }
    })
  );
  if (!json)
    for (const source of sources)
      console.log(
        `SOURCE ${source.source}: ${source.enabled ? "enabled" : "disabled"}; ping=${source.ping}; keys: ${source.unlocks.map((k) => `${k.provider} ${k.configured ? "configured" : "not configured"} (${k.env_vars.join("/")}); ${k.command}`).join(", ") || "none required"}`
      );
  const config = require("../../scripts/client-config.cjs");
  const home = process.env.VESPER_CONFIG_HOME || os.homedir();
  for (const client of config.clients(home)) {
    if (!fs.existsSync(client.path)) {
      check(
        client.name,
        false,
        "No client config",
        "Run vespermcp setup --repair to configure this client for the current install."
      );
      continue;
    }
    try {
      const value = config.readClient(client);
      const matches = clientMatchesRunningServer(value),
        timeoutOK =
          client.format !== "toml" || value?.startup_timeout_sec === 180;
      const target =
        value?.args?.find((arg: string) => /index\.js$/i.test(arg)) ||
        value?.args?.find((arg: string) =>
          arg.includes("@vespermcp/mcp-server")
        ) ||
        value?.command ||
        "no entry";
      const detail = !value
        ? "Vesper MCP entry missing"
        : !matches
          ? `points at a different Vesper install (${target})`
          : !timeoutOK
            ? "startup_timeout_sec must be 180"
            : client.path;
      check(
        client.name,
        !!value && matches && timeoutOK,
        detail,
        `Run vespermcp setup --repair to repoint all clients to the current install; existing configurations are backed up.`
      );
    } catch (error: any) {
      check(
        client.name,
        false,
        error.message,
        `Fix ${client.path}; setup will never overwrite a file that fails to parse.`
      );
    }
  }
  let mcp: any;
  try {
    mcp = await probe();
    check(
      "MCP initialize/tools/list",
      mcp.initialize_ms < 2000 && mcp.tools === 8,
      `${mcp.initialize_ms}ms, ${mcp.tools} tools`,
      "Rerun setup; inspect errors with vespermcp --probe."
    );
  } catch (error: any) {
    check(
      "MCP initialize/tools/list",
      false,
      error.message,
      "Rerun setup and check Node/Python paths."
    );
  }
  const report = {
    sources,
    notes: [
      "data.gov removed from defaults: catalog.data.gov CKAN endpoint returns 404; configure an alternative portal explicitly.",
    ],
    exit_code: checks.filter((c) => c.essential).every((c) => c.ok) ? 0 : 1,
    status: checks.every((c) => c.ok) ? "succeeded" : "partial",
    checks,
    mcp,
    offline,
  };
  if (!json)
    for (const c of checks)
      console.log(
        `${c.ok ? "OK" : c.essential ? "FIX" : "OPTIONAL"} ${c.name}: ${c.detail}${c.fix ? `\n  ${c.fix}` : ""}`
      );
  if (json) console.log(JSON.stringify(report));
  else {
    for (const note of report.notes) console.log(note);
    console.log(
      `Doctor: ${report.exit_code === 0 ? "core checks OK" : "core checks need fixes"}; ${sources.filter((s) => s.ping === "partial").length} optional source(s) partial.`
    );
  }
  return report;
}
