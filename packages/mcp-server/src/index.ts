#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { server, packageVersion } from "./server.js";
import { listTools } from "./core/catalog.js";
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { withDeadline } from "./jobs/context.js";

let runtime: Promise<typeof import("./runtime.js")> | undefined;
const loadRuntime = () => (runtime ??= import("./runtime.js"));
server.setRequestHandler(ListToolsRequestSchema, async () => listTools());
server.onclose = () => {
  void import("./core/service.js").then((service) => service.shutdown());
};

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  return withDeadline(async () => {
    const service = await import("./core/service.js");
    try {
      return await service.call(
        request.params.name,
        request.params.arguments || {}
      );
    } catch (error: any) {
      if (typeof error.code === "number") throw error;
      const { response, result } = await import("./core/contracts.js");
      return response({
        ...result(),
        status: "failed",
        error: (await import("./config/keys.js")).redact(error.message),
      });
    }
  }, 180_000);
});

export { parseDatasetId } from "./utils/dataset-id.js";

if (
  process.argv[1] &&
  realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])
) {
  const args = process.argv.slice(2);
  if (args.includes("--version")) {
    console.log(packageVersion);
  } else if (args.includes("--probe")) {
    console.log(
      JSON.stringify(await (await import("./core/probe.js")).probe())
    );
  } else if (args[0] === "keys") {
    try {
      await (await import("./config/keys-cli.js")).keysCli(args.slice(1));
    } catch (error: any) {
      console.error(error.message);
      process.exitCode = 1;
    }
  } else if (args.includes("doctor")) {
    const report = await (
      await import("./core/doctor.js")
    ).doctor(args.includes("--offline"), args.includes("--json"));
    process.exitCode = report.exit_code;
  } else if (args.includes("--setup") || args.includes("setup")) {
    if (args.includes("--repair")) {
      const report = await (
        await import("./core/repair.js")
      ).repairClients(args.includes("--json"));
      process.exitCode = report.exit_code;
    } else {
      const value = spawnSync(
        process.execPath,
        [
          fileURLToPath(new URL("../scripts/wizard.cjs", import.meta.url)),
          ...args.filter((a) => a !== "setup" && a !== "--setup"),
        ],
        { stdio: "inherit" }
      );
      process.exitCode = value.status ?? 1;
    }
  } else if (args.includes("--setup-runtime")) {
    const result = spawnSync(
      process.execPath,
      [fileURLToPath(new URL("../scripts/setup-python.cjs", import.meta.url))],
      { stdio: "inherit" }
    );
    process.exitCode = result.status ?? 1;
  } else if (
    args.some((arg) =>
      [
        "fuse",
        "discover",
        "download",
        "export",
        "status",
        "config",
        "configure",
        "--setup",
        "setup",
        "--http",
      ].includes(arg)
    ) ||
    process.env.VESPER_HTTP_PORT?.trim()
  ) {
    await (await loadRuntime()).runMain();
  } else {
    // No database, Python, embedding model, filesystem sync, or dependency installation
    // runs on the initialize/list-tools path.
    for (const signal of ["SIGTERM", "SIGINT"] as const)
      process.once(signal, () => {
        void import("./core/service.js")
          .then((service) => service.shutdown())
          .finally(() => process.exit(0));
      });
    await server.connect(new StdioServerTransport());
    console.error(`Vesper ${packageVersion} MCP server running on stdio`);
  }
}
