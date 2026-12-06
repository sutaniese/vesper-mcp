import fs from "node:fs";
import path from "node:path";
import { fixture as baseFixture } from "./eval-fixture.mjs";
export const searchCatalog = [
  {
    id: "mteb/RuReviewsClassification",
    description: "Russian product reviews sentiment polarity classification",
    languages: ["ru"],
    task: "text-classification",
    tags: ["sentiment", "reviews"],
    expected: true,
  },
  {
    id: "issai/kazsandra",
    description:
      "Kazakh review sentiment dataset with positive and negative labels",
    languages: ["kk"],
    task: "text-classification",
    tags: ["sentiment", "reviews"],
    gated: true,
    expected: true,
  },
  {
    id: "blinoff/kinopoisk",
    description: "Russian movie film reviews sentiment polarity",
    languages: ["ru"],
    task: "text-classification",
    tags: ["sentiment", "movies"],
    expected: true,
  },
  {
    id: "stanfordnlp/imdb",
    description: "English movie reviews sentiment classification",
    languages: ["en"],
    task: "text-classification",
    tags: ["sentiment", "reviews", "movies"],
    expected: true,
  },
  {
    id: "stanfordnlp/sst2",
    description: "Short English sentences with binary sentiment polarity",
    languages: ["en"],
    task: "text-classification",
    tags: ["sentiment", "sentences"],
    expected: true,
  },
  {
    id: "mteb/amazon_reviews_multi",
    description: "Multilingual product review ratings sentiment classification",
    languages: ["multilingual", "ru", "en"],
    task: "text-classification",
    tags: ["reviews", "sentiment", "products"],
    expected: true,
  },
  {
    id: "fancyzhx/ag_news",
    description: "English news topic classification into categories",
    languages: ["en"],
    task: "text-classification",
    tags: ["news", "topics"],
    expected: true,
  },
  {
    id: "eriktks/conll2003",
    description: "English named entities recognition token classification",
    languages: ["en"],
    task: "token-classification",
    tags: ["ner", "entities"],
    expected: true,
  },
  {
    id: "rajpurkar/squad",
    description: "English question answering reading comprehension",
    languages: ["en"],
    task: "question-answering",
    tags: ["qa"],
    expected: true,
  },
  {
    id: "Helsinki-NLP/opus-100",
    description:
      "Multilingual parallel text translation corpus including Russian and English",
    languages: ["ru", "en", "multilingual"],
    task: "translation",
    tags: ["parallel", "translation"],
    expected: true,
  },
  {
    id: "qiaojin/PubMedQA",
    description: "Biomedical medical research question answering abstracts",
    languages: ["en"],
    task: "question-answering",
    tags: ["medical", "qa"],
    expected: true,
  },
  {
    id: "mozilla-foundation/common_voice_17_0",
    description:
      "Multilingual spoken audio transcription including Kazakh speech",
    languages: ["kk", "ru", "multilingual"],
    task: "automatic-speech-recognition",
    tags: ["audio", "speech"],
    expected: true,
  },
  {
    id: "distractor/russian-kazakh-audio",
    description: "Russian Kazakh voices and speech reviews audio corpus",
    languages: ["ru", "kk"],
    task: "automatic-speech-recognition",
    tags: ["audio", "speech"],
  },
  {
    id: "distractor/russian-wikipedia",
    description: "Russian and Kazakh wiki text pages",
    languages: ["ru", "kk"],
    task: "text-generation",
    tags: ["wiki"],
  },
  {
    id: "distractor/clinical-classification",
    description: "Russian medical text classification and clinical reviews",
    languages: ["ru"],
    task: "text-classification",
    tags: ["medical"],
  },
];
export const searchCases = [
  {
    query: "Russian/Kazakh review sentiment",
    expected: ["mteb/RuReviewsClassification", "issai/kazsandra"],
  },
  {
    query: "Russian product review polarity",
    expected: ["mteb/RuReviewsClassification"],
  },
  { query: "Kazakh sentiment reviews", expected: ["issai/kazsandra"] },
  { query: "Russian movie review sentiment", expected: ["blinoff/kinopoisk"] },
  { query: "English movie reviews sentiment", expected: ["stanfordnlp/imdb"] },
  { query: "short English sentence sentiment", expected: ["stanfordnlp/sst2"] },
  {
    query: "multilingual product review ratings",
    expected: ["mteb/amazon_reviews_multi"],
  },
  {
    query: "English news topic classification",
    expected: ["fancyzhx/ag_news"],
  },
  {
    query: "English named entity recognition",
    expected: ["eriktks/conll2003"],
  },
  {
    query: "English reading comprehension question answering",
    expected: ["rajpurkar/squad"],
  },
  {
    query: "Russian English parallel translation text",
    expected: ["Helsinki-NLP/opus-100"],
  },
  {
    query: "қазақша пікір sentiment classification",
    expected: ["issai/kazsandra"],
  },
  {
    query: "biomedical medical question answering",
    expected: ["qiaojin/PubMedQA"],
  },
  {
    query: "Kazakh audio speech transcription",
    expected: ["mozilla-foundation/common_voice_17_0"],
  },
  { query: "iris flower tabular classification", expected: ["61"] },
];
export async function sourceFixture(python, { searchEval = false } = {}) {
  const result = await baseFixture(python, {
    handle(req, res, c) {
      const url = new URL(req.url, "http://localhost"),
        p = url.pathname;
      const json = (value, status = 200) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(value));
        return true;
      };
      if (p.startsWith("/error/"))
        return json({ error: "provider unavailable" }, 503);
      const csv =
        "text,label,language\nСәлем,1,kk\nЖаман,0,kk\nТаза пікір,1,kk\n";
      if (searchEval && p === "/api/datasets")
        return json(
          searchCatalog.map((r) => ({
            ...r,
            tags: [
              ...r.tags,
              ...r.languages.map((l) => "language:" + l),
              "task_categories:" + r.task,
              "license:mit",
            ],
            cardData: {
              license: "mit",
              language: r.languages,
              dataset_info: { splits: [{ name: "train", num_examples: 100 }] },
            },
            lastModified: "2026-12-01",
          }))
        );
      if (
        p === "/parquet" &&
        url.searchParams.get("dataset") === "issai/kazsandra"
      )
        return json({ error: "gated" }, 401);
      if (p === "/api/datasets/issai/kazsandra")
        return json({ error: "gated" }, 401);
      if (p.startsWith("/data/")) {
        res.writeHead(200, { "content-type": "application/octet-stream" });
        res.end(
          p.endsWith(".arff")
            ? "@relation iris\n@attribute feature numeric\n@attribute label {0,1}\n@data\n1,0\n2,1\n3,0\n"
            : csv
        );
        return true;
      }
      if (p === "/page") {
        res.writeHead(200, { "content-type": "text/html" });
        res.end(
          "<html><table><tr><th>text</th><th>label</th></tr><tr><td>Жақсы</td><td>1</td></tr><tr><td>Жаман</td><td>0</td></tr></table></html>"
        );
        return true;
      }
      if (p.startsWith("/openml/data/list"))
        return json({
          data: {
            dataset: [
              {
                did: 61,
                name: "iris",
                description: "Iris flower tabular classification",
                NumberOfInstances: 3,
                NumberOfClasses: 2,
                licence: "CC0-1.0",
              },
            ],
          },
        });
      if (p === "/openml/data/61")
        return json({
          data_set_description: {
            id: 61,
            name: "iris",
            description: "Iris flower classification",
            url: c.base + "/data/iris.arff",
            licence: "CC0-1.0",
            qualities: [
              { name: "NumberOfInstances", value: 3 },
              { name: "NumberOfClasses", value: 2 },
            ],
          },
        });
      if (p === "/uci/datasets/list")
        return json({
          status: 200,
          data: [
            {
              id: 53,
              name: "UCI reviews",
              abstract: "Kazakh review sentiment text",
              num_instances: 3,
              license: "CC-BY-4.0",
            },
          ],
        });
      if (p === "/uci/dataset")
        return json({
          data: {
            id: 53,
            name: "UCI reviews",
            abstract: "Kazakh sentiment reviews",
            num_instances: 3,
            license: "CC-BY-4.0",
            data_url: c.base + "/data/uci.csv",
          },
        });
      const zenodo = {
        id: 123,
        metadata: {
          title: "Zenodo review sentiment",
          description: "Kazakh sentiment reviews",
          license: { id: "cc-by-4.0" },
          keywords: ["sentiment"],
        },
        links: { html: "https://zenodo.org/records/123" },
        files: [
          {
            key: "reviews.csv",
            links: { self: c.base + "/data/zenodo.csv" },
            size: Buffer.byteLength(csv),
          },
        ],
      };
      if (p === "/zenodo/records") return json({ hits: { hits: [zenodo] } });
      if (p === "/zenodo/records/123") return json(zenodo);
      const fig = {
        id: 456,
        title: "Figshare reviews",
        description: "Kazakh sentiment data",
        license: { name: "CC-BY-4.0" },
        url_public_html: "https://figshare.com/articles/dataset/reviews/456",
        files: [
          {
            name: "reviews.csv",
            download_url: c.base + "/data/figshare.csv",
            size: Buffer.byteLength(csv),
          },
        ],
      };
      if (p === "/figshare/articles/search" || p === "/figshare/articles")
        return json([fig]);
      if (p === "/figshare/articles/456") return json(fig);
      const dry = {
        identifier: "10.5061/dryad.example",
        title: "Dryad reviews",
        abstract: "Kazakh review sentiment",
        _links: { "stash:version": { href: "/dryad/versions/789" } },
      };
      if (p === "/dryad/search")
        return json({ _embedded: { "stash:datasets": [dry] } });
      if (p.startsWith("/dryad/datasets/")) return json(dry);
      if (p === "/dryad/versions/789")
        return json({
          _links: { "stash:files": { href: "/dryad/versions/789/files" } },
        });
      if (p === "/dryad/versions/789/files")
        return json({
          _embedded: {
            "stash:files": [
              {
                path: "reviews.csv",
                size: Buffer.byteLength(csv),
                _links: { "stash:download": { href: "/data/dryad.csv" } },
              },
            ],
          },
        });
      if (p === "/github/rate_limit") return json({ rate: { remaining: 60 } });
      const repo = {
        full_name: "example/reviews",
        description: "Kazakh review sentiment CSV dataset",
        default_branch: "main",
        license: { spdx_id: "MIT" },
        topics: ["datasets", "sentiment"],
        html_url: "https://github.com/example/reviews",
      };
      if (p === "/github/search/repositories") return json({ items: [repo] });
      if (p === "/github/repos/example/reviews") return json(repo);
      if (p === "/github/repos/example/reviews/git/trees/main")
        return json({
          tree: [
            {
              path: "data/reviews.csv",
              type: "blob",
              size: Buffer.byteLength(csv),
            },
          ],
        });
      if (p === "/github/raw/example/reviews/data/reviews.csv") {
        res.writeHead(200);
        res.end(csv);
        return true;
      }
      const ck = {
        id: "reviews",
        title: "Government review sentiment",
        notes: "Public text dataset",
        license_id: "cc-by-4.0",
        resources: [
          {
            name: "reviews",
            url: c.base + "/data/ckan.csv",
            format: "CSV",
            size: Buffer.byteLength(csv),
          },
        ],
      };
      if (p === "/ckan/api/3/action/package_search")
        return json({ success: true, result: { results: [ck] } });
      if (p === "/ckan/api/3/action/package_show")
        return json({ success: true, result: ck });
      if(p==='/europa/api/hub/search/search')return json({result:{results:[{id:'https://data.europa.eu/data/reviews',resource:'https://data.europa.eu/data/reviews',title:{en:'European reviews'},description:{en:'Public review table'},license:'CC-BY-4.0',distributions:[{download_url:c.base+'/data/europa.csv',title:{en:'European reviews.csv'},format:'CSV'}]}]}});
      if (p === "/europa/sparql")
        return json({
          results: {
            bindings: [
              {
                dataset: { value: "https://data.europa.eu/data/reviews" },
                title: { value: "European reviews" },
                description: { value: "Public review table" },
                access: { value: c.base + "/data/europa.csv" },
                license: { value: "https://spdx.org/licenses/CC-BY-4.0" },
                format: { value: "CSV" },
              },
            ],
          },
        });
      if (p === "/arxiv/query") {
        res.writeHead(200, { "content-type": "application/atom+xml" });
        res.end(
          "<feed><entry><id>https://arxiv.org/abs/2401.00001</id><title>Review dataset paper</title><summary>Dataset https://huggingface.co/datasets/vesper-eval/kazakh-sentiment</summary><updated>2026-12-01</updated></entry></feed>"
        );
        return true;
      }
      if (p.startsWith("/arxiv-html/")) {
        res.writeHead(200, { "content-type": "text/html" });
        res.end(
          '<a href="https://huggingface.co/datasets/vesper-eval/kazakh-sentiment">Data used</a>'
        );
        return true;
      }
      const paper = {
        paperId: "paper1",
        title: "Review dataset paper",
        abstract: "Data https://zenodo.org/records/123",
        url: "https://www.semanticscholar.org/paper/paper1",
        externalIds: {},
        references: [],
      };
      if (p === "/s2/paper/search") return json({ data: [paper] });
      if (p === "/s2/paper/paper1") return json(paper);
      if (["/tavily/search", "/exa/search", "/firecrawl/v2/search"].includes(p))
        return json(
          p.includes("firecrawl")
            ? {
                data: {
                  web: [{ url: c.base + "/page", title: "Web review table" }],
                },
              }
            : {
                results: [{ url: c.base + "/page", title: "Web review table" }],
              }
        );
      if (p === "/brave/web/search")
        return json({
          web: {
            results: [{ url: c.base + "/page", title: "Web review table" }],
          },
        });
      if (p === "/firecrawl/v2/scrape")
        return json({
          data: {
            html: "<table><tr><th>text</th></tr><tr><td>review</td></tr></table>",
          },
        });
      return false;
    },
  });
  result.env = {
    VESPER_HF_API_URL: result.base,
    VESPER_HF_DATASETS_URL: result.base,
    VESPER_KAGGLE_API_URL: result.base,
    VESPER_OPENML_API_URL: result.base + "/openml",
    VESPER_UCI_API_URL: result.base + "/uci",
    VESPER_ZENODO_API_URL: result.base + "/zenodo",
    VESPER_FIGSHARE_API_URL: result.base + "/figshare",
    VESPER_DRYAD_API_URL: result.base + "/dryad",
    VESPER_GITHUB_API_URL: result.base + "/github",
    VESPER_CKAN_URLS: JSON.stringify([
      result.base + "/ckan",
      result.base + "/europa",
    ]),
    VESPER_EUROPA_API_URL: result.base + "/europa",
    VESPER_ARXIV_API_URL: result.base + "/arxiv",
    VESPER_ARXIV_HTML_URL: result.base + "/arxiv-html",
    VESPER_SEMANTIC_SCHOLAR_API_URL: result.base + "/s2",
    VESPER_TAVILY_API_URL: result.base + "/tavily",
    VESPER_BRAVE_API_URL: result.base + "/brave",
    VESPER_EXA_API_URL: result.base + "/exa",
    VESPER_FIRECRAWL_API_URL: result.base + "/firecrawl",
    VESPER_EMBEDDINGS: "local",
    KAGGLE_USERNAME: "fixture-user",
    KAGGLE_KEY: "fixture-key",
    TAVILY_API_KEY: "fixture-web-key",
    VESPER_KEYCHAIN: "file",
  };
  return result;
}
