const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
function rootDir() { return process.env.VESPER_DATA_ROOT || path.join(os.homedir(), '.vesper'); }
function managedPython(root = rootDir()) { return path.join(root, '.venv', process.platform === 'win32' ? 'Scripts' : 'bin', process.platform === 'win32' ? 'python.exe' : 'python'); }
let cached;
function resolvePython(options = {}) {
  const root = options.root || rootDir();
  const explicit=process.env.VESPER_PYTHON;
  if(explicit && fs.existsSync(explicit)) return {command:explicit,args:[]};
  const managed=managedPython(root);
  if(fs.existsSync(managed)) return {command:managed,args:[]};
  if(cached && cached.root===root && cached.env===explicit && fs.existsSync(cached.command)) return {command:cached.command,args:[]};
  const candidates = [{command:'python3',args:[]},{command:'py',args:['-3']}];
  for (const spec of candidates) {
    if (path.isAbsolute(spec.command) && !fs.existsSync(spec.command)) continue;
    const test = spawnSync(spec.command, [...spec.args, '-c', 'import sys; print(sys.executable); sys.exit(0 if sys.version_info >= (3,10) else 1)'], { encoding: 'utf8', timeout: 5000, windowsHide: true });
    if (test.status === 0 && test.stdout.trim()) {
      cached = { root, env: process.env.VESPER_PYTHON, command: test.stdout.trim() };
      return { command: cached.command, args: [] };
    }
  }
  throw new Error('Python 3.10+ not found. Install Python (Windows: enable the Python launcher), then rerun npx -y @vespermcp/setup.');
}
function findNpmCli() {
  const candidates = [];
  if (process.env.npm_execpath) candidates.push(path.join(path.dirname(process.env.npm_execpath), 'npm-cli.js'));
  candidates.push(path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'), path.join(path.dirname(process.execPath), '../lib/node_modules/npm/bin/npm-cli.js'));
  for (const directory of (process.env.PATH || '').split(path.delimiter)) {
    for (const name of ['npm', 'npm.cmd']) {
      const file = path.join(directory, name);
      if (!fs.existsSync(file)) continue;
      const real = fs.realpathSync(file);
      if (real.endsWith('npm-cli.js')) candidates.push(real);
      candidates.push(path.join(directory, 'node_modules/npm/bin/npm-cli.js'));
    }
  }
  const cli = candidates.find(file => fs.existsSync(file));
  if (!cli) throw new Error('npm-cli.js not found. Install Node.js with npm, then rerun setup.');
  return cli;
}
function hasUv() { return spawnSync('uv', ['--version'], { stdio: 'ignore', timeout: 5000 }).status === 0; }
function setupPython(root = rootDir()) {
  fs.mkdirSync(root, { recursive: true });
  const python = managedPython(root);
  const uv = hasUv();
  const run = (command, args) => {
    const value = spawnSync(command, args, { stdio: 'inherit', timeout: 900000, windowsHide: true, env: {...process.env, UV_CACHE_DIR:process.env.UV_CACHE_DIR||path.join(root,'cache','uv'), UV_SYSTEM_CERTS:process.env.UV_SYSTEM_CERTS||'true'} });
    if (value.error || value.status !== 0) throw new Error(`Python dependency setup failed: ${value.error?.message || value.status}. Check the progress output above.`);
  };
  if (!fs.existsSync(python)) {
    const bootstrap = resolvePython({ root });
    console.log(`[Vesper setup] Creating ${path.dirname(path.dirname(python))} with ${uv ? 'uv' : 'venv'}...`);
    if (uv) run('uv', ['venv', '--seed', '--python', bootstrap.command, path.join(root, '.venv')]);
    else run(bootstrap.command, ['-m', 'venv', path.join(root, '.venv')]);
  }
  console.log(`[Vesper setup] Installing core Polars dependency with ${uv ? 'uv' : 'pip'} (visible progress)...`);
  if (uv) run('uv', ['pip', 'install', '--python', python, 'polars==1.2.1']);
  else run(python, ['-m', 'pip', 'install', '--disable-pip-version-check', 'polars==1.2.1']);
  return python;
}
module.exports = { rootDir, managedPython, resolvePython, findNpmCli, hasUv, setupPython };
