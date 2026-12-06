import { createRequire } from "node:module";
import path from "node:path";
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import { getVesperDataRoot } from "./python-runtime.js";
import { jobSignal, assertJobActive } from "../jobs/context.js";
const require = createRequire(import.meta.url);
const versions: Record<string, string> = {
  "better-sqlite3": "12.6.0",
  "@huggingface/hub": "2.7.1",
  "@aws-sdk/client-s3": "3.1017.0",
  "@aws-sdk/credential-providers": "3.1017.0",
  "@xenova/transformers": "2.17.2",
  "pdf-parse": "2.4.5",
};
let installs: Promise<any> = Promise.resolve();
export async function optionalImport<T = any>(
  name: string,
  options: { textOnly?: boolean } = {}
): Promise<T> {
  if (!versions[name])
    throw new Error(`Unsupported optional Node package: ${name}`);
  const sharedRoot = path.join(getVesperDataRoot(), "node-extras");
  const textOnly = name === "@xenova/transformers" && options.textOnly;
  const root = textOnly ? path.join(sharedRoot, "text") : sharedRoot;
  const resolve = () => {
    try {
      for (const directory of textOnly ? [root, sharedRoot] : [root]) {
        try {
          return require.resolve(name, { paths: [directory] });
        } catch {}
      }
      return require.resolve(name);
    } catch {
      return require.resolve(name);
    }
  };
  let location: string;
  try {
    location = resolve();
  } catch {
    const install = async () => {
      try {
        return resolve();
      } catch {
        /* install below */
      }
      assertJobActive();
      fs.mkdirSync(root, { recursive: true });
      const { findNpmCli } = require("../../scripts/runtime-common.cjs");
      console.error(
        `[Vesper] Installing optional Node extra for this tool: ${name}@${versions[name]}`
      );
      await new Promise<void>((resolve, reject) => {
        const child = spawn(
          process.execPath,
          [
            findNpmCli(),
            "install",
            "--prefix",
            root,
            "--no-audit",
            "--no-fund",
            ...(textOnly ? ["--ignore-scripts", "--include=optional"] : []),
            `${name}@${versions[name]}`,
          ],
          {
            signal: jobSignal(),
            timeout: 600000,
            stdio: ["ignore", "pipe", "pipe"],
          }
        );
        child.stdout.on("data", (d) => process.stderr.write(d));
        child.stderr.on("data", (d) => process.stderr.write(d));
        child.on("error", reject);
        child.on("close", (code) =>
          code === 0
            ? resolve()
            : reject(
                new Error(
                  `Optional package installation failed (${name}, ${code})`
                )
              )
        );
      });
      return resolve();
    };
    const pending = installs.then(install, install);
    installs = pending.catch(() => {});
    location = await pending;
  }
  return import(pathToFileURL(location).href) as Promise<T>;
}
