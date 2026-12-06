import {
  EMBEDDING_MODEL,
  EMBEDDING_TOKEN_LIMIT,
  vectorKey,
} from "./vector-cache.js";
import type { Dataset } from "../sources/types.js";
export const tokens = (text: string) =>
  text
    .replace(/([a-zа-я])([A-ZА-Я])/g, "$1 $2")
    .normalize("NFKC")
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) || [];
const stop = new Set([
  "a",
  "an",
  "the",
  "for",
  "find",
  "dataset",
  "datasets",
  "data",
  "please",
  "with",
  "and",
  "or",
  "of",
  "in",
  "used",
  "using",
]);
const concepts: Record<string, string[]> = {
  sentiment: [
    "sentiment",
    "sentiments",
    "polarity",
    "positive",
    "negative",
    "emotion",
    "тональность",
    "тональности",
    "тональност",
    "сентимент",
    "позитив",
    "негатив",
    "көңіл",
  ],
  review: [
    "review",
    "reviews",
    "rating",
    "ratings",
    "opinion",
    "feedback",
    "отзыв",
    "отзывы",
    "отзывов",
    "оценка",
    "оценки",
    "пікір",
    "пікірлер",
    "шолу",
  ],
  movie: [
    "movie",
    "movies",
    "film",
    "films",
    "cinema",
    "кинопоиск",
    "кино",
    "фильм",
    "фильмов",
    "фильмы",
  ],
  product: [
    "product",
    "products",
    "amazon",
    "shopping",
    "ecommerce",
    "товар",
    "товары",
    "товаров",
    "өнім",
  ],
  russian: [
    "russian",
    "russia",
    "ru",
    "русский",
    "русские",
    "русских",
    "русском",
    "русскоязычные",
    "российский",
  ],
  kazakh: [
    "kazakh",
    "kazakhstan",
    "kk",
    "kaz",
    "қазақ",
    "қазақша",
    "қазақский",
    "казахский",
    "казахские",
    "казахском",
  ],
  english: ["english", "en", "английский"],
  text: ["text", "nlp", "written", "текст", "тексты", "мәтін"],
  audio: [
    "audio",
    "speech",
    "speaker",
    "voice",
    "asr",
    "transcription",
    "spoken",
    "аудио",
    "речь",
    "сөйлеу",
  ],
  image: ["image", "images", "vision", "photo", "pictures", "изображения"],
  classification: [
    "classification",
    "classify",
    "classifier",
    "категория",
    "классификация",
  ],
  question: ["question", "answer", "qa", "answering", "вопрос", "ответ"],
  translation: ["translate", "translation", "parallel", "перевод", "аударма"],
  news: ["news", "topic", "topics", "новости"],
  entities: ["entity", "entities", "ner", "names", "named", "сущности"],
  medical: [
    "medical",
    "medicine",
    "biomedical",
    "clinical",
    "pubmed",
    "медицина",
  ],
  tabular: ["tabular", "iris", "flowers", "flower", "таблица"],
  radiology: [
    "chest",
    "xray",
    "pneumonia",
    "radiograph",
    "radiographs",
    "radiography",
  ],
  wiki: ["wiki", "wikipedia", "encyclopedia"],
};
const termConcept = new Map<string, string>();
for (const [name, words] of Object.entries(concepts))
  for (const word of words) termConcept.set(word, name);
