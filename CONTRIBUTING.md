# Contributing to Vesper

Thanks for helping. Bug reports, source adapters, tests and docs are all welcome.

## Setup

Requirements: Node.js 20+, Python 3.10+.

```sh
git clone https://github.com/sutaniese/vesper-mcp.git
cd vesper-mcp/packages/mcp-server
npm ci
npm run build
python3 -m venv .venv                                      # Windows: py -3 -m venv .venv
.venv/bin/python -m pip install -r test/requirements.txt   # Windows: .venv\Scripts\python.exe -m pip ...
npm test
```

Run commands from `packages/mcp-server` (or `packages/setup` for the installer). The tests use local HTTP fixtures, so no API keys or live network access are required.

## Making a change

1. Open an issue first for anything larger than a small fix.
2. Create a branch, keep the change focused, and add or update a test that proves the behavior.
3. Make sure `npm run build` and `npm test` pass.
4. Open a pull request describing what changed and why.

Please do not include real API keys, tokens, datasets or build output in a commit. Use the `.gitignore` as a guide.

## Adding a data source

Sources live in `packages/mcp-server/src/sources`. A source implements search, inspect and download, declares which keys it needs, and returns explicit warnings instead of throwing on missing metadata. Add HTTP fixtures that mirror the documented API envelope (including error responses) in `scripts/source-fixture.mjs` and tests in `test/sources-170.test.ts`. Fixture success is not live certification; `npm run smoke:sources -- <source>` runs optional live checks.

More detail on the source interface and the web-provider plugin is in [packages/mcp-server/CONTRIBUTING.md](packages/mcp-server/CONTRIBUTING.md).

## Security

Please report vulnerabilities privately; see [SECURITY.md](SECURITY.md).
