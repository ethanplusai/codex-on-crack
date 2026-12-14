import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {connectSession} from '../src/connect.mjs';
import {loadPanelConfig,validatePanelConfig} from '../src/config.mjs';
import {PanelController} from '../src/controller.mjs';
const row=(type,payload,n=0)=>JSON.stringify({type,payload,timestamp:`2026-10-02T00:00:${String(n).padStart(2,'0')}.000Z`})+'\n';
function setup(t){const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'panel-session-')));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const workspace=path.join(dir,'project');fs.mkdirSync(workspace);const file=path.join(dir,'session.jsonl');fs.writeFileSync(file,row('session_meta',{id:'private-thread',cwd:workspace}));return {dir,workspace,file,configPath:path.join(dir,'panel.json')};}
test('host-only session appears before delegation, tails activity and counters without double counting',async t=>{
 const f=setup(t);connectSession({...f,details:true,label:'Creative research'});
 fs.appendFileSync(f.file,row('turn_context',{model:'gpt-6-astra'},1)+row('event_msg',{type:'task_started'},2)+row('response_item',{type:'function_call',name:'update_plan',call_id:'plan',arguments:JSON.stringify({plan:[{step:'Study references',status:'in_progress'}]})},3)+row('response_item',{type:'function_call_output',call_id:'plan',output:'done'},4)+row('token_usage_record',{thread_token_usage:{input_tokens:100,cached_input_tokens:80,output_tokens:10}},5));
 const c=new PanelController({config:loadPanelConfig(f.configPath),doctor:()=>({})});t.after(()=>c.close());
 let s=await c.snapshot();assert.equal(s.runs.length,1);const r=s.runs[0];assert.equal(r.kind,'session');assert.equal(r.state,'running-observed');assert.equal(r.model,'gpt-6-astra');assert.equal(r.plan[0].step,'Study references');assert.equal(r.actions.cancel.allowed,false);assert.equal(r.usage.models[0].inputTokens,20);assert.equal(r.usage.models[0].cacheReadInputTokens,80);assert.ok(r.activity.some(a=>a.type==='tool.finished'));assert.ok(!JSON.stringify(s).includes(f.file));assert.ok(!JSON.stringify(s).includes('private-thread'));
 await Promise.all([c.snapshot(),c.snapshot()]);s=await c.snapshot();assert.equal(s.runs[0].usage.models[0].outputTokens,10);
 fs.appendFileSync(f.file,row('event_msg',{type:'item_completed',item:{type:'McpToolCall',id:'browser',tool:'browser',status:'completed',arguments:'SECRET',result:'SECRET'}},6)+row('event_msg',{type:'task_complete'},7));
 s=await c.snapshot();assert.equal(s.runs[0].state,'idle');assert.ok(s.runs[0].activity.some(e=>e.text.includes('browser')));assert.ok(!JSON.stringify(s).includes('SECRET'));
 fs.unlinkSync(f.file);fs.symlinkSync('/etc/passwd',f.file);s=await c.snapshot();assert.equal(s.runs[0].state,'unavailable');assert.ok(s.runs[0].errors.length);
});
test('connect preserves config, validates workspace identity and refuses symlink sources',t=>{
 const f=setup(t);connectSession(f);const before=loadPanelConfig(f.configPath);connectSession({...f,label:'Host'});const after=loadPanelConfig(f.configPath);assert.deepEqual(before.launch,after.launch);assert.equal(after.sessions.length,1);assert.ok(fs.readdirSync(f.dir).some(n=>n.includes('before-connect')));
 assert.throws(()=>connectSession({...f,workspace:f.dir}),/match/);
 const link=path.join(f.dir,'link.jsonl');fs.symlinkSync(f.file,link);assert.throws(()=>connectSession({...f,file:link}),/canonical/);
 const raw=JSON.parse(fs.readFileSync(f.configPath));raw.sessions[0].command='echo bad';assert.equal(validatePanelConfig(raw).ok,false);
});

