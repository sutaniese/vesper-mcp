# Contributing sources

Sources live in `src/sources/`; `Source` in `types.ts` is the contract. Tools use the registry, so a provider never adds another MCP tool. TypeScript sources, rather than the generated `build/` directory, are the source of truth.

A source declares `id`, `title`, `requiredKeys`, `optionalKeys`, `rateLimit`, and implements `search(query, filters)`, `inspect(id)`, `download(id, splits, dest)` and `ping(signal)`. `BaseSource` supplies key checks, rate-limited HTTP, resumable size-checked file downloads, ARFF/ZIP conversion, row counts and manifests. Override download for multipart APIs or paper resolution. Respect `filters.signal` and download options; HTTP helpers also honor the current job deadline. Never silently ignore split/config selection.

```ts
import {BaseSource} from './base.js';
import {dataset} from './normalize.js';
import type {Filters} from './types.js';

export class ExampleSource extends BaseSource {
  id = 'example';
  title = 'Example catalog';
  requiredKeys: string[] = [];
  optionalKeys: string[] = [];
  rateLimit = {requests: 2, perSeconds: 1};

  async search(query: string, filters: Filters) {
    const body = await this.json(
      `https://api.example.org/datasets?q=${encodeURIComponent(query)}`,
      {signal: filters.signal},
    );
    return body.items.slice(0, filters.limit || 20).map((r: any) => this.card(r));
  }
  private card(r: any) {
    return dataset(this.id, String(r.id), {
      title: r.title, description: r.description,
      license: r.license || 'unknown',
      rows: Number.isSafeInteger(r.num_examples) ? r.num_examples : null,
      task: 'unknown', languages: [], modality: 'tabular', url: r.url,
      resources: r.csv_url ? [{url: r.csv_url, name: 'data.csv', format: 'csv'}] : [],
    });
  }
  async inspect(id: string, options: {signal?: AbortSignal} = {}) {
    return this.card(await this.json(
      `https://api.example.org/datasets/${encodeURIComponent(id)}`,
      {signal: options.signal},
    ));
  }
  async ping(signal?: AbortSignal) {
    await this.json('https://api.example.org/datasets?limit=1', {signal});
  }
}
```

Add the instance to `allSources()` in `registry.ts`, or call `registerSource(new ExampleSource())` before serving requests. Results must use `dataset()` to fill the unified fields: id/source/title/description/task/languages/modality/license/rows/approximate/splits/size/url/requires_key/gated. Rows are exact `num_examples`, never size-category estimates. Unknown counts stay null; unknown licenses stay unknown. Attach resource URLs only when resolved from provider metadata. Do not fabricate downloadable datasets from paper titles; return related links and an actionable partial result when resolution is unavailable.

For a new key provider, add its environment-variable mapping in `src/config/keys.ts` and signup URL in `src/sources/errors.ts`, then declare its provider ID in requiredKeys/optionalKeys. Use `getKey(provider)` for authentication to the provider's own API. Keys never belong in URLs, cards, manifests, subprocess arguments or logs. `SourceProblem`/`missingKey` carry setup instructions; HF authorization failures use `gated()`.

The web source supports Tavily, Brave, Exa and Firecrawl. Additional implementations can call `registerWebProvider({id, search, extract}, keyProvider)`, where search returns URL/title/description and extract returns HTML. The source retains CSV table extraction and mandatory unknown-license warnings. The key provider must be registered in the local key mapping. Select with `VESPER_WEB_PROVIDER`.

Add HTTP fixtures for search, inspect, file download, key/error behavior and exact metadata. Extend `scripts/source-fixture.mjs` and `test/sources-170.test.ts`. Fixtures must reflect documented API paths and response envelopes, including errors. UCI's API contract is also documented by its official [ucimlrepo client](https://github.com/uci-ml-repo/ucimlrepo/blob/main/src/ucimlrepo/fetch.py). Never treat fixture success as live API certification.

Run `npm run build`, `npm test`, `npm run eval`, `npm run search-eval`, and `npm run smoke:sources -- <source>`. Live smoke tests explicitly skip inaccessible networks and missing keys. `node scripts/search-eval.mjs --live` records live relevance separately. Build and pack locally; publication and deployment are separate, explicitly authorized release actions.
