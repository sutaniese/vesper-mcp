import { it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { resolve as textResolve } from "../src/search/text-only-loader.js";
const require = createRequire(import.meta.url);
it("loads the real Transformers text module graph with a deliberately broken sharp module", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vesper-text-only-"));
  const packageRoot = path.join(
    root,
    "node_modules",
    "@xenova",
    "transformers"
  );
  fs.mkdirSync(packageRoot, { recursive: true });
  const original = path.dirname(
    require.resolve("@xenova/transformers/package.json")
  );
  fs.cpSync(path.join(original, "src"), path.join(packageRoot, "src"), {
    recursive: true,
  });
  fs.writeFileSync(
    path.join(packageRoot, "package.json"),
    JSON.stringify({
      name: "@xenova/transformers",
      version: "2.17.2",
      type: "module",
      main: "src/transformers.js",
    })
  );
  const poison = path.join(packageRoot, "node_modules", "sharp");
  fs.mkdirSync(poison, { recursive: true });
  fs.writeFileSync(
    path.join(poison, "package.json"),
    JSON.stringify({ name: "sharp", type: "module", main: "index.js" })
  );
  fs.writeFileSync(
    path.join(poison, "index.js"),
    'export default function sharp(){};throw new Error("Cannot find module ../build/Release/sharp-win32-x64.node");'
  );
  for (const name of [
    "onnxruntime-node",
    "onnxruntime-web",
    "@huggingface/jinja",
  ]) {
    let directory = path.dirname(require.resolve(name));
    while (
      !fs.existsSync(path.join(directory, "package.json")) ||
      JSON.parse(fs.readFileSync(path.join(directory, "package.json"), "utf8"))
        .name !== name
    ) {
      const parent = path.dirname(directory);
      if (parent === directory)
        throw new Error("Package root not found: " + name);
      directory = parent;
    }
    const manifest = path.join(directory, "package.json");
    const target = path.join(root, "node_modules", name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.symlinkSync(
      path.dirname(manifest),
      target,
      process.platform === "win32" ? "junction" : "dir"
    );
  }
  const target = pathToFileURL(
    path.join(packageRoot, "src", "transformers.js")
  ).href;
  const loader = pathToFileURL(
    path.resolve("build/search/text-only-loader.js")
  ).href;
  const broken = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", `await import(${JSON.stringify(target)})`],
    { encoding: "utf8", timeout: 15000 }
  );
  expect(broken.status).not.toBe(0);
  expect(broken.stderr).toContain("sharp-win32-x64.node");
  const fixed = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import {register} from 'node:module';register(${JSON.stringify(loader)});const lib=await import(${JSON.stringify(target)});if(typeof lib.pipeline!=='function')throw new Error('missing pipeline');const tensor=new lib.Tensor('float32',new Float32Array([1,2,3]),[1,3]);console.log(JSON.stringify({pipeline_loaded:true,dims:tensor.dims}));`,
    ],
    { encoding: "utf8", timeout: 15000 }
  );
  expect(fixed.status, fixed.stderr).toBe(0);
  expect(JSON.parse(fixed.stdout)).toEqual({
    pipeline_loaded: true,
    dims: [1, 3],
  });
}, 30000);
it("scopes the sharp substitute to Transformers and makes unsupported image operations fail clearly", async () => {
  let calls = 0;
  const next = async () => {
    calls++;
    return { url: "file:///real-sharp.js" };
  };
  const replacement = await textResolve(
    "sharp",
    {
      parentURL:
        "file:///a/node_modules/@xenova/transformers/src/utils/image.js",
    },
    next
  );
  const stub = await import(/* @vite-ignore */ replacement.url);
  expect(() => stub.default()).toThrow(/text-only embedding worker/);
  await textResolve(
    "sharp",
    { parentURL: "file:///a/other-image-tool.js" },
    next
  );
  expect(calls).toBe(1);
});
