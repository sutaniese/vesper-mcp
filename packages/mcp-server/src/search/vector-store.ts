import fs from "fs";
import path from "path";

export class VectorStore {
  private idToVector: Map<string, Float32Array> = new Map();
  private filePath: string;
  private binPath: string;

  constructor(filePath: string) {
    this.filePath = filePath;
    this.binPath = filePath.replace(".json", ".bin");
    this.load();
  }

  private load() {
    if (fs.existsSync(this.filePath) && fs.existsSync(this.binPath)) {
      try {
        const metadata = JSON.parse(fs.readFileSync(this.filePath, "utf-8"));
        const buffer = fs.readFileSync(this.binPath);

        const ids = metadata.ids as string[];
        const dim = metadata.dimension as number;

        for (let i = 0; i < ids.length; i++) {
          const start = i * dim * 4;
          const vector = new Float32Array(buffer.buffer, buffer.byteOffset + start, dim);
          this.idToVector.set(ids[i], new Float32Array(vector)); // Copy to ensure independence
        }

        console.error(`Loaded ${this.idToVector.size} vectors from binary store`);
      } catch (err) {
        console.error("Failed to load vector store:", err);
        this.idToVector.clear();
      }
    } else if (fs.existsSync(this.filePath)) {
      // Migration from old JSON format
      try {
        const data = JSON.parse(fs.readFileSync(this.filePath, "utf-8"));
        if (Array.isArray(data)) {
          for (const entry of data) {
            this.idToVector.set(entry.id, new Float32Array(entry.vector));
          }
          console.error(`Migrated ${this.idToVector.size} vectors from legacy JSON`);
          this.save(); // Convert to binary immediately
        }
      } catch (err) {
        console.error("Migration failed:", err);
      }
    }
  }

  save() {
    const dir = path.dirname(this.filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    const ids = Array.from(this.idToVector.keys());
    if (ids.length === 0) return;

    const dim = this.idToVector.get(ids[0])!.length;
    const buffer = Buffer.alloc(ids.length * dim * 4);

    for (let i = 0; i < ids.length; i++) {
      const vector = this.idToVector.get(ids[i])!;
      const byteOffset = i * dim * 4;
      for (let j = 0; j < dim; j++) {
        buffer.writeFloatLE(vector[j], byteOffset + j * 4);
      }
    }

    fs.writeFileSync(this.binPath, buffer);
    fs.writeFileSync(this.filePath, JSON.stringify({
      ids,
      dimension: dim,
      count: ids.length,
      updatedAt: new Date().toISOString()
    }, null, 2));

    console.error(`Saved ${ids.length} vectors to binary store (${this.binPath})`);
  }

  add(id: string, vector: number[] | Float32Array) {
    this.idToVector.set(id, vector instanceof Float32Array ? vector : new Float32Array(vector));
  }

  /**
   * Delete a vector by ID
   */
  delete(id: string): boolean {
    return this.idToVector.delete(id);
  }

  /**
   * Delete multiple vectors by IDs
   */
  deleteMany(ids: string[]): number {
    let count = 0;
    for (const id of ids) {
      if (this.idToVector.delete(id)) {
        count++;
      }
    }
    return count;
  }

  search(queryVector: number[] | Float32Array, limit: number = 10): { id: string; score: number }[] {
    const q = queryVector instanceof Float32Array ? queryVector : new Float32Array(queryVector);
    const results: { id: string; score: number }[] = [];

    for (const [id, v] of this.idToVector.entries()) {
      results.push({
        id,
        score: this.cosineSimilarity(q, v)
      });
    }

    return results
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }

  private cosineSimilarity(v1: Float32Array, v2: Float32Array): number {
    let dotProduct = 0;
    let normA = 0;
    let normB = 0;
    for (let i = 0; i < v1.length; i++) {
      dotProduct += v1[i] * v2[i];
      normA += v1[i] * v1[i];
      normB += v2[i] * v2[i];
    }
    const magnitude = Math.sqrt(normA) * Math.sqrt(normB);
    return magnitude === 0 ? 0 : dotProduct / magnitude;
  }

  getAllIds(): string[] {
    return Array.from(this.idToVector.keys());
  }
}
