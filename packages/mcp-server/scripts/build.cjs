const fs=require('node:fs');const path=require('node:path');const {spawnSync}=require('node:child_process');
fs.rmSync('build',{recursive:true,force:true});
const compiler=require.resolve('typescript/bin/tsc');const compile=spawnSync(process.execPath,[compiler],{stdio:'inherit'});if(compile.status!==0)process.exit(compile.status||1);
function copy(dir,dest){fs.mkdirSync(dest,{recursive:true});for(const item of fs.readdirSync(dir,{withFileTypes:true})){if(item.name==='__pycache__'||item.name.startsWith('test_'))continue;const source=path.join(dir,item.name),target=path.join(dest,item.name);if(item.isDirectory())copy(source,target);else if(item.name.endsWith('.py'))fs.copyFileSync(source,target);}}
copy('src/python','build/python');
for(const name of ['runtime-common.cjs','client-config.cjs'])fs.copyFileSync(path.join('scripts',name),path.join('vesper-wizard',name));
console.log('Built TypeScript and production Python sources.');
