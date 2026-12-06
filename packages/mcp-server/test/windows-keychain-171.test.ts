import { it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { randomUUID } from "node:crypto";
it.skipIf(process.platform !== "win32")(
  "Windows PowerShell 5.1 Credential Manager set/get/remove and cmdkey target",
  () => {
    const provider = "vesper-test-" + randomUUID(),
      value = "test-" + randomUUID();
    const script = path.resolve("scripts/windows-keychain.ps1");
    const run = (action: string) => {
      const r = spawnSync(
        "powershell.exe",
        ["-NoLogo", "-NoProfile", "-NonInteractive", "-File", script],
        {
          input: JSON.stringify({
            action,
            provider,
            value: action === "set" ? value : undefined,
          }),
          encoding: "utf8",
          timeout: 20000,
          windowsHide: true,
        }
      );
      expect(r.status, r.stderr).toBe(0);
      return JSON.parse(r.stdout);
    };
    try {
      expect(run("set").ok).toBe(true);
      expect(run("get")).toEqual({ ok: true, value });
      const listed = spawnSync("cmdkey.exe", ["/list"], {
        encoding: "utf8",
        windowsHide: true,
      });
      expect(listed.status).toBe(0);
      expect(listed.stdout).toContain("Vesper/" + provider);
    } finally {
      run("remove");
    }
    expect(run("get").ok).toBe(false);
  },
  65000
);
