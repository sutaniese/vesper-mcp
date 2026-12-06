import { describe, it, expect, vi, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import {
  KeyStore,
  macOSKeychain,
  redact,
  type Keychain,
} from "../src/config/keys.js";
const noKeychain: Keychain = {
  name: "unavailable",
  get: () => undefined,
  set: () => false,
  remove: () => {},
};
const root = () => fs.mkdtempSync(path.join(os.tmpdir(), "vesper-key-test-"));
afterEach(() => vi.unstubAllEnvs());
describe("BYOK local storage", () => {
  it("macOS helper sends secrets on stdin, escapes command input, and verifies storage", () => {
    const calls: any[] = [];
    const secret = 'token with "quotes" and \\slashes';
    let stored = secret;
    const chain = macOSKeychain(((command: any, args: any, options: any) => {
      calls.push({ command, args, input: options.input });
      return {
        status: 0,
        stdout: args[0] === "find-generic-password" ? stored + "\n" : "",
        stderr: "",
      };
    }) as any);
    expect(chain.set("huggingface", secret)).toBe(true);
    expect(JSON.stringify(calls.map((c) => c.args))).not.toContain(secret);
    expect(calls[0].args).toEqual(["-q", "-i"]);
    expect(calls[0].input).toContain(
      '-w "token with \\"quotes\\" and \\\\slashes"'
    );
    stored = "old-key";
    expect(chain.set("huggingface", secret)).toBe(false);
  });

  it("stores fallback keys with private permissions and never includes values in list/set/remove results", () => {
    vi.stubEnv("HF_TOKEN", "");
    vi.stubEnv("HUGGINGFACE_TOKEN", "");
    const dir = root();
    const store = new KeyStore(dir, noKeychain);
    vi.stubEnv("VESPER_KEYCHAIN", "file");
    const saved = store.set("hf", "secret-file-token");
    expect(saved.backend).toBe("file");
    expect(store.get("hf")).toBe("secret-file-token");
    expect(JSON.stringify(store.list())).not.toContain("secret-file-token");
    if (process.platform !== "win32") {
      expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
      expect(fs.statSync(path.join(dir, "huggingface.json")).mode & 0o777).toBe(
        0o600
      );
    }
    expect(store.remove("hf").removed).toBe(true);
    expect(store.get("hf")).toBeUndefined();
  });
  it("prefers the OS keychain when it works; stores no secret in metadata", () => {
    vi.stubEnv("GITHUB_TOKEN", "");
    vi.stubEnv("GH_TOKEN", "");
    const values = new Map<string, string>();
    const chain: Keychain = {
      name: "test keychain",
      get: (p) => values.get(p),
      set: (p, v) => {
        values.set(p, v);
        return true;
      },
      remove: (p) => {
        values.delete(p);
      },
    };
    const dir = root();
    const store = new KeyStore(dir, chain);
    expect(store.set("github", "secret-keychain-token").backend).toBe(
      "keychain"
    );
    expect(store.get("github")).toBe("secret-keychain-token");
    expect(fs.readdirSync(dir)).toEqual(["index.json"]);
    expect(fs.readFileSync(path.join(dir, "index.json"), "utf8")).not.toContain(
      "secret-keychain-token"
    );
    store.remove("github");
    expect(values.size).toBe(0);
  });
  it("env overrides stored keys, including Kaggle username/key and bearer tokens", () => {
    vi.stubEnv("HF_TOKEN", "env-token");
    const store = new KeyStore(root(), noKeychain);
    expect(store.get("hf")).toBe("env-token");
    vi.stubEnv("KAGGLE_USERNAME", "fixture");
    vi.stubEnv("KAGGLE_KEY", "key-value");
    vi.stubEnv("KAGGLE_API_TOKEN", "");
    expect(JSON.parse(store.get("kaggle")!)).toEqual({
      username: "fixture",
      key: "key-value",
    });
    vi.stubEnv("KAGGLE_API_TOKEN", "bearer-token");
    expect(store.get("kaggle")).toBe("bearer-token");
    expect(store.remove("hf").env_override).toBe(true);
  });
  it("rejects unknown providers, malformed credentials and symlinks", () => {
    vi.stubEnv("VESPER_KEYCHAIN", "file");
    const dir = root(),
      store = new KeyStore(dir, noKeychain);
    expect(() => store.set("unknown", "x")).toThrow(/Unknown/);
    expect(() => store.set("hf", "line\nbreak")).toThrow(/single-line/);
    expect(() => store.set("kaggle", '{"key":"x"}')).toThrow(/username/);
    if (process.platform !== "win32") {
      const outside = path.join(root(), "outside");
      fs.writeFileSync(outside, "unchanged");
      fs.symlinkSync(outside, path.join(dir, "huggingface.json"));
      expect(() => store.set("hf", "x")).toThrow(/symlink/);
      expect(fs.readFileSync(outside, "utf8")).toBe("unchanged");
    }
  });
  it("redacts configured environment and locally stored key values", () => {
    vi.stubEnv("VESPER_DATA_ROOT", root());
    vi.stubEnv("VESPER_KEYCHAIN", "file");
    vi.stubEnv("HF_TOKEN", "");
    vi.stubEnv("HUGGINGFACE_TOKEN", "");
    new KeyStore().set("hf", "private-hf-token");
    vi.stubEnv("KAGGLE_API_TOKEN", "");
    vi.stubEnv("KAGGLE_USERNAME", "u");
    vi.stubEnv("KAGGLE_KEY", "private-kaggle-key");
    expect(redact("private-hf-token private-kaggle-key Bearer abc123")).toBe(
      "[REDACTED] [REDACTED] Bearer [REDACTED]"
    );
  });
  it("real CLI reads keys from stdin, lists metadata, and removes them without printing secrets", () => {
    const env = {
      ...process.env,
      VESPER_DATA_ROOT: root(),
      VESPER_KEYCHAIN: "file",
      HF_TOKEN: "",
      HUGGINGFACE_TOKEN: "",
    };
    for (const [args, input] of [
      [["set", "hf"], "private-cli-token\n"],
      [["list"], ""],
      [["remove", "hf"], ""],
    ] as const) {
      const result = spawnSync(
        process.execPath,
        ["build/index.js", "keys", ...args],
        { input, env, encoding: "utf8", timeout: 5000 }
      );
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout + result.stderr).not.toContain("private-cli-token");
    }
    const bad = spawnSync(
      process.execPath,
      ["build/index.js", "keys", "set", "hf", "secret-argv"],
      { env, encoding: "utf8" }
    );
    expect(bad.status).not.toBe(0);
    expect(bad.stdout + bad.stderr).not.toContain("secret-argv");
  });
});
