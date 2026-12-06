import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import fs from "node:fs";
export const packageVersion: string = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
export const server = new Server({ name: "vesper", version: packageVersion }, { capabilities: { tools: {}, logging: {} } });
