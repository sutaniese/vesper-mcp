import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { probe } from "./probe.js";
import { dataRoot } from "./storage.js";
const require = createRequire(import.meta.url);
export async function repairClients(
  json = false,
  entry = fileURLToPath(new URL("../index.js", import.meta.url))
) {
  const verified = await probe(entry);
  if (verified.tools !== 8)
    throw new Error(
      "Current server verification failed; no client configs changed."
    );
  const config = require("../../scripts/client-config.cjs"),
    home = process.env.VESPER_CONFIG_HOME || os.homedir();
  const reports: any[] = [];
  for (const client of config.clients(home)) {
    try {
      const current = config.readClient(client);
      if (
        current?.env &&
        (typeof current.env !== "object" || Array.isArray(current.env))
      )
        throw new Error("Invalid Vesper environment; file left unchanged.");
      const target = {
        command: process.execPath,
        args: [path.resolve(entry)],
        env: { VESPER_DATA_ROOT: dataRoot(), ...current?.env },
      };
      const report = config.writeClient(client, target);
      reports.push(report);
      if (!json)
        console.log(
          `Repointed ${client.name}: ${client.path}${report.backup ? ` (backup: ${report.backup})` : ""}`
        );
    } catch (error: any) {
      reports.push({
        client: client.name,
        path: client.path,
        status: "failed",
        error: error.message,
      });
      if (!json) console.error(`${client.name}: ${error.message}`);
    }
  }
  const report = {
    status: reports.some((r) => r.status === "failed")
      ? "partial"
      : "succeeded",
    exit_code: reports.some((r) => r.status === "failed") ? 1 : 0,
    server_entry: entry,
    server_version: verified.version,
    clients: reports,
  };
  if (json) console.log(JSON.stringify(report));
  else
    console.log(
      `Repair ${report.status}: clients now use ${entry}. No server installation was performed.`
    );
  return report;
}
