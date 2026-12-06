import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dataRoot, writeJson } from "../core/storage.js";
export const keyEnv: Record<string, string[]> = {
  huggingface: ["HF_TOKEN", "HUGGINGFACE_TOKEN"],
  github: ["GITHUB_TOKEN", "GH_TOKEN"],
  kaggle: ["KAGGLE_API_TOKEN", "KAGGLE_USERNAME", "KAGGLE_KEY"],
  tavily: ["TAVILY_API_KEY"],
  brave: ["BRAVE_API_KEY"],
  exa: ["EXA_API_KEY"],
  firecrawl: ["FIRECRAWL_API_KEY"],
  "semantic-scholar": ["S2_API_KEY", "SEMANTIC_SCHOLAR_API_KEY"],
};
export function providerName(name: string) {
  const value = name.toLowerCase();
  const normalized =
    value === "hf"
      ? "huggingface"
      : value === "s2"
        ? "semantic-scholar"
        : value;
  if (!keyEnv[normalized])
    throw new Error(
      `Unknown key provider: ${name}. Supported: ${Object.keys(keyEnv).join(", ")}`
    );
  return normalized;
}
export interface Keychain {
  get(provider: string): string | undefined;
  set(provider: string, value: string): boolean;
  remove(provider: string): void;
  name: string;
}
function commandExists(command: string) {
  return (process.env.PATH || "")
    .split(path.delimiter)
    .some((dir) => fs.existsSync(path.join(dir, command)));
}
export function macOSKeychain(run: typeof spawnSync = spawnSync): Keychain {
  const execute = (args: string[], input?: string) =>
    run("security", args, {
      input,
      encoding: "utf8",
      timeout: 3000,
      windowsHide: true,
    });
  const quote = (value: string) => '"' + value.replace(/[\\"]/g, "\\$&") + '"';
  const get = (provider: string) => {
    const r = execute([
      "find-generic-password",
      "-s",
      `Vesper/${provider}`,
      "-w",
    ]);
    return r.status === 0 ? String(r.stdout).trim() : undefined;
  };
  return {
    name: "macOS Keychain",
    get,
    set: (provider, value) => {
      // Interactive command input keeps the secret out of process arguments; no shell is invoked.
      const input =
        [
          "add-generic-password",
          "-U",
          "-a",
          quote(os.userInfo().username),
          "-s",
          quote(`Vesper/${provider}`),
          "-w",
          quote(value),
        ].join(" ") + "\n";
      const result = execute(["-q", "-i"], input);
      // The interactive shell may exit successfully after a failed command. Verify storage before selecting this backend.
      return result.status === 0 && get(provider) === value;
    },
    remove: (provider) => {
      execute(["delete-generic-password", "-s", `Vesper/${provider}`]);
    },
  };
}
function systemKeychain(): Keychain | undefined {
  if (process.env.VESPER_KEYCHAIN === "file") return undefined;
  if (process.platform === "darwin") return macOSKeychain();
  if (process.platform === "win32") {
    const run = (action: string, provider: string, value?: string) => {
      const r = spawnSync(
        "powershell.exe",
        [
          "-NoLogo",
          "-NoProfile",
          "-NonInteractive",
          "-File",
          fileURLToPath(
            new URL("../../scripts/windows-keychain.ps1", import.meta.url)
          ),
        ],
        {
          input: JSON.stringify({ action, provider, value }),
          encoding: "utf8",
          timeout: 5000,
          windowsHide: true,
        }
      );
      try {
        return r.status === 0 ? JSON.parse(r.stdout) : null;
      } catch {
        return null;
      }
    };
    return {
      name: "Windows Credential Manager",
      get: (p) => run("get", p)?.value,
      set: (p, v) => !!run("set", p, v)?.ok,
      remove: (p) => {
        run("remove", p);
      },
    };
  }
  if (process.env.DBUS_SESSION_BUS_ADDRESS && commandExists("secret-tool")) {
    const run = (args: string[], input?: string) =>
      spawnSync("secret-tool", args, {
        input,
        encoding: "utf8",
        timeout: 3000,
      });
    return {
      name: "Secret Service",
      get: (p) => {
        const r = run(["lookup", "application", "vesper", "provider", p]);
        return r.status === 0 ? r.stdout.trim() : undefined;
      },
      set: (p, v) =>
        run(
          ["store", "--label=Vesper", "application", "vesper", "provider", p],
          v
        ).status === 0,
      remove: (p) => {
        run(["clear", "application", "vesper", "provider", p]);
      },
    };
  }
  return undefined;
}
const memory = new Map<string, { value: string; expires: number }>();
function protect(file: string, directory = false) {
  fs.chmodSync(file, directory ? 0o700 : 0o600);
  if (process.platform === "win32") {
    const owner = process.env.USERDOMAIN
      ? `${process.env.USERDOMAIN}\\${process.env.USERNAME}`
      : process.env.USERNAME;
    const r = spawnSync(
      "icacls",
      [file, "/inheritance:r", "/grant:r", `${owner}:(F)`],
      { stdio: "ignore", timeout: 5000, windowsHide: true }
    );
    if (r.status !== 0)
      throw new Error(
        "Could not restrict key-file ACL; use the OS keychain or fix permissions."
      );
  }
}
export class KeyStore {
  constructor(
    private root = path.join(dataRoot(), "keys"),
    private chain: Keychain | undefined = systemKeychain()
  ) {}
  private file(provider: string) {
    return path.join(this.root, provider + ".json");
  }
  private index() {
    const file = path.join(this.root, "index.json");
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  }
  get(name: string): string | undefined {
    const provider = providerName(name);
    const env = this.env(provider);
    if (env) return env;
    const id = this.root + ":" + provider;
    const cached = memory.get(id);
    if (cached && cached.expires > Date.now()) return cached.value;
    const storage = this.index()[provider];
    let value: string | undefined;
    if (storage?.backend === "keychain") value = this.chain?.get(provider);
    if (storage?.backend === "file") {
      const file = this.file(provider);
      if (fs.existsSync(file)) {
        if (fs.lstatSync(file).isSymbolicLink())
          throw new Error("Refusing a symlink in the private key store");
        protect(file);
        value = JSON.parse(fs.readFileSync(file, "utf8")).value;
      }
    }
    if (value) memory.set(id, { value, expires: Date.now() + 30000 });
    return value;
  }
  private env(provider: string) {
    if (provider === "kaggle") {
      if (process.env.KAGGLE_API_TOKEN) return process.env.KAGGLE_API_TOKEN;
      if (process.env.KAGGLE_USERNAME && process.env.KAGGLE_KEY)
        return JSON.stringify({
          username: process.env.KAGGLE_USERNAME,
          key: process.env.KAGGLE_KEY,
        });
      return undefined;
    }
    return keyEnv[provider].map((name) => process.env[name]).find(Boolean);
  }
  set(name: string, value: string) {
    const provider = providerName(name);
    value = value.trim();
    if (!value || /[\r\n\x00]/.test(value))
      throw new Error(
        "Key must be a non-empty single-line value or compact JSON."
      );
    if (provider === "kaggle" && value.startsWith("{")) {
      let parsed: any;
      try {
        parsed = JSON.parse(value);
      } catch {
        throw new Error(
          'Kaggle key must be a token or JSON {"username":"...","key":"..."}'
        );
      }
      if (!parsed.username || !parsed.key)
        throw new Error("Kaggle JSON requires username and key");
      value = JSON.stringify({ username: parsed.username, key: parsed.key });
    }
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
    protect(this.root, true);
    let backend = "file";
    try {
      if (this.chain?.set(provider, value)) backend = "keychain";
    } catch {
      /* A broken/unavailable OS keychain falls back to the protected file. */
    }
    if (backend === "file") {
      const file = this.file(provider);
      if (fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink())
        throw new Error("Refusing a symlink in the private key store");
      const temp = file + ".tmp";
      fs.writeFileSync(temp, JSON.stringify({ value }), {
        mode: 0o600,
        flag: "wx",
      });
      protect(temp);
      fs.renameSync(temp, file);
      protect(file);
    } else if (fs.existsSync(this.file(provider)))
      fs.unlinkSync(this.file(provider));
    const index = this.index();
    index[provider] = {
      backend,
      keychain: backend === "keychain" ? this.chain?.name : undefined,
    };
    writeJson(path.join(this.root, "index.json"), index);
    protect(path.join(this.root, "index.json"));
    memory.delete(this.root + ":" + provider);
    return {
      provider,
      backend,
      ...(backend === "file"
        ? { path: this.file(provider), plaintext: true }
        : {}),
      overridden: !!this.env(provider),
    };
  }
  remove(name: string) {
    const provider = providerName(name);
    this.chain?.remove(provider);
    if (fs.existsSync(this.file(provider))) fs.unlinkSync(this.file(provider));
    const index = this.index();
    delete index[provider];
    if (fs.existsSync(this.root)) {
      writeJson(path.join(this.root, "index.json"), index);
      protect(path.join(this.root, "index.json"));
    }
    memory.delete(this.root + ":" + provider);
    return { provider, removed: true, env_override: !!this.env(provider) };
  }
  list() {
    const index = this.index();
    return Object.keys(keyEnv).map((provider) => ({
      provider,
      configured: !!this.get(provider),
      backend: this.env(provider)
        ? "environment"
        : index[provider]?.backend || "none",
      env_vars: keyEnv[provider],
    }));
  }
}
export const getKey = (provider: string) => new KeyStore().get(provider);
export function redact(message: string) {
  let text = message;
  for (const provider of Object.keys(keyEnv)) {
    let value: string | undefined;
    try {
      value = getKey(provider);
    } catch {}
    if (value) {
      text = text.split(value).join("[REDACTED]");
      if (provider === "kaggle" && value.startsWith("{")) {
        try {
          const k = JSON.parse(value);
          text = text.split(k.key).join("[REDACTED]");
        } catch {}
      }
    }
  }
  return text.replace(/(Bearer\s+)[^\s"<>]+/gi, "$1[REDACTED]");
}