test('native dispatch retains the original lead, respects detail settings and links only matching children',async t=>{
 const f=setup(t);
 connectSession({...f,details:true});
 fs.appendFileSync(f.file,row('turn_context',{model:'gpt-6.3-astra'},1)+
   row('response_item',{type:'function_call',name:'spawn_agent',call_id:'w',arguments:JSON.stringify({task_name:'Layout',message:'Check narrow screens'})},2)+
   row('response_item',{type:'function_call_output',call_id:'w',output:JSON.stringify({agent_id:'worker-id'})},3)+
   row('turn_context',{model:'other'},4));
 const child=path.join(f.dir,'child.jsonl');
 fs.writeFileSync(child,row('session_meta',{id:'worker-id',parent_session_id:'private-thread'},1)+
   row('turn_context',{model:'worker-model'},2)+row('event_msg',{type:'task_complete'},3));
 const config=loadPanelConfig(f.configPath);
 config.sessions.push({...config.sessions[0],id:'child',file:child});
 const c=new PanelController({config,doctor:()=>({})});t.after(()=>c.close());
 const agent=async()=> (await c.snapshot()).runs[0].agents.find(a=>!a.isSource);
 const a=await agent();
 assert.equal(a.delegatedBy,'gpt-6.3-astra');
 assert.equal(a.assignment,'Check narrow screens');
 assert.equal(a.status,'Returned · awaiting review');
 assert.equal(a.model,'worker-model');
 config.sessions[0].details=false;
 config.sessions[1].workspace='separate';
 const hidden=await agent();
 assert.equal(hidden.assignment,null);
 assert.equal(hidden.title,'Worker');
 assert.equal(hidden.model,'Unknown');
});