export function terms(query: string) {
  return tokens(query).filter((t) => !stop.has(t));
}
export function queryIntent(query: string) {
  const original = terms(query),
    set = new Set(original.map((t) => termConcept.get(t) || t));
  const languages: string[] = [];
  if (set.has("russian")) languages.push("ru");
  if (set.has("kazakh")) languages.push("kk");
  if (set.has("english")) languages.push("en");
  let task: string | undefined;
  let modality: string | undefined;
  if (set.has("sentiment") || set.has("review")) {
    task = "text-classification";
    modality = "text";
  } else if (set.has("entities")) {
    task = "token-classification";
    modality = "text";
  } else if (set.has("question")) {
    task = "question-answering";
    modality = "text";
  } else if (set.has("translation")) {
    task = "translation";
    modality = "text";
  } else if (set.has("news")) {
    task = "text-classification";
    modality = "text";
  }
  if (set.has("audio")) {
    modality = "audio";
    task = "automatic-speech-recognition";
  }
  if (set.has("image")) {
    modality = "image";
    task = "image-classification";
  }
  if (set.has("tabular")) modality = "tabular";
  return { languages, task, modality, concepts: set, terms: original };
}
const conceptNames = Object.keys(concepts);
/** Local semantic vectors explicitly encode multilingual concepts; no model download or remote text upload. */
export function localEmbedding(text: string): number[] {
  const vector = Array(conceptNames.length).fill(0);
  for (const token of tokens(text)) {
    const c = termConcept.get(token);
    if (c) vector[conceptNames.indexOf(c)]++;
  }
  const norm = Math.sqrt(vector.reduce((s, v) => s + v * v, 0)) || 1;
  return vector.map((v) => v / norm);
}
export function cosine(a: number[], b: number[]) {
  const n = Math.sqrt(
    a.reduce((s, v) => s + v * v, 0) * b.reduce((s, v) => s + v * v, 0)
  );
  return n ? a.reduce((s, v, i) => s + v * (b[i] || 0), 0) / n : 0;
}
const clipped = (value: string, max: number) =>
  Array.from(String(value || "").normalize("NFC"))
    .slice(0, max)
    .join("");
