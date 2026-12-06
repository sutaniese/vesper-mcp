const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const TOML = require('@iarna/toml');
const JSONC = require('jsonc-parser');
function clients(home, platform = process.platform, env = process.env) {
  const appdata = env.APPDATA || path.join(home, 'AppData', 'Roaming');
  return [
    { id: 'codex', name: 'Codex', path: path.join(home, '.codex', 'config.toml'), format: 'toml' },
    { id: 'cursor', name: 'Cursor', path: path.join(home, '.cursor', 'mcp.json'), key: 'mcpServers' },
    { id: 'claude-desktop', name: 'Claude Desktop', path: platform === 'win32' ? path.join(appdata, 'Claude', 'claude_desktop_config.json') : platform === 'darwin' ? path.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json') : path.join(home, '.config', 'claude', 'claude_desktop_config.json'), key: 'mcpServers' },
    { id: 'claude-code', name: 'Claude Code', path: path.join(home, '.claude.json'), key: 'mcpServers' },
    { id: 'vscode', name: 'VS Code', path: platform === 'win32' ? path.join(appdata, 'Code', 'User', 'mcp.json') : platform === 'darwin' ? path.join(home, 'Library', 'Application Support', 'Code', 'User', 'mcp.json') : path.join(home, '.config', 'Code', 'User', 'mcp.json'), key: 'servers' },
    { id: 'gemini', name: 'Gemini CLI', path: path.join(home, '.gemini', 'settings.json'), key: 'mcpServers' },
  ];
}
function object(value, label) { if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object; file left unchanged.`); }
function transform(content, client, entry) {
  if (client.format === 'toml') {
    const value = TOML.parse(content); object(value, 'TOML document');
    if (value.mcp_servers !== undefined) object(value.mcp_servers, 'mcp_servers');
    value.mcp_servers ||= {}; value.mcp_servers.vesper = { ...entry, startup_timeout_sec: 180 };
    return TOML.stringify(value);
  }
  const errors = [];
  const value = content.trim() ? JSONC.parse(content, errors, { allowTrailingComma: true }) : {};
  if (errors.length) throw new Error(`Invalid JSON/JSONC (${JSONC.printParseErrorCode(errors[0].error)}); file left unchanged.`);
  object(value, 'Configuration'); if (value[client.key] !== undefined) object(value[client.key], client.key);
  const edits = JSONC.modify(content.trim() ? content : '{}', [client.key, 'vesper'], client.key === 'servers' ? { type: 'stdio', ...entry } : entry, { formattingOptions: { insertSpaces: true, tabSize: 2 } });
  return JSONC.applyEdits(content.trim() ? content : '{}', edits) + '\n';
}
function readClient(client) {
  if (!fs.existsSync(client.path)) return undefined;
  const text=fs.readFileSync(client.path,'utf8');let value;
  if(client.format==='toml')value=TOML.parse(text).mcp_servers?.vesper;
  else {const errors=[];const parsed=JSONC.parse(text.trim()?text:'{}',errors,{allowTrailingComma:true});if(errors.length)throw new Error('Invalid JSON/JSONC; file left unchanged.');value=parsed?.[client.key]?.vesper;}
  if(value!==undefined)object(value,'Vesper entry');return value;
}
function writeClient(client, entry) {
  const exists = fs.existsSync(client.path);
  const content = exists ? fs.readFileSync(client.path, 'utf8') : '';
  const updated = transform(content, client, entry); // Parse before creating any backup or writing.
  fs.mkdirSync(path.dirname(client.path), { recursive: true });
  let backup;
  if (exists) {
    backup = client.path + '.vesper-backup-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + crypto.randomBytes(4).toString('hex') + '.bak';
    fs.copyFileSync(client.path, backup, fs.constants.COPYFILE_EXCL);
  }
  const temporary = client.path + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
  try { fs.writeFileSync(temporary, updated, { flag: 'wx', mode: exists ? fs.statSync(client.path).mode : 0o600 }); fs.renameSync(temporary, client.path); }
  finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
  return { client: client.name, path: client.path, backup, status: 'succeeded' };
}
module.exports = { clients, transform, writeClient, readClient };