test('100 registered sources isolate receipts across concurrent polling and restart',async t=>{
 const {SessionObserver}=await import('../src/sessions.mjs');
 const {createHash}=await import('node:crypto');
 const {dir}=setup(t);
 const entries=Array.from({length:100},(_,i)=>({
   id:'source-'+i,file:path.join(dir,i+'.jsonl'),workspace:'w'+(i%4),details:false
 }));
 const message=i=>'[relay:'+i.toString(16).padStart(32,'0')+'] synthetic-private-task';
 const digest=i=>createHash('sha256').update(message(i)).digest('hex');
 const event=(type,i,extra={})=>row('event_msg',{type,turn_id:'turn-'+i,...extra},2);
 const start=i=>event('task_started',i)+event('user_message',i,{message:message(i)});
 entries.forEach(({file},i)=>fs.writeFileSync(file,row('session_meta',{id:'test-thread-'+i})+start(i)));
 const observer=new SessionObserver();
 const read=(o=observer)=>o.snapshot(entries,[],()=>new Date());
 const verify=(runs,state)=>{
   assert.equal(runs.length,100);
   runs.forEach((r,i)=>assert.deepEqual(r.relayReceipts,[{digest:digest(i),state:state(i)}]));
   assert.doesNotMatch(JSON.stringify(runs),/synthetic-private|test-thread-|\[relay:|turn-\d/);
 };
 verify(await read(),()=> 'received');
 entries.forEach(({file},i)=>{
   const finish=n=>event('task_complete',n,{last_agent_message:'synthetic-private-answer'});
   const outcomes=[finish(i),event('turn_aborted',i),event('task_complete',i),
     finish(i+100),finish(i)+start(i)+finish(i),
     event('user_message',i,{message:'another request'})+finish(i)];
   fs.appendFileSync(file,outcomes[i%outcomes.length]);
 });
 const state=i=>['replied','cancelled','ended','received','duplicate','received'][i%6];
 for(const runs of await Promise.all([read(),read(),read()]))verify(runs,state);
 verify(await read(new SessionObserver()),state);
});

test('relay observation ignores quoted tags, missing turns and tool output and bounds receipt history',async t=>{
 const {SessionObserver}=await import('../src/sessions.mjs');
 const {file}=setup(t);
 const message=i=>'[relay:'+String(i).padStart(32,'0')+'] synthetic-private-task';
 const observer=new SessionObserver();
 const read=async()=> (await observer.snapshot([{file,id:'one',details:false}],[],()=>new Date()))[0];
 const event=(type,i,extra={})=>row('event_msg',{type,turn_id:String(i),...extra},2);
 fs.appendFileSync(file,event('user_message',0,{message:message(0)})+
   event('task_started',1)+event('user_message',1,{message:'quote '+message(1)})+
   event('task_started',2)+event('user_message',3,{message:message(2)})+
   row('response_item',{type:'function_call_output',output:message(3)}));
 assert.deepEqual((await read()).relayReceipts,[]);
 for(let i=4;i<34;i++)fs.appendFileSync(file,event('task_started',i)+event('user_message',i,{message:message(i)})+event('task_complete',i));
 assert.equal((await read()).relayReceipts.length,16);
 fs.appendFileSync(file,'{"partial":');
 assert.deepEqual((await read()).relayReceipts,[]);
});

test('typed user items match by turn, handle mirrored events and report terminal errors privately',async t=>{
 const {SessionObserver}=await import('../src/sessions.mjs');
 const {file}=setup(t);
 const observer=new SessionObserver();
 const read=async()=> (await observer.snapshot([{file,id:'one',details:false}],[],()=>new Date()))[0];
 const emit=(type,data={})=>fs.appendFileSync(file,row('event_msg',{type,turn_id:'example',...data},1));
 const message='[relay:'+'a'.repeat(32)+'] private-example';
 emit('task_started');
 emit('item_completed',{item:{type:'UserMessage',content:[{type:'text',text:message}]}});
 assert.equal((await read()).relayReceipts[0].state,'received');
 emit('user_message',{message});
 emit('task_complete',{error:{message:'private-example'},last_agent_message:'private-example'});
 const run=await read();
 assert.equal(run.state,'failed');
 assert.equal(run.relayReceipts[0].state,'failed');
 assert.doesNotMatch(JSON.stringify(run),/private-example/);
 emit('task_started');
 emit('item_completed',{item:{type:'UserMessage',content:[{type:'text',text:message.replace('aaa','bbb')}]}});
 emit('task_complete',{error:null,last_agent_message:'private-example'});
 assert.equal((await read()).relayReceipts[1].state,'replied');
});

test('Claude Code source verifies workspace, isolates tool output and matches only the tagged turn',async t=>{
 const f=setup(t);
 const sessionId='00000000-1111-4222-8333-000000000000';
 const file=path.join(f.dir,sessionId+'.jsonl');
 const append=(type,content,extra={},fields={})=>fs.appendFileSync(file,JSON.stringify({
   sessionId,cwd:f.workspace,type,timestamp:new Date().toISOString(),
   message:{role:type,content,...extra},...fields
 })+'\n');
 const message='[relay:'+'d'.repeat(32)+'] synthetic-private-instruction';
 append('user',message);
 assert.throws(()=>connectSession({...f,workspace:f.dir,file,provider:'claude'}),/workspace/);
 connectSession({...f,file,provider:'claude'});
 const config=loadPanelConfig(f.configPath);
 const c=new PanelController({config,doctor:()=>({})});t.after(()=>c.close());
 const read=async()=> (await c.snapshot()).runs[0];
 const active=await read();
 assert.equal(active.provider,'claude');
 assert.equal(active.state,'running-observed');
 append('assistant',[{type:'tool_use'}],{model:'claude-opus-5-5',stop_reason:'tool_use'});
 append('user',[{type:'tool_result',content:message}]);
 assert.equal((await read()).relayReceipts[0].state,'received');
 append('assistant',[{type:'thinking'}],{model:'claude-opus-5-5',stop_reason:'end_turn'});
 assert.equal((await read()).relayReceipts[0].state,'received');
 append('assistant',[{type:'text',text:'synthetic-private-answer'}],{model:'claude-opus-5-5',stop_reason:'end_turn'});
 const finished=await read();
 assert.equal(finished.state,'idle');
 assert.equal(finished.relayReceipts[0].state,'replied');
 assert.equal(finished.model,'claude-opus-5-5');
 assert.doesNotMatch(JSON.stringify(finished),/synthetic-private|00000000-1111/);
 append('user','synthetic-private-second',{}, {sessionId:'mismatch'});
 assert.ok((await read()).errors.length);
});

test('Claude usage stream must belong to this session, report included usage and exclude text',async t=>{
 const {claudeWindows}=await import('../src/claude-windows.mjs');
 const {dir}=setup(t);
 const file=path.join(dir,'usage.jsonl'),now=Math.floor(Date.now()/1000);
 const info={status:'allowed',isUsingOverage:false,unifiedWindows:{seven_day:{resetsAt:now+900,utilization:0.15}}};
 const write=()=>fs.writeFileSync(file,JSON.stringify({type:'rate_limit_event',session_id:'id',rate_limit_info:info,extra:'private'})+'\n');
 write();
 const windows=claudeWindows(file,'id',now+1);
 assert.equal(windows[0].used,15);
 assert.doesNotMatch(JSON.stringify(windows),/private/);
 assert.deepEqual(claudeWindows(file,'different',now+1),[]);
 assert.deepEqual(claudeWindows(file,'id',now+1000),[]);
 info.isUsingOverage=true;write();
 assert.deepEqual(claudeWindows(file,'id',now+1),[]);
});
