# Changelog

## Server 1.7.3 / setup 3.4.3

- Bound neural search to 60 BM25 candidates, short metadata and 256 tokenizer tokens; persist query/document vectors by SHA1 of model/settings + text.
- Enforce a total 20-second neural budget (`VESPER_EMBEDDING_BUDGET_MS`), shorten it after slow retrieval, and fall back immediately with one actionable warning. Report backend, stage timing and cache statistics; stop Windows workers asynchronously.
- Expand HF recall with reviews/language and task-ID/tag searches; retain same-name copy collapse and task/language boosts.
- Retry Scholar 429 twice with exponential backoff/Retry-After, persist five-minute query/key-isolated results and rate-limit cooldowns.
- Diagnose clients pointing at another install by path. Add `vespermcp setup --repair` to verify and repoint all clients to the running server, backing up valid files and preserving malformed files. Setup pins 1.7.3.

## Server 1.7.2 / setup 3.4.2

- Cap anonymous Zenodo search size at 25.
- Text workers intercept the unused sharp image import; isolated text extras skip install scripts while retaining prebuilt ONNX, avoiding the Node 24/Windows sharp binary failure.
- Widen HF candidate recall with downloads-sorted keywords/task/language tags, collapse compatible same-name copies by downloads, and prioritize exact names/task IDs.
- OpenML exact-name misses use cached active-catalog fragment matching; 412/372 remains empty.
- Remove unrelated global-index fallback for live Scholar searches; preserve the query and filter topic matches in title/abstract.
- Require confirmation/budget for large Zenodo/CKAN transfers, enforce streaming byte limits, and choose one preferred CKAN data format.
- Report only set environment names in keys set; validate client configs against the running/global entry rather than stale installation paths. Setup pins 1.7.2.

## Server 1.7.1 / setup 3.4.1

- Added a package-versioned User-Agent to source metadata and download requests; OpenML treats 412/372 as no results and searches significant query words.
- Fixed PowerShell 5.1 FILETIME ambiguity; added a native Windows Credential Manager/cmdkey regression test and explicit plaintext fallback path reporting.
- Replaced default data.gov with European hub search; per-portal deadlines retain successful results. Dryad download authorization errors now give a record URL and local-file workflow.
- Embedding failures include the install/download cause and fix once per session; next searches retry managed extras without the stale five-minute cooldown.
- Boosted sentiment task/language matches, penalized unannotated Kaggle/GitHub matches, filtered unrelated chest image results, and fixed hyphenated words being interpreted as negative terms.
- Added short Semantic Scholar 429 retries/key guidance without downgrading unrelated sources.
- Enqueue status is queued; Figshare titles/filenames are readable; prepare stages raw files separately and writes config/train,validation,test.parquet. arXiv GitHub links require README paper evidence. Doctor is human-only by default, supports --json, and returns exit code 0 for optional-source failures alone.
- Added focused regressions and a real-API/real-stdio acceptance script; no publication or deployment.

## Server 1.7.0 / setup 3.4.0

- Hybrid BM25/multilingual embeddings, live candidate expansion, HF task/language/modality boosts, explicit offline fallback and 15-query relevance eval. Neural work is lazy, isolated and time bounded.
- Case-insensitive normalized dedup and matching split overlap checks; configurable script ratios ignore URLs/digits/SKUs and report removed examples. Gated HF access is actionable partial output.
- Source interface and parallel, timeout-bounded registry: HF, Kaggle, OpenML, UCI, Zenodo, Figshare, Dryad, arXiv, Semantic Scholar, CKAN/European DCAT, GitHub and BYOK web table extraction. Unified metadata and cross-source deduplication.
- Local keys CLI: OS keychain/private fallback, env overrides, redacted output; source-enabled/key/ping diagnostics in doctor. Kaggle now explicitly requires a provider key.
- HTTP fixtures per source, Windows regression tests and 13-task real-stdio eval. Source smoke and live relevance checks report network/key skips separately. README sources/keys and CONTRIBUTING plugin template added.
- Setup pins server 1.7.0; existing backups, six-client configuration and Codex startup timeout remain.

## Server 1.6.0 / setup 3.3.0

- Local-first, noninteractive setup without account/key requirements. uv or venv/pip progress, exact-version installation, real MCP warm-up, safe backups and six client configurations.
- `vespermcp doctor` checks runtimes, dependencies, disk, provider network, configs and real MCP startup.
- Eight concise primary tools with structured JSON/output schemas; legacy names retained as deprecated compatibility calls.
- Real HF/Kaggle API search and offline index ranking, exact license mapping and null/approximate unknown sizes.
- All HF configs/splits/shards, explicit selection, resumable size-verified downloads and manifests under exports.
- Strict text cleaning and CSV parsing; per-operation reports, real analysis statistics and group-aware stratified splits with overlap checks.
- Responsive persisted jobs, cancellation, subprocess aborts, deadlines and interrupted-job recovery.
- Heavy Node/Python extras are lazy; removed unused website/browser/database/UI dependencies and excluded ad-hoc/test scripts from package files.
- Added unit coverage and a ten-task real-stdio evaluation plus a clean-container verification recipe.

## Server 1.5.4 / setup 3.2.4

Cleaning/split configuration fixes, HF split downloads and metadata corrections, cancellation/timeouts, startup bootstrap, signed sessions and verified billing webhooks. See `docs/release-1.5.4.md` for details.
