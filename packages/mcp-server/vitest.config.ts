import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
export default defineConfig({ resolve:{alias:{'@':fileURLToPath(new URL('./landing',import.meta.url))}}, test:{include:['test/**/*.test.ts'],testTimeout:30000} });
