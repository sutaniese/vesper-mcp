import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const local=path.resolve('.venv',process.platform==='win32'?'Scripts':'bin',process.platform==='win32'?'python.exe':'python');
export const testPython=process.env.VESPER_PYTHON||(fs.existsSync(local)?local:require('../scripts/runtime-common.cjs').resolvePython().command);
