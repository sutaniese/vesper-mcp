# Vesper

**Local-first dataset tools for AI coding agents.** Vesper is a [Model Context Protocol](https://modelcontextprotocol.io) (MCP) server that lets Codex, Cursor, Claude, VS Code and Gemini CLI find, inspect, download, analyze, clean and split datasets by calling tools, instead of generating one-off pandas/Polars scripts.

- No account and no API key needed. Public sources work out of the box.
- Eight small tools with typed, structured results and explicit warnings.
- Reproducible data preparation: seeded, stratified, group-aware splits with measured overlap checks.
- Runs on Windows, macOS and Linux.

## Install

You need Node.js 20+ and Python 3.10+. Then run:

```sh
npx -y @vespermcp/setup
```

The setup installs the pinned server version, creates a managed Python environment (uv if available, otherwise venv + pip), installs the core Polars dependency, verifies a real MCP `initialize` + `tools/list`, and adds a local entry to your coding agents (Codex, Cursor, Claude Desktop, Claude Code, VS Code, Gemini CLI). Existing config files are backed up before they are written; malformed files are left untouched. Restart your agent afterwards.

Check an installation any time:

```sh
npx -y -p @vespermcp/mcp-server@1.7.3 vespermcp doctor
```

## Tools

| Tool | What it does |
|---|---|
| `vesper_search` | Search all enabled sources in parallel (or the offline index); ranked cards with license and size info |
| `vesper_inspect` | Dataset card, configs/splits, row counts, columns and samples |
| `vesper_download` | Download all or selected configs/splits with resume and size checks |
| `vesper_analyze` | Missing values, duplicates, class balance, text lengths, language mix, label conflicts |
| `vesper_clean` | Normalize text, drop duplicates/conflicts/empty rows, script/language filters |
| `vesper_split` | Seeded, stratified, group-aware train/validation/test split with overlap verification |
| `vesper_prepare` | Download + clean + split in one call, with a manifest per config |
| `vesper_job` | Status, cancel or list long-running jobs |

Example:

```json
{
  "name": "vesper_prepare",
  "arguments": {
    "dataset": "hf:owner/dataset",
    "operations": ["NormalizeText", "DropEmpty", "DedupNormalized"],
    "text_column": "text",
    "label_column": "label",
    "ratios": [0.8, 0.1, 0.1],
    "stratify_by": "label",
    "seed": 42
  }
}
```

## Sources

Hugging Face, Kaggle, OpenML, UCI, Zenodo, Figshare, Dryad, arXiv, Semantic Scholar, CKAN portals (data.europa.eu by default), GitHub, and an optional web-table source. Missing optional keys return a partial result with the exact command to add the key, never a crash.

## Configuration

Everything works without keys. Optional keys raise limits or unlock more sources. Set them with `vespermcp keys set <provider>` (hidden prompt, stored in the OS keychain when available) or with environment variables:

| Variable | Purpose |
|---|---|
| `HF_TOKEN` / `HUGGINGFACE_TOKEN` | Hugging Face gated or private datasets |
| `KAGGLE_API_TOKEN` or `KAGGLE_USERNAME` + `KAGGLE_KEY` | Kaggle datasets |
| `GITHUB_TOKEN` / `GH_TOKEN` | Higher GitHub API limits |
| `S2_API_KEY` / `SEMANTIC_SCHOLAR_API_KEY` | Semantic Scholar without rate limiting |
| `TAVILY_API_KEY`, `BRAVE_API_KEY`, `EXA_API_KEY`, `FIRECRAWL_API_KEY` | Web source (pick one with `VESPER_WEB_PROVIDER`) |
| `VESPER_DATA_ROOT` | Data directory (default `~/.vesper`) |
| `VESPER_EMBEDDING_BUDGET_MS` | Time budget for neural search ranking (default 20000) |
| `VESPER_EMBEDDINGS=local` | Use only the small offline ranking backend |
| `VESPER_SOURCE_TIMEOUT_MS` | Per-source search deadline |
| `VESPER_CKAN_URLS` | Custom CKAN portals (comma-separated base URLs) |

Keys go straight to the provider you choose. They are never sent to any Vesper service, tool result or log.

## Repository layout

```text
packages/
  mcp-server/   @vespermcp/mcp-server: TypeScript server, Python helpers, tests
  setup/        @vespermcp/setup: one-command installer and client configuration
```

See [packages/mcp-server/README.md](packages/mcp-server/README.md) for the full reference (search ranking, jobs, sources, key handling).

## Develop

```sh
cd packages/mcp-server
npm ci
npm run build
python3 -m venv .venv                                  # Windows: py -3 -m venv .venv
.venv/bin/python -m pip install -r test/requirements.txt   # Windows: .venv\Scripts\python.exe
npm test
```

The test suite uses local fixtures; no API keys or live downloads are needed. See [CONTRIBUTING.md](CONTRIBUTING.md).


## Try it on Glama

The server is listed on [Glama](https://glama.ai/mcp/servers/sutaniese/vesper-mcp). There you can browse its tools, check the quality score, and test it online with [MCP Inspector](https://glama.ai/mcp/inspector).

[![sutaniese/vesper-mcp MCP server](https://glama.ai/mcp/servers/sutaniese/vesper-mcp/badges/score.svg)](https://glama.ai/mcp/servers/sutaniese/vesper-mcp)

## Status

Server 1.7.3 and setup 3.4.3 are published on npm. This repository is the source of those releases. Issues and pull requests are welcome.

## License

[MIT](LICENSE) © 2026 Sultan Yessengeldi
