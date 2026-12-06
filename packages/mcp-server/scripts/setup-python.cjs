#!/usr/bin/env node
const { setupPython } = require('./runtime-common.cjs');
module.exports = { setupPython };
if (require.main === module) { try { setupPython(); } catch (error) { console.error(error.message); process.exitCode = 1; } }
