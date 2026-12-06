import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { testPython } from "./python.js";
import { validate } from "../src/core/validation.js";
function python(code: string) {
  const r = spawnSync(testPython, ["-c", code], {
    encoding: "utf8",
    env: { ...process.env, PYTHONPATH: path.resolve("src/python") },
  });
  expect(r.status, r.stderr + r.stdout).toBe(0);
  return JSON.parse(r.stdout);
}
describe("Windows live regressions A2/A3", () => {
  it("deduplicates NFC/entities/whitespace/case by default, preserves text and supports lowercase:false", () => {
    const r = python(
      `import json,polars as pl\nfrom agent_engine import clean\ndf=pl.DataFrame({'text':['  ПРИВЕТ &amp; Мир  ','привет & мир','Café','CAFÉ'],'label':[1,1,0,0]})\na,report=clean(df,{'operations':['DedupNormalized']})\nb,_=clean(df,{'operations':['DedupNormalized'],'lowercase':False})\nprint(json.dumps({'rows':len(a),'texts':a['text'].to_list(),'removed':report['removed_rows'],'case_sensitive_rows':len(b)}))`
    );
    expect(r).toMatchObject({ rows: 2, removed: 2, case_sensitive_rows: 4 });
    expect(r.texts[0]).toBe("  ПРИВЕТ &amp; Мир  ");
  });
  it("drops all case-only conflicting labels before deduplication", () => {
    const r = python(
      `import json,polars as pl\nfrom agent_engine import clean\ndf=pl.DataFrame({'text':['Да','ДА','Нет'],'label':[1,0,0]})\na,report=clean(df,{'operations':['DedupNormalized','DropConflictingLabels']})\nprint(json.dumps({'rows':len(a),'text':a['text'].to_list(),'report':report}))`
    );
    expect(r.rows).toBe(1);
    expect(r.text).toEqual(["Нет"]);
    expect(r.report.operations[0].removed_rows).toBe(2);
  });
  it("uses the same normalization to group split duplicates and verify overlap", () => {
    const r = python(
      `import json,polars as pl\nfrom agent_engine import split\nfrom text_pipeline import normalized_key\ntexts=[f'Отзыв {i}' for i in range(40)]\ndf=pl.DataFrame({'text':texts+[t.upper() for t in texts]+['Привет &amp; мир',' привет & мир '],'label':[i%2 for i in range(40)]*2+[1,1]})\np,report,warnings=split(df,{'seed':42,'stratify_by':'label'})\ns=[set(normalized_key(t) for t in f['text'].to_list()) for f in p.values()]\nassert all(not s[i]&s[j] for i in range(3) for j in range(i))\nprint(json.dumps({'rows':sum(len(f) for f in p.values()),'report':report}))`
    );
    expect(r.rows).toBe(82);
    expect(r.report.overlap_verified).toBe(true);
  });
  it("script ratio ignores URLs, digits and SKUs, accepts mixed reviews at >=50% and reports examples", () => {
    const r = python(
      `import json,polars as pl\nfrom agent_engine import clean\nfrom text_pipeline import script_fraction\ntexts=['Отличный товар Apple https://example.com/reviews/ABC123 SKU:LONG-LATIN-CODE 12345','Привет abcdef','English words only','12345 SKU:ABC123 https://example.com','Привет Hello']\ndf=pl.DataFrame({'text':texts})\na,report=clean(df,{'operations':['RequireScript'],'script':'Cyrillic'})\nb,strict=clean(df,{'operations':['RequireScript'],'script':'Cyrillic','script_ratio':1})\nprint(json.dumps({'rows':len(a),'strict':len(b),'report':report,'ratio':script_fraction(texts[0],'cyrillic')}))`
    );
    expect(r.rows).toBe(3);
    expect(r.strict).toBe(0);
    expect(r.ratio).toBeGreaterThan(0.5);
    const op = r.report.operations[0];
    expect(op.removed_rows).toBe(2);
    expect(op.script_ratio_threshold).toBe(0.5);
    expect(op.removed_examples).toHaveLength(2);
    expect(op.removed_examples[0].reason).toBe("script_filter");
  });
  it("validates thresholds and normalization flags instead of accepting unknown options", () => {
    for (const script_ratio of [-0.1, 1.1, NaN])
      expect(() =>
        validate("vesper_clean", {
          path: "x",
          script: "Cyrillic",
          script_ratio,
        })
      ).toThrow();
    expect(() =>
      validate("vesper_clean", { path: "x", lowercase: "true" })
    ).toThrow();
    expect(() =>
      validate("vesper_search", { query: "x", sources: ["not-a-source"] })
    ).toThrow();
    expect(() =>
      validate("vesper_search", {
        query: "x",
        source: "openml",
        sources: ["uci"],
      })
    ).toThrow();
  });
});
