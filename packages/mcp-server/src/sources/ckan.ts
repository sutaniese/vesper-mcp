import { BaseSource } from "./base.js";
import { dataset, text, resources } from "./normalize.js";
import type { Dataset, Filters, Resource } from "./types.js";
import { withDeadline } from "../jobs/context.js";
import { endpoint } from "./http.js";
export class CKANSource extends BaseSource {
  id = "ckan";
  title = "CKAN / public data portals";
  rateLimit = { requests: 5, perSeconds: 1 };
  portals() {
    if (process.env.VESPER_CKAN_URLS) {
      let values: any;
      try {
        values = JSON.parse(process.env.VESPER_CKAN_URLS);
      } catch {
        values = process.env.VESPER_CKAN_URLS.split(",");
      }
      if (
        !Array.isArray(values) ||
        !values.every((x) => typeof x === "string" && /^https?:\/\//.test(x))
      )
        throw new Error(
          "VESPER_CKAN_URLS must be a JSON array or comma-separated HTTP(S) portal URLs"
        );
      return [
        ...new Set<string>(values.map((v: string) => v.replace(/\/$/, ""))),
      ];
    }
    return [endpoint("ckan", "https://data.europa.eu")];
  }
  private normalize(base: string, r: any) {
    return dataset(this.id, base + "|" + r.id, {
      title: r.title || r.name,
      description: text(r.notes || r.description),
      license: r.license_id || r.license_title,
      url: r.url || base + "/dataset/" + r.id,
      modality: "tabular",
      tags: (r.tags || []).map((t: any) =>
        typeof t === "string" ? t : t.name
      ),
      resources: resources(r.resources || [], (f) =>
        f.url
          ? {
              url: f.url,
              name:
                f.name || new URL(f.url).pathname.split("/").pop() || "data",
              format: (f.format || "").toLowerCase(),
              bytes: typeof f.size === "number" ? f.size : undefined,
            }
          : null
      ),
    });
  }
  private isEU(base: string) {
    return (
      new URL(base).hostname === "data.europa.eu" ||
      process.env.VESPER_EUROPA_API_URL === base
    );
  }
  private async europaDetails(
    base: string,
    query: string,
    signal?: AbortSignal,
    id?: string
  ) {
    const escaped = query.replace(/["\\]/g, "\\$&");
    if (id && !/^https?:\/\/[^<>\s]+$/.test(id))
      throw new Error("Invalid European dataset URI");
    const sparql = `PREFIX dcat:<http://www.w3.org/ns/dcat#> PREFIX dct:<http://purl.org/dc/terms/> SELECT ?dataset ?title ?description ?access ?format ?license WHERE { ${id ? `VALUES ?dataset { <${id}> }` : "?dataset a dcat:Dataset ."} ?dataset dct:title ?title . OPTIONAL { ?dataset dct:description ?description } OPTIONAL { ?dataset dct:license ?license } OPTIONAL { ?dataset dcat:distribution ?dist . ?dist dcat:accessURL ?access . OPTIONAL { ?dist dct:format ?format } } ${id ? "" : `FILTER(CONTAINS(LCASE(STR(?title)),LCASE("${escaped}")))`} } LIMIT 50`;
    const url = `${process.env.VESPER_EUROPA_SPARQL_URL || base + "/sparql"}?query=${encodeURIComponent(sparql)}&format=application%2Fsparql-results%2Bjson`;
    const r = await this.json(url, { signal });
    const grouped = new Map<string, Dataset>();
    for (const b of r.results?.bindings || []) {
      const uri = b.dataset?.value;
      if (!uri) continue;
      const card =
        grouped.get(uri) ||
        dataset(this.id, base + "|" + uri, {
          title: b.title?.value,
          description: text(b.description?.value),
          license: b.license?.value?.split("/").filter(Boolean).pop(),
          url: uri,
          modality: "tabular",
          resources: [],
          card: { portal_protocol: "DCAT/SPARQL" },
        });
      if (b.access?.value)
        card.resources!.push({
          url: b.access.value,
          name: b.access.value.split("/").pop() || "data",
          format: b.format?.value,
        });
      grouped.set(uri, card);
    }
    return [...grouped.values()];
  }
  private europaCard(base: string, row: any): Dataset {
    const r = row._source || row;
    const localized = (x: any): string =>
      typeof x === "string"
        ? x
        : Array.isArray(x)
          ? localized(x[0])
          : x?.en ||
            (Object.values(x || {}).find(
              (v) => typeof v === "string"
            ) as string) ||
            "";
    const id = String(r.id || row._id || r.identifier || r.resource);
    const distributions = r.distributions || r.distribution || [];
    return dataset(this.id, base + "|" + id, {
      title: localized(r.title),
      description: text(localized(r.description)),
      url:
        r.resource ||
        `https://data.europa.eu/data/datasets/${encodeURIComponent(id)}`,
      license:
        localized(r.license?.id || r.license)
          .split("/")
          .filter(Boolean)
          .pop() || "unknown",
      modality: "tabular",
      resources: resources(distributions, (d: any) => {
        const u =
          d.download_url || d.access_url || d.downloadURL || d.accessURL;
        const url = Array.isArray(u) ? u[0] : u;
        if (typeof url !== "string") return null;
        return {
          url,
          name: localized(d.title) || url.split("/").pop() || "data",
          bytes:
            typeof (d.byte_size ?? d.byteSize ?? d.size) === "number"
              ? (d.byte_size ?? d.byteSize ?? d.size)
              : /^\d+$/.test(String(d.byte_size ?? d.byteSize ?? d.size))
                ? Number(d.byte_size ?? d.byteSize ?? d.size)
                : undefined,
          format: localized(d.format?.id || d.format)
            .split("/")
            .pop()
            ?.toLowerCase(),
        };
      }),
      card: { portal_protocol: "hub-search" },
    });
  }
  private async europaSearch(
    base: string,
    query: string,
    limit: number,
    signal?: AbortSignal
  ) {
    const body = await this.json(
      `${base}/api/hub/search/search?q=${encodeURIComponent(query)}&limit=${limit}`,
      { signal }
    );
    const rows = body.result?.results || body.results;
    if (!Array.isArray(rows))
      throw new Error("European hub search returned an unsupported response");
    return rows.map((r: any) => this.europaCard(base, r));
  }
  async search(query: string, f: Filters) {
    const portals = this.portals();
    const budget = Math.min(
      Number(process.env.VESPER_PORTAL_TIMEOUT_MS) || 3000,
      Math.max(1, (Number(process.env.VESPER_SOURCE_TIMEOUT_MS) || 8000) * 0.75)
    );
    const responses = await Promise.allSettled(
      portals.map((base) =>
        withDeadline(
          async () =>
            this.isEU(base)
              ? this.europaSearch(base, query, f.limit || 20, f.signal)
              : (
                  (
                    await this.json(
                      `${base}/api/3/action/package_search?q=${encodeURIComponent(query)}&rows=${f.limit || 20}`,
                      { signal: f.signal }
                    )
                  ).result?.results || []
                ).map((r: any) => this.normalize(base, r)),
          budget
        )
      )
    );
    const all: Dataset[] = [];
    for (let i = 0; i < responses.length; i++) {
      const r = responses[i];
      if (r.status === "fulfilled") all.push(...r.value);
      else f.onWarning?.(`${portals[i]}: ${r.reason.message}`);
    }
    if (!responses.some((r) => r.status === "fulfilled"))
      throw (responses[0] as PromiseRejectedResult).reason;
    return all;
  }
  async inspect(id: string, o: { signal?: AbortSignal } = {}) {
    const [base, record] = id.includes("|")
      ? id.split("|")
      : [this.portals()[0], id];
    if (!this.portals().includes(base))
      throw new Error("CKAN portal is not in VESPER_CKAN_URLS");
    if (this.isEU(base)) {
      if (!/^https?:\/\//.test(record)) {
        const body = await this.json(
          `${base}/api/hub/search/datasets/${encodeURIComponent(record)}`,
          { signal: o.signal }
        );
        return this.europaCard(base, body.result || body);
      }
      const rows = await this.europaDetails(base, "", o.signal, record);
      if (!rows.length) throw new Error("European dataset not found");
      return rows[0];
    }
    const r = await this.json(
      `${base}/api/3/action/package_show?id=${encodeURIComponent(record)}`,
      { signal: o.signal }
    );
    if (!r.success) throw new Error("CKAN dataset not found");
    return this.normalize(base, r.result);
  }
  protected selectResources(
    resources: Resource[],
    warnings: string[]
  ): Resource[] {
    const format = (r: Resource) => {
      const raw = (r.format || "").toLowerCase().split(/[\/#]/).pop() || "";
      if (["csv", "json", "parquet", "jsonl", "ndjson"].includes(raw))
        return raw === "ndjson" ? "jsonl" : raw;
      const extension = (r.name.match(/\.(csv|jsonl|ndjson|json|parquet)$/i) ||
        new URL(r.url).pathname.match(
          /\.(csv|jsonl|ndjson|json|parquet)$/i
        ))?.[1]?.toLowerCase();
      return extension === "ndjson" ? "jsonl" : extension || raw || "unknown";
    };
    const order = ["csv", "jsonl", "json", "parquet"];
    const preferred = order.find((f) => resources.some((r) => format(r) === f));
    const chosen = preferred
      ? resources.filter((r) => format(r) === preferred)
      : resources.slice(0, 1);
    if (chosen.length < resources.length)
      warnings.push(
        `Selected ${preferred || "one available"} format; skipped ${resources.length - chosen.length} alternate CKAN representation(s).`
      );
    return chosen;
  }
  async ping(signal?: AbortSignal) {
    await this.search("water", { limit: 1, signal });
  }
}
