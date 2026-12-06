import { readVector, writeVector } from "./vector-cache.js";
import * as modules from "node:module";
// Isolated on-demand model process: slow model/dependency loads never block initialize or job status.
import { redact } from "../config/keys.js";
import { Embedder } from "./embedder.js";
if (typeof modules.register === "function")
  modules.register(new URL("./text-only-loader.js", import.meta.url));
process.on("disconnect", () => process.exit(0));
let queue = Promise.resolve();
process.on("message", (message: any) => {
  queue = queue.then(async () => {
    try {
      const model = Embedder.getInstance();
      const vectors: number[][] = [];
      for (const text of message.texts) {
        let vector = readVector(text);
        if (!vector) {
          vector = Array.from(
            await model.embed(text, (phase) =>
              process.send?.({ id: message.id, phase })
            )
          );
          writeVector(text, vector);
        }
        vectors.push(vector);
      }
      process.send?.({ id: message.id, vectors });
    } catch (error: any) {
      process.send?.({
        id: message.id,
        error: redact(error.message),
      });
    }
  });
});
