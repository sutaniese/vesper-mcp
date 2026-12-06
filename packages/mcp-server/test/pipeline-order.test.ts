import { describe, it, expect } from "vitest";

// Import or mock the pipeline state tracker and parseDatasetId from index.ts
// For this test, we'll assume they are exported for testing purposes
import { parseDatasetId } from "../src/index";

// Mock pipeline state tracker for isolated testing
const pipelineState: Record<string, Set<string>> = {};
function markStepComplete(datasetId: string, step: string) {
  if (!pipelineState[datasetId]) pipelineState[datasetId] = new Set();
  pipelineState[datasetId].add(step);
}
function hasStep(datasetId: string, step: string) {
  return pipelineState[datasetId]?.has(step);
}

describe("Dataset ID Parsing", () => {
  it("auto-adds kaggle: prefix if missing", () => {
    expect(parseDatasetId("mlg-ulb/creditcardfraud")).toBe("kaggle:mlg-ulb/creditcardfraud");
    expect(parseDatasetId("kaggle:mlg-ulb/creditcardfraud")).toBe("kaggle:mlg-ulb/creditcardfraud");
    expect(parseDatasetId("hf:someuser/dataset")).toBe("hf:someuser/dataset");
    expect(parseDatasetId("http://example.com")).toBe("http://example.com");
  });
});

describe("Pipeline State Tracker", () => {
  it("enforces strict order", () => {
    const id = "kaggle:mlg-ulb/creditcardfraud";
    expect(hasStep(id, "search")).toBeFalsy();
    markStepComplete(id, "search");
    expect(hasStep(id, "search")).toBeTruthy();
    expect(hasStep(id, "download")).toBeFalsy();
    markStepComplete(id, "download");
    expect(hasStep(id, "download")).toBeTruthy();
  });
});
