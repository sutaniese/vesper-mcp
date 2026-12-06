#!/usr/bin/env node
const result = require("node:child_process").spawnSync(process.execPath, [require("node:path").join(__dirname, "scripts", "wizard.cjs"), ...process.argv.slice(2)], { stdio: "inherit" });
process.exitCode = result.status ?? 1;