export function embeddingText(d: Dataset) {
  return [
    clipped(d.title, 128),
    clipped(d.id, 128),
    clipped([...(d.tags || [])].sort().join(" "), 160),
    clipped(d.description, 600),
  ]
    .join("\n")
    .split(/\s+/u)
    .filter(Boolean)
    .slice(0, 256)
    .join(" ")
    .slice(0, 1024);
}
function content(d: Dataset) {
  return embeddingText(d);
}
function weightedTokens(d: Dataset) {
  const cardText =
    typeof d.card === "object" && d.card
      ? Object.values(d.card)
          .filter((v): v is string => typeof v === "string")
          .slice(0, 8)
          .map((v) => clipped(v, 256))
          .join(" ")
          .slice(0, 1200)
      : "";
  return [
    ...tokens(d.id + " " + d.title),
    ...tokens(d.id + " " + d.title),
    ...tokens((d.tags || []).join(" ")),
    ...tokens((d.tags || []).join(" ")),
    ...tokens(clipped(d.description, 2000) + " " + cardText),
  ];
}
export function rankHybrid(
  candidates: Dataset[],
  query: string,
  limit: number,
  vectors?: {
    query: number[];
    documents: (number[] | undefined)[];
    backend: string;
  }
) {
  const intent = queryIntent(query);
  const queryTerms = [
    ...new Set(intent.terms.flatMap((t) => [t, termConcept.get(t) || t])),
  ];
  const docs = candidates.map((d) =>
    weightedTokens(d).flatMap((t) => {
      const concept = termConcept.get(t);
      return concept && concept !== t ? [t, concept] : [t];
    })
  );
  const avg =
    docs.reduce((n, d) => n + d.length, 0) / Math.max(1, docs.length) || 1;
  const df = new Map<string, number>();
  for (const doc of docs)
    for (const t of new Set(doc)) df.set(t, (df.get(t) || 0) + 1);
  const lexical = docs.map((doc) =>
    queryTerms.reduce((sum, t) => {
      const tf = doc.filter((x) => x === t).length;
      if (!tf) return sum;
      const freq = df.get(t) || 1;
      return (
        sum +
        (Math.log(1 + (docs.length - freq + 0.5) / (freq + 0.5)) * tf * 2.2) /
          (tf + 1.2 * (0.25 + (0.75 * doc.length) / avg))
      );
    }, 0)
  );
  const max = Math.max(...lexical, 1e-9);
  const qVector = vectors?.query || localEmbedding(query);
  return candidates
    .map((d, i) => {
      const text = content(d).toLowerCase();
      const docVector = vectors?.documents[i];
      const semantic = cosine(
        docVector ? qVector : localEmbedding(query),
        docVector || localEmbedding(text)
      );
      const task = d.task || "unknown";
      const literal = query.normalize("NFC").trim().toLowerCase();
      const leaf = d.id.split("/").pop()!.normalize("NFC").toLowerCase();
      let boost = literal === d.id.toLowerCase() ? 4 : literal === leaf ? 3 : 0;
      if (intent.task) {
        if (
          task === intent.task ||
          d.tags?.includes("task_categories:" + intent.task)
        )
          boost += 0.3;
        else if (task !== "unknown") boost -= 0.3;
      }
      if (intent.modality) {
        if (d.modality === intent.modality) boost += 0.2;
        else if (
          d.modality !== "unknown" &&
          !(intent.modality === "text" && d.modality === "tabular")
        )
          boost -= 0.75;
      }
      if (intent.languages.length) {
        if (d.languages.some((l) => intent.languages.includes(l)))
          boost += 0.28;
        else if (d.languages.length && !d.languages.includes("multilingual"))
          boost -= 0.3;
      }
      if (intent.concepts.has("sentiment")) {
        if (/sentiment|polarity|тональност/.test(text)) boost += 0.24;
        else if (/wiki|medical|clinical|audio|speech/.test(text)) boost -= 0.35;
      }
      const specificSentiment =
        intent.concepts.has("sentiment") || intent.concepts.has("review");
      if (
        specificSentiment &&
        (d.tags || []).some((t) =>
          /task_ids:sentiment-(?:classification|analysis)|^sentiment-(?:classification|analysis)$/.test(
            t
          )
        )
      )
        boost += 0.85;
      const languageMatch = d.languages.some((l) =>
        intent.languages.includes(l)
      );
      if (intent.languages.length && languageMatch) boost += 0.2;
      if (["kaggle", "github"].includes(d.source)) {
        if (intent.languages.length && !languageMatch) boost -= 0.6;
        if (intent.modality && d.modality !== intent.modality) boost -= 0.4;
      }
      const unrelatedImage =
        intent.modality === "image" &&
        intent.concepts.has("radiology") &&
        !/chest|x[\s_-]?ray|pneumonia|radiograph/.test(text);
      const excluded =
        unrelatedImage ||
        [...query.matchAll(/(?:^|\s)-([\p{L}\p{N}_-]+)/gu)].some((m) =>
          text.includes(m[1].toLowerCase())
        );
      const license = d.license.category === "unknown" ? -0.03 : 0.06;
      const size =
        d.rows === null ? 0 : Math.min(0.02, Math.log10(d.rows + 1) / 300);
      const age = Date.now() - Date.parse(d.updated_at || "");
      const recent = Number.isFinite(age)
        ? 0.02 / (1 + Math.max(0, age) / (365 * 86400000))
        : 0;
      const score =
        0.6 * (lexical[i] / max) +
        0.4 * semantic +
        boost +
        license +
        size +
        recent;
      return {
        ...d,
        score,
        score_details: {
          bm25: lexical[i],
          embedding_cosine: semantic,
          intent_boost: boost,
          embedding_backend: docVector ? vectors!.backend : "local-concepts-v1",
        },
        _excluded: excluded,
      };
    })
    .filter(
      (d) =>
        !d._excluded &&
        (queryTerms.length === 0 ||
          d.score_details.bm25 > 0 ||
          d.score_details.embedding_cosine > 0)
    )
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, limit)
    .map(({ _excluded, ...d }) => d);
}
let embeddingWarningShown = false;
export function embeddingBudgetMs() {
  const value = Number(process.env.VESPER_EMBEDDING_BUDGET_MS ?? 20000);
  return Number.isFinite(value) && value >= 0 ? value : 20000;
}
export async function hybridRank(
  candidates: Dataset[],
  query: string,
  limit: number,
  options: { deadline?: number } = {}
) {
  const started = performance.now(),
    mode = process.env.VESPER_EMBEDDINGS || "transformer";
  const warnings: string[] = [];
  if (!["local", "transformer"].includes(mode))
    throw new Error("VESPER_EMBEDDINGS must be transformer or local");
  const base = rankHybrid(
    candidates,
    query,
    Math.max(limit, candidates.length)
  );
  const bm25Ms = performance.now() - started;
  const shortlist = [...base]
    .sort(
      (a, b) => b.score_details.bm25 - a.score_details.bm25 || b.score - a.score
    )
    .slice(0, 60);
  const configured = embeddingBudgetMs();
  const budget = Math.max(
    0,
    Math.min(
      configured,
      options.deadline === undefined
        ? configured
        : options.deadline - performance.now()
    )
  );
  let elapsed = 0,
    timedOut = false,
    stats = {
      cache_hits: 0,
      cache_misses: 0,
      computed_vectors: 0,
      query_cached: false,
    };
  const annotate = (rows: typeof base) =>
    rows.map((row) => ({
      ...row,
      score_details: {
        ...row.score_details,
        bm25_ms: Math.round(bm25Ms),
        embedding_ms: Math.round(elapsed),
        ranking_ms: Math.round(performance.now() - started),
        embedding_budget_ms: Math.round(budget),
        embedding_configured_budget_ms: configured,
        embedding_timed_out: timedOut,
        embedding_candidates: mode === "transformer" ? shortlist.length : 0,
        embedding_model: EMBEDDING_MODEL,
        embedding_token_limit: EMBEDDING_TOKEN_LIMIT,
        embedding_cache: stats,
        ...(row.score_details.embedding_backend === "multilingual-minilm"
          ? { embedding_cache_key: vectorKey(embeddingText(row)) }
          : {}),
      },
    }));
  if (mode === "local" || !base.length)
    return { results: annotate(base.slice(0, limit)), warnings };
  const phaseStart = performance.now(),
    controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = () =>
      Object.assign(
        new Error(
          `Neural ranking timed out after ${Math.round(budget)}ms. Increase VESPER_EMBEDDING_BUDGET_MS (e.g. 40000) to allow more time.`
        ),
        { code: "NEURAL_BUDGET_EXCEEDED" }
      );
    if (budget <= 0) throw timeout();
    const expired = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const error = timeout();
        controller.abort(error);
        reject(error);
      }, budget);
    });
    const work = (async () => {
      const { neuralVectors } = await import("./neural.js");
      return neuralVectors(
        [clipped(query, 1024), ...shortlist.map(embeddingText)],
        {
          budgetMs: budget,
          signal: controller.signal,
          onStats: (value) => {
            stats = { ...value };
          },
        }
      );
    })();
    const all = await Promise.race([work, expired]);
    const docs = new Map(
      shortlist.map((d, i) => [d.source + ":" + d.id, all[i + 1]])
    );
    elapsed = performance.now() - phaseStart;
    return {
      results: annotate(
        rankHybrid(candidates, query, limit, {
          query: all[0],
          documents: candidates.map((d) => docs.get(d.source + ":" + d.id)),
          backend: "multilingual-minilm",
        })
      ),
      warnings,
    };
  } catch (error: any) {
    elapsed = performance.now() - phaseStart;
    timedOut = error.code === "NEURAL_BUDGET_EXCEEDED";
    if (timedOut)
      warnings.push(
        `Neural ranking timed out after ${Math.round(budget)}ms; returned BM25 + local-concept results. Increase VESPER_EMBEDDING_BUDGET_MS (e.g. 40000) to raise the total neural budget.`
      );
    else if (!embeddingWarningShown) {
      warnings.push(
        `Neural embeddings unavailable: ${error.message} Using BM25 + local multilingual concept vectors for this search.`
      );
      embeddingWarningShown = true;
    }
    return { results: annotate(base.slice(0, limit)), warnings };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
