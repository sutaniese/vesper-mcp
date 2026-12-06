import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash, randomUUID } from "node:crypto";
export const dataRoot = () => process.env.VESPER_DATA_ROOT || path.join(os.homedir(), ".vesper");
export const safeName = (name: string) => {
    const safe=name.replace(/[^\p{L}\p{N}._-]+/gu,"--").replace(/^\.+/,"_")||"dataset";
    return safe===name?safe:`${safe}--${createHash('sha256').update(name).digest('hex').slice(0,8)}`;
};
export function readJson<T>(file: string, fallback: T): T { if (!fs.existsSync(file)) return fallback; return JSON.parse(fs.readFileSync(file,"utf8")); }
export function writeJson(file: string, value: any) { fs.mkdirSync(path.dirname(file),{recursive:true});const tmp=file+`.${randomUUID()}.tmp`;fs.writeFileSync(tmp,JSON.stringify(value,null,2));fs.renameSync(tmp,file); }
export const exportsDir = (id: string, override?: string) => path.resolve(override || path.join(dataRoot(),"exports",safeName(id)));
