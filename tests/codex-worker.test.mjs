import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { prepareWorker, runWorker, waitWorker } from '../plugins/codex-on-crack/skills/crack/scripts/lib/codex-worker.mjs';
function fixture(t, scenario = 'ok') {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'isolated-worker-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home'); fs.mkdirSync(home);
  const config = 'model="gpt-6-astra"\n[model_providers.router]\nname="Router"\nbase_url="http://127.0.0.1:4202/v1"\nwire_api="responses"\n';
  fs.writeFileSync(path.join(home, 'config.toml'), config);
  const bin = path.join(root, 'fake-codex');
  fs.writeFileSync(bin, `#!${process.execPath}
let input='';process.stdin.on('data',c=>input+=c);process.stdin.on('end',()=>{
 const out=x=>console.log(JSON.stringify(x));
 out({type:'thread.started',thread_id:'fixture-thread'});
 if (${JSON.stringify(scenario)}==='hang') {setInterval(()=>{},1000);return;}
 if (${JSON.stringify(scenario)}==='error-hang') {out({type:'error',message:'fixture'});setInterval(()=>{},1000);return;}
 if (${JSON.stringify(scenario)}==='fail') {out({type:'turn.failed'});process.exitCode=1;return;}
 if (${JSON.stringify(scenario)}==='partial') return;
 out({type:'item.completed',item:{type:'agent_message',text:'Verified fixture report'}});
 out({type:'turn.completed',usage:{input_tokens:100,cached_input_tokens:80,output_tokens:20}});
});`, { mode: 0o700 });
  const env = { ...process.env, CODEX_HOME: home, OPENAI_BASE_URL: 'https://wrong.invalid' };
  const request = { version: 1, prompt: 'Implement the scoped task and test it.', workspace: root, model: 'deepseek/fixture', provider: 'router', sandbox: 'workspace-write', timeoutSeconds: 5 };
  return { root, home, config, bin, env, request, runDir: path.join(root, 'run') };
}
test('provider override is worker-only, endpoints never leak into args, parent config is untouched', t => {
 const f=fixture(t);const before=fs.readFileSync(path.join(f.home,'config.toml'),'utf8');const p=prepareWorker(f.request,{env:f.env});
 assert.ok(p.args.includes('model_provider="router"'));assert.ok(p.args.includes('agents.enabled=false'));
 assert.ok(p.args.includes('never'));assert.ok(p.args.includes('workspace-write'));
 assert.equal(p.env.OPENAI_BASE_URL,undefined);assert.equal(f.env.OPENAI_BASE_URL,'https://wrong.invalid');
 assert.ok(!p.args.join(' ').includes('4202'));assert.ok(p.prompt.includes('required checks'));
 assert.equal(fs.readFileSync(path.join(f.home,'config.toml'),'utf8'),before);
});
test('unsafe provider, sandbox, missing config, global override and unbounded requests fail before launch', t => {
 const f=fixture(t);
 for(const change of [{provider:'openai'},{provider:'absent'},{sandbox:'danger-full-access'},{timeoutSeconds:0},{timeoutSeconds:14401},{prompt:''},{workspace:'relative'}]) assert.throws(()=>prepareWorker({...f.request,...change},{env:f.env}));
 fs.writeFileSync(path.join(f.home,'config.toml'),f.config.replace('127.0.0.1','remote.invalid'));
 assert.throws(()=>prepareWorker(f.request,{env:f.env}),/loopback/);
 fs.writeFileSync(path.join(f.home,'config.toml'),'openai_base_url="http://127.0.0.1:4202/v1"\n'+f.config);
 assert.throws(()=>prepareWorker(f.request,{env:f.env}),/global Router/);
 assert.equal(fs.existsSync(f.runDir),false);
});
test('worker completion keeps usage, report, identity, and parent settings without claiming serving identity', async t => {
 const f=fixture(t);const result=await runWorker(f.request,f);
 assert.equal(result.status,'completed');assert.equal(result.threadId,'fixture-thread');assert.equal(result.runtimeModelVerified,false);
 assert.deepEqual(result.usage,{input_tokens:100,cached_input_tokens:80,output_tokens:20});assert.ok(result.elapsedMs>=0);
 assert.equal(fs.readFileSync(path.join(f.runDir,'report.txt'),'utf8'),'Verified fixture report');
 assert.equal(fs.readFileSync(path.join(f.home,'config.toml'),'utf8'),f.config);
 assert.equal((await waitWorker(f.runDir,{timeoutSeconds:0})).status,'completed');
 await assert.rejects(runWorker(f.request,f),/EEXIST/);
});
test('failure and missing completion never appear successful or silently retry', async t => {
 for(const scenario of ['fail','partial']) {const f=fixture(t,scenario);const r=await runWorker(f.request,f);assert.equal(r.status,'failed');assert.equal(r.usage,null);}
});
test('deadline terminates owned workers even after a provider error', async t => {
 const f=fixture(t,'error-hang');const r=await runWorker({...f.request,timeoutSeconds:1},f);
 assert.equal(r.status,'timed_out');assert.ok(r.elapsedMs<5000);
});
test('abort stops the worker and records cancellation', async t => {
 const f=fixture(t,'hang');const c=new AbortController();const promise=runWorker(f.request,{...f,signal:c.signal});setTimeout(()=>c.abort(),100);
 assert.equal((await promise).status,'cancelled');
});
test('wait holds in one process until terminal instead of waking the lead to poll', async t => {
 const f=fixture(t);fs.mkdirSync(f.runDir);fs.writeFileSync(path.join(f.runDir,'status.json'),JSON.stringify({status:'running'}));
 setTimeout(()=>fs.writeFileSync(path.join(f.runDir,'status.json'),JSON.stringify({status:'completed'})),50);
 assert.equal((await waitWorker(f.runDir,{timeoutSeconds:1,intervalMs:10})).status,'completed');
 await assert.rejects(waitWorker(f.runDir,{timeoutSeconds:3600}),/0–60/);
});

