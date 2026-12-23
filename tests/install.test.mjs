// The installer against a stand-in client. No real profile or network is used.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {ROOT} from './helpers.mjs';

const versions=Object.fromEntries(['codex-on-crack','codex-on-crack-panel'].map(name=>[name,
 JSON.parse(fs.readFileSync(path.join(ROOT,'plugins',name,'.codex-plugin/plugin.json'))).version]));
const CLIENT=`#!/usr/bin/env node
const fs=require('node:fs');const file=process.env.FAKE_STATE;const s=JSON.parse(fs.readFileSync(file));
const a=process.argv.slice(2);s.calls.push(a.join(' '));
const save=()=>fs.writeFileSync(file,JSON.stringify(s));const out=v=>console.log(JSON.stringify(v));
if(a[1]==='marketplace'&&a[2]==='list')out({marketplaces:s.root?[{name:'codex-on-crack',root:s.root,marketplaceSource:{sourceType:'local',source:s.root}}]:[]});
else if(a[1]==='marketplace'&&a[2]==='add')s.root=a[3];
else if(a[1]==='list'){
 // A signed-in client queries remote marketplaces unless the list is scoped.
 if(!a.includes('--marketplace')){save();Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,60000);}
 out({installed:s.installed});
}else if(a[1]==='add'){const p={pluginId:a[2],version:s.versions[a[2].split('@')[0]],enabled:true,marketplaceSource:{sourceType:'local',source:s.root}};
 s.installed=s.installed.filter(x=>x.pluginId!==p.pluginId).concat(p);out(p);}
save();`;

function run(t,state={}){
 const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'crack-install-')));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 fs.writeFileSync(path.join(dir,'codex'),CLIENT,{mode:0o755});
 const file=path.join(dir,'state.json');
 fs.writeFileSync(file,JSON.stringify({root:null,installed:[],versions,calls:[],...state}));
 return (...args)=>{
  const r=spawnSync(process.execPath,[path.join(ROOT,'scripts/install.mjs'),...args],{encoding:'utf8',timeout:15000,
   env:{...process.env,FAKE_STATE:file,PATH:dir+path.delimiter+path.dirname(process.execPath)+path.delimiter+process.env.PATH}});
  return {...r,state:JSON.parse(fs.readFileSync(file))};
 };
}
const skip=process.platform==='win32'&&'the stand-in client is a POSIX script';

test('installer previews, installs both plugins with scoped listings, and repeats without changes',{skip},t=>{
 const install=run(t);
 let r=install('--check');
 assert.equal(r.status,0,r.stderr);assert.equal(r.state.installed.length,0);assert.equal(r.state.root,null);
 r=install();
 assert.equal(r.status,0,r.stderr);
 assert.deepEqual(r.state.installed.map(p=>p.version),Object.values(versions));
 const lists=r.state.calls.filter(c=>c.startsWith('plugin list'));
 assert.ok(lists.length&&lists.every(c=>c.includes('--marketplace codex-on-crack')));
 const adds=r.state.calls.filter(c=>c.startsWith('plugin add')).length;
 r=install();
 assert.equal(r.status,0,r.stderr);assert.equal(r.state.calls.filter(c=>c.startsWith('plugin add')).length,adds);
});

test('installer updates an earlier version and refuses a disabled plugin or another source',{skip},t=>{
 const old=(extra={})=>({pluginId:'codex-on-crack@codex-on-crack',version:'2.2.2',enabled:true,marketplaceSource:{sourceType:'local',source:ROOT},...extra});
 let r=run(t,{root:ROOT,installed:[old()]})('--core-only');
 assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/update from 2\.2\.2/);assert.equal(r.state.installed[0].version,versions['codex-on-crack']);
 r=run(t,{root:ROOT,installed:[old({enabled:false})]})();
 assert.equal(r.status,1);assert.equal(r.state.installed[0].version,'2.2.2');
 r=run(t,{root:os.tmpdir()})();
 assert.equal(r.status,1);assert.match(r.stderr,/different marketplace/);
});
