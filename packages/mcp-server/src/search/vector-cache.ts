import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { dataRoot } from "../core/storage.js";
export const EMBEDDING_MODEL = "Xenova/paraphrase-multilingual-MiniLM-L12-v2";
export const EMBEDDING_TOKEN_LIMIT = 256;
// Include inference settings in the model identity to avoid reusing older unlimited vectors.
export const VECTOR_MODEL_ID = EMBEDDING_MODEL + "|mean|normalized|max256|v1";
export const vectorKey = (text: string) =>
  createHash("sha1").update(VECTOR_MODEL_ID).update(text).digest("hex");
export const vectorFile = (text: string) =>
  path.join(dataRoot(), "cache", "embeddings", vectorKey(text) + ".json");
export function validVector(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= 4096 &&
    value.every((v) => typeof v === "number" && Number.isFinite(v))
  );
}
export function readVector(text: string): number[] | undefined {
  try {
    const file = vectorFile(text);
    if (fs.statSync(file).size > 262144) return;
    const cached = JSON.parse(fs.readFileSync(file, "utf8"));
    if (cached.model === VECTOR_MODEL_ID && validVector(cached.vector))
      return cached.vector;
  } catch {}
}
export function writeVector(text: string, vector: number[]): boolean {
  if (!validVector(vector)) return false;
  const file = vectorFile(text),
    temp = file + "." + randomUUID() + ".tmp";
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(temp, JSON.stringify({ model: VECTOR_MODEL_ID, vector }), {
      mode: 0o600,
      flag: "wx",
    });
    fs.renameSync(temp, file);
    return true;
  } catch {
    try {
      fs.unlinkSync(temp);
    } catch {}
    return false;
  }
}
