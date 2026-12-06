import { KeyStore, providerName, keyEnv } from "./keys.js";
import readline from "node:readline";
import { Writable } from "node:stream";
export async function keysCli(args: string[]) {
  const [action, name, ...extra] = args;
  if (
    extra.length ||
    !["set", "list", "remove"].includes(action) ||
    (action !== "list" && !name)
  )
    throw new Error(
      "Usage: vespermcp keys set|list|remove <provider> (set reads a hidden prompt or stdin; never pass keys as arguments)"
    );
  const store = new KeyStore();
  if (action === "list") {
    for (const item of store
      .list()
      .filter((k) => !name || k.provider === providerName(name)))
      console.log(JSON.stringify(item));
    return;
  }
  if (action === "remove") {
    console.log(JSON.stringify(store.remove(name)));
    return;
  }
  const provider = providerName(name);
  process.stderr.write(
    provider === "kaggle"
      ? 'Paste Kaggle API token or compact JSON {"username":"...","key":"..."}: '
      : "Paste key (hidden): "
  );
  let value = "";
  if (process.stdin.isTTY) {
    const muted = new Writable({
      write(_chunk, _encoding, callback) {
        callback();
      },
    });
    const rl = readline.createInterface({
      input: process.stdin,
      output: muted,
      terminal: true,
    });
    value = await new Promise<string>((resolve, reject) => {
      rl.once("SIGINT", () => {
        rl.close();
        reject(new Error("Key entry cancelled"));
      });
      rl.question("", (v) => {
        rl.close();
        resolve(v);
      });
    });
    process.stderr.write("\n");
  } else {
    for await (const chunk of process.stdin) value += chunk;
  }
  const saved = store.set(provider, value);
  console.log(JSON.stringify(saved));
  if (saved.backend === "file")
    console.log(
      `Keychain unavailable; fell back to file ${saved.path}. This is plaintext restricted to the current user.`
    );
  console.log(
    `Configured ${provider}. ${keyEnv[provider].some((name) => !!process.env[name]) ? "Environment variables currently set: " + keyEnv[provider].filter((name) => !!process.env[name]).join(", ") + "." : "No environment override is currently set."} Key value is never printed or sent to Vesper servers.`
  );
}
