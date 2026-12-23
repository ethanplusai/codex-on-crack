// Project only lifecycle markers from an explicitly registered Claude Code log.
// Never treat tool results, thinking blocks or sidechains as a new user turn.
import path from 'node:path';
import {Adapter} from '../../plugins/codex-on-crack/skills/crack/viewer/src/adapter.mjs';
import {isInsideRoot} from './paths.mjs';
import {safeModelLabel} from '../../plugins/codex-on-crack/skills/crack/viewer/src/model.mjs';

export function claudeIdentity(file,root,row) {
  const id=path.basename(file,'.jsonl');
  return /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id) &&
    row?.sessionId===id && row.cwd===root && row.isSidechain!==true;
}

// The recorded cwd follows the agent's shell, so later records may name a
// folder inside the workspace. The first record binds the session to its root.
function sameSession(file,root,row) {
  return claudeIdentity(file,root,{...row,cwd:root}) && isInsideRoot(root,row.cwd);
}

const plainText=content=>typeof content==='string'?content:
  Array.isArray(content)&&content.length===1&&content[0]?.type==='text'?content[0].text:null;

export class ClaudeSession extends Adapter {
  constructor(file,root,index) {
    super({source:'claude-'+index});
    this.file=file;
    this.root=root;
  }
  ingest(row,line) {
    if(!['user','assistant'].includes(row?.type)) return;
    if(!(this.id?sameSession:claudeIdentity)(this.file,this.root,row) || !Number.isFinite(Date.parse(row.timestamp))) {
      this.errors++;
      return;
    }
    const at=row.timestamp;
    this.seq=line;
    if(!this.id) {
      this.id=row.sessionId;
      this.emit('agent.created',{title:'Lead'},at);
    }
    const message=row.message;
    if(!message || message.role!==row.type) {this.errors++;return;}
    if(row.type==='user') {
      const content=message.content;
      if(Array.isArray(content) && content.some(part=>part?.type==='tool_result')) return;
      const text=plainText(content);
      // The client also records interrupts, local command output, compaction
      // summaries and added context as user rows. None is a person's new turn.
      if(/^\[Request interrupted by user[^\]]*\]$/.test(text??'')) return this.finish('turn_aborted','agent.cancelled',at);
      if(text?.startsWith('<local-command-stdout>') || text?.startsWith('<local-command-stderr>'))
        return this.finish('task_complete','agent.returned',at);
      if(row.isCompactSummary===true || text?.startsWith('<local-command-caveat>')) return;
      if(this.turn && (row.isMeta===true || /^<(?:system-reminder|task-notification)>/.test(text??''))) return;
      this.turn=String(line);
      this.emit('agent.started',{},at);
      this.observeRelay({type:'task_started',turn_id:this.turn});
      this.observeRelay({type:'user_message',turn_id:this.turn,message:text});
      return;
    }
    const model=safeModelLabel(message.model);
    if(model!=='Unknown' && model!==this.model){
      this.model=model;
      this.emit('model.observed',{model},at);
    }
    const failed=row.isApiErrorMessage===true || ['refusal','max_tokens'].includes(message.stop_reason);
    if(!failed && !['end_turn','stop_sequence'].includes(message.stop_reason)) return;
    const reply=Array.isArray(message.content) && message.content.some(p=>p?.type==='text' &&
      typeof p.text==='string' && p.text.trim());
    // A single message can have one end_turn row per block. A thinking
    // block alone cannot establish either completion or a visible reply.
    if(!failed && !reply && Array.isArray(message.content) && message.content.length &&
        message.content.every(part=>['thinking','redacted_thinking'].includes(part?.type))) return;
    this.finish('task_complete',failed?'agent.failed':'agent.returned',at,{error:failed?true:null,
      last_agent_message:reply?'present':null});
  }
  finish(type,event,at,outcome={}) {
    if(!this.turn) return;
    this.observeRelay({type,turn_id:this.turn,...outcome});
    this.turn=null;
    this.emit(event,{},at);
  }
}
