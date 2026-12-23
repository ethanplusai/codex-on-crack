#!/usr/bin/env node
// Explicit local install and refresh. The official client owns its cache.
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {inventory} from './release.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const name='codex-on-crack';
const client=(...args)=>JSON.parse(execFileSync('codex',['plugin',...args,'--json'],
  {cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:30000,maxBuffer:8*1024*1024}));
function install(){
 const args=process.argv.slice(2);
 if(args.some(x=>!['--check','--core-only'].includes(x))) throw Error('Use node scripts/install.mjs [--check] [--core-only]');
 const [major,minor]=process.versions.node.split('.').map(Number);
 if(major<24 || major===24 && minor<15) throw Error('Node 24.15 or newer is required.');
 if(fs.readFileSync(path.join(root,'MANIFEST.sha256'),'utf8')!==inventory(root)) throw Error('Package inventory mismatch.');
 const sources=client('marketplace','list').marketplaces.filter(s=>s.name===name);
 if(sources.length>1 || sources.some(s=>s.marketplaceSource?.sourceType!=='local'||fs.realpathSync(s.root)!==root))
   throw Error('A different marketplace already owns this name. Refresh from its original source.');
 // An unscoped list waits on remote marketplaces when the client is signed in.
 const list=()=>client('list','--marketplace',name).installed;
 const before=list();
 const changes=[];
 for(const plugin of args.includes('--core-only')?[name]:[name,name+'-panel']){
   const {version}=JSON.parse(fs.readFileSync(path.join(root,'plugins',plugin,'.codex-plugin/plugin.json')));
   const id=plugin+'@'+name;
   const old=before.find(p=>p.pluginId===id);
   if(old && (!sources.length || old.enabled!==true || old.marketplaceSource?.sourceType!=='local' ||
       fs.realpathSync(old.marketplaceSource.source)!==root))
     throw Error('An installed plugin is disabled or managed from another source. Review it in Codex first.');
   console.log(plugin,old?.version===version?'current':old?'update from '+old.version:'install',version);
   if(old?.version!==version)changes.push({id,version});
 }
 if(args.includes('--check')||!changes.length)return;
 if(!sources.length)execFileSync('codex',['plugin','marketplace','add',root],{cwd:root,stdio:'inherit',timeout:30000});
 for(const {id,version} of changes){
   const added=client('add',id);
   if(added.pluginId!==id || added.version!==version || !list().some(p=>p.pluginId===id&&p.version===version&&p.enabled))
     throw Error('Could not verify '+id+'. Check the plugin list before continuing.');
 }
 console.log('Verified. Open a new Codex chat to load the plugins.');
}
try{install();}catch(e){console.error(e.code==='ETIMEDOUT'?'Installation stopped. Codex did not answer in time. Check its connection and run this again.':
 e.code==='ENOENT'?'Installation stopped. The codex command was not found on your PATH.':
 e.code||e.status!=null?'Installation stopped. Check Node, Codex and the local marketplace.':e.message);process.exitCode=1;}