test('installed Codex CLI sends only worker requests to the isolated provider', async t => {
 const binary=process.env.CODEX_BIN || 'codex';
 if(spawnSync(binary,['--version'],{encoding:'utf8'}).status!==0){t.skip('Codex CLI unavailable');return;}
 const f=fixture(t);spawnSync('git',['init','-q',f.root]);
 const calls=[];
 const server=http.createServer((req,res)=>{let body='';req.on('data',c=>body+=c);req.on('end',()=>{
  const data=JSON.parse(body);calls.push(data);
  const item={id:'msg_fixture',type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'Fixture acceptance passed.',annotations:[]}]};
  const events=[{type:'response.created',response:{id:'resp_fixture',status:'in_progress',model:data.model,output:[]}},
   {type:'response.output_item.added',output_index:0,item:{...item,status:'in_progress',content:[]}},
   {type:'response.output_text.delta',output_index:0,content_index:0,item_id:item.id,delta:'Fixture acceptance passed.'},
   {type:'response.output_item.done',output_index:0,item},
   {type:'response.completed',response:{id:'resp_fixture',status:'completed',model:data.model,output:[item],usage:{input_tokens:12,output_tokens:4,total_tokens:16}}}];
  res.writeHead(200,{'content-type':'text/event-stream'});res.end(events.map(e=>'data: '+JSON.stringify(e)+'\n\n').join(''));
 });});
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 t.after(()=>{server.closeAllConnections();server.close();});
 const config=f.config.replace('4202',String(server.address().port))+'supports_websockets=false\nrequest_max_retries=0\nstream_max_retries=0\n[mcp_servers.sample]\ncommand="missing-test-mcp"\n'+`[projects.${JSON.stringify(f.root)}]\ntrust_level="trusted"\n`;
 fs.writeFileSync(path.join(f.home,'config.toml'),config);
 const env={...f.env};delete env.OPENAI_API_KEY;delete env.CODEX_API_KEY;
 const result=await runWorker({...f.request,toolProfile:'workspace',timeoutSeconds:30},{...f,bin:binary,env});
 assert.equal(result.status,'completed',JSON.stringify(result));assert.equal(calls.length,1);assert.equal(calls[0].model,f.request.model);
 assert.ok(!(calls[0].tools || []).some(tool => /spawn_agent|send_message_to_thread/.test(tool.name || '')));
 assert.equal(fs.readFileSync(path.join(f.home,'config.toml'),'utf8'),config);
 assert.match(fs.readFileSync(path.join(f.runDir,'report.txt'),'utf8'),/Fixture acceptance passed/);
});

test('workspace tools omit configured MCP and plugins only in the child', t => {
 const f=fixture(t);const original=f.config+'[mcp_servers.sample]\ncommand="missing-test-mcp"\n';
 fs.writeFileSync(path.join(f.home,'config.toml'),original);
 const prepared=prepareWorker({...f.request,toolProfile:'workspace'},{env:f.env});
 assert.ok(prepared.args.includes('features.apps=false'));
 assert.ok(prepared.args.includes('features.plugins=false'));
 assert.ok(prepared.args.includes('mcp_servers.sample.enabled=false'));
 assert.equal(fs.readFileSync(path.join(f.home,'config.toml'),'utf8'),original);
 assert.ok(!prepareWorker(f.request,{env:f.env}).args.includes('features.apps=false'));
 assert.throws(()=>prepareWorker({...f.request,toolProfile:'unknown'},{env:f.env}),/tool profile/);
});
