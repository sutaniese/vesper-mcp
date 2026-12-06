import type { Source } from "./types.js";
import { HuggingFaceSource } from "./huggingface.js";
import { KaggleSource } from "./kaggle.js";
import {
  OpenMLSource,
  UCISource,
  ZenodoSource,
  FigshareSource,
  DryadSource,
} from "./catalogs.js";
import { ArxivSource, SemanticScholarSource } from "./papers.js";
import { CKANSource } from "./ckan.js";
import { GitHubSource } from "./github.js";
import { WebSource } from "./web.js";
import { getKey, keyEnv } from "../config/keys.js";
import { missingKey, signup } from "./errors.js";
let custom: Source[] = [];
export function registerSource(source: Source) {
  if (
    !source.id ||
    source.requiredKeys === undefined ||
    source.optionalKeys === undefined ||
    !source.rateLimit
  )
    throw new Error(
      "Source plugins must declare id, requiredKeys, optionalKeys and rateLimit"
    );
  custom = custom.filter((x) => x.id !== source.id);
  custom.push(source);
}
export function allSources(): Source[] {
  const builtin: Source[] = [
    new HuggingFaceSource(),
    new KaggleSource(),
    new OpenMLSource(),
    new UCISource(),
    new ZenodoSource(),
    new FigshareSource(),
    new DryadSource(),
    new ArxivSource(),
    new SemanticScholarSource(),
    new CKANSource(),
    new GitHubSource(),
    new WebSource(),
  ];
  return [
    ...builtin.filter((s) => !custom.some((c) => c.id === s.id)),
    ...custom,
  ];
}
export function sourceById(id: string): Source {
  const normalized =
    id === "hf" ? "huggingface" : id === "s2" ? "semantic-scholar" : id;
  const source = allSources().find((s) => s.id === normalized);
  if (!source)
    throw new Error(
      `Unknown source: ${id}. Enabled/source IDs: ${allSources()
        .map((s) => s.id)
        .join(", ")}`
    );
  return source;
}
export function assertSourceEnabled(source: Source) {
  for (const key of source.requiredKeys)
    if (!getKey(key)) throw missingKey(key, keyEnv[key]);
}
export function sourceStatus(source: Source) {
  const missing = source.requiredKeys.filter((k) => !getKey(k));
  return {
    source: source.id,
    title: source.title,
    enabled: !missing.length,
    requiredKeys: source.requiredKeys,
    optionalKeys: source.optionalKeys,
    missing_keys: missing,
    unlocks: [...source.requiredKeys, ...source.optionalKeys].map(
      (provider) => ({
        provider,
        configured: !!getKey(provider),
        env_vars: keyEnv[provider] || [],
        signup_url: signup[provider],
        command: `vespermcp keys set ${provider === "huggingface" ? "hf" : provider}`,
      })
    ),
    rateLimit: source.rateLimit,
  };
}
