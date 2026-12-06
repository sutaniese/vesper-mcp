# @vespermcp/setup 3.4.3

```sh
npx -y @vespermcp/setup
```

Windows, macOS and Linux; requires Node.js 20+ and Python 3.10+. No account, API key, prompt or cloud login is required.

Setup installs server **1.7.3** at `~/.vesper/servers/1.7.3`, creates a managed Python venv (uv preferred, venv/pip fallback), installs core Polars with visible progress, and verifies real MCP initialize + tools/list before writing configs. It configures Codex, Cursor, Claude Desktop, Claude Code, VS Code and Gemini CLI with the exact local server path. Codex gets `startup_timeout_sec = 180`.

Existing configs are backed up. Invalid JSON/JSONC or TOML is left unchanged and a fix is printed. Restart your coding agent afterward. Cloud credentials and gated-provider credentials are optional; local tools remain available.

Run `vespermcp doctor` through the entry shown by setup (or `npx -y -p @vespermcp/mcp-server@1.7.3 vespermcp doctor`) to check installation and network access.

For release testing, set `VESPER_SERVER_PACKAGE` to an absolute local server tarball path, then run this setup tarball with npx. `VESPER_DATA_ROOT` and `VESPER_CONFIG_HOME` isolate runtime data and client configs. `--no-config` installs and verifies without client changes. No publish/deploy command is part of setup.

Server 1.7 adds parallel source plugins and local BYOK storage. Public sources and local processing need no key; Kaggle and web search require provider keys. After installation run `vespermcp keys set <provider>` (hidden input) and `vespermcp doctor` for source status, unlock instructions and live pings. No key is sent to Vesper.

Patch 3.4.3 pins server 1.7.3 with a bounded neural shortlist, persistent vector cache, wider HF recall, Scholar retry/cache and client-install diagnostics. Run `vespermcp setup --repair` from the current server installation to back up and repoint all six clients without reinstalling the server. Malformed files are preserved. `vespermcp doctor --json` returns machine-readable diagnostics; the default is a human summary. No publication is performed by setup.
