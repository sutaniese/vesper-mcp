#!/usr/bin/env node
// Local-first, noninteractive setup. Cloud credentials are optional and never requested.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { findNpmCli, rootDir } = require('./runtime-common.cjs');
const config = require('./client-config.cjs');
const VERSION = '1.7.3';
function serverPaths(root = rootDir()) {
  const directory = path.join(root, 'servers', VERSION);
  return { directory, entry: path.join(directory, 'node_modules', '@vespermcp', 'mcp-server', 'build', 'index.js') };
}
function buildMcpServerEntry(root = rootDir()) {
  return { command: process.execPath, args: [serverPaths(root).entry], env: { VESPER_DATA_ROOT: root } };
}
function run(command, args, options = {}) {
  const value = spawnSync(command, args, { stdio: 'inherit', timeout: 900000, windowsHide: true, ...options });
  if (value.error || value.status !== 0) throw new Error(`Setup command failed (${value.error?.message || value.status}). Check the visible output above and rerun setup.`);
  return value;
}
function installServerRuntime(root = rootDir()) {
  const server = serverPaths(root); fs.mkdirSync(server.directory, { recursive: true });
  console.log(`[Vesper setup] Installing @vespermcp/mcp-server@${VERSION}...`);
  run(process.execPath, [findNpmCli(), 'install', '--prefix', server.directory, '--no-audit', '--no-fund', process.env.VESPER_SERVER_PACKAGE || `@vespermcp/mcp-server@${VERSION}`]);
  run(process.execPath, [server.entry, '--setup-runtime']);
  return server;
}
function upsertTomlMcpVesperBlock(content, entry) { return config.transform(content, { format: 'toml' }, entry); }
function main() {
  if(Number(process.versions.node.split('.')[0])<20)throw new Error('Node.js 20+ is required. Install a current Node.js release and rerun setup.');
  const started = performance.now(); const root = rootDir();
  console.log('Vesper setup — local mode. No account or API key required.');
  const server = installServerRuntime(root);
  console.log('[Vesper setup] Warming server and verifying real MCP initialize + tools/list...');
  const probe = run(process.execPath, [server.entry, '--probe'], { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8', timeout: 15000 });
  const verified = JSON.parse(probe.stdout);
  if (verified.version !== VERSION || verified.tools !== 8) throw new Error('Installed server failed version/tool verification; client configs were not changed.');
  console.log(`[Vesper setup] MCP ready in ${verified.initialize_ms}ms (${verified.tools} tools).`);
  const home = process.env.VESPER_CONFIG_HOME || os.homedir(); const entry = buildMcpServerEntry(root);
  const reports = [];
  if (!process.argv.includes('--no-config')) for (const client of config.clients(home)) {
    try { const report = config.writeClient(client, entry); reports.push(report); console.log(`[Vesper setup] ${client.name}: ${client.path}${report.backup ? ` (backup: ${report.backup})` : ''}`); }
    catch (error) { reports.push({ client: client.name, path: client.path, status: 'failed', error: error.message }); console.error(`[Vesper setup] ${client.name}: ${error.message} Fix ${client.path} and rerun setup.`); }
  }
  const report = { server_version: VERSION, mode: 'local', server_entry: server.entry, first_run_ms: Math.round(performance.now() - started), initialize_ms: verified.initialize_ms, clients: reports };
  fs.writeFileSync(path.join(root, 'install.json'), JSON.stringify(report, null, 2));
  console.log(`[Vesper setup] Ready in ${(report.first_run_ms / 1000).toFixed(2)}s. Restart your coding agent. Run: ${process.execPath} "${server.entry}" doctor`);
  console.log('Optional cloud: set VESPER_API_KEY when you choose to use a Vesper cloud account; local tools stay available.');
  if (reports.some(r => r.status === 'failed')) process.exitCode = 1;
  return report;
}
module.exports = { main, serverPaths, buildMcpServerEntry, installServerRuntime, upsertTomlMcpVesperBlock };
if (require.main === module) { try { main(); } catch (error) { console.error(`[Vesper setup] ${error.message}`); process.exitCode = 1; } }
