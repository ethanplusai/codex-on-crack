// Project only lifecycle markers from an explicitly registered Claude Code log.
// Never treat tool results, thinking blocks or sidechains as a new user turn.
import path from 'node:path';
import {Adapter} from '../../plugins/codex-on-crack/skills/crack/viewer/src/adapter.mjs';
import {safeModelLabel} from '../../plugins/codex-on-crack/skills/crack/viewer/src/model.mjs';

export function claudeIdentity(file,root,row) {
  const id=path.basename(file,'.jsonl');
  return /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id) &&
    row?.sessionId===id && row.cwd===root && row.isSidechain!==true;
}

export class ClaudeSession extends Adapter {
  constructor(file,root,index) {
    super({source:'claude-'+index});
    this.file=file;
    this.root=root;
  }
  ingest(row,line) {
    if(!['user','assistant'].includes(row?.type)) return;
    if(!claudeIdentity(this.file,this.root,row) || !Number.isFinite(Date.parse(row.timestamp))) {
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
      this.turn=String(line);
      this.emit('agent.started',{},at);
      this.observeRelay({type:'task_started',turn_id:this.turn});
      const text=typeof content==='string'?content:
        Array.isArray(content)&&content.length===1&&content[0]?.type==='text'?content[0].text:null;
      this.observeRelay({type:'user_message',turn_id:this.turn,message:text});
      return;
    }
    const model=safeModelLabel(message.model);
    if(model!=='Unknown' && model!==this.model){
      this.model=model;
      this.emit('model.observed',{model},at);
    }
    const failed=row.isApiErrorMessage===true || ['refusal','max_tokens'].includes(message.stop_reason);
    if(!failed && message.stop_reason!=='end_turn') return;
    const reply=Array.isArray(message.content) && message.content.some(p=>p?.type==='text' &&
      typeof p.text==='string' && p.text.trim());
    // A single message can have one end_turn row per block. A thinking
    // block alone cannot establish either completion or a visible reply.
    if(!failed && !reply && Array.isArray(message.content) && message.content.length &&
        message.content.every(part=>['thinking','redacted_thinking'].includes(part?.type))) return;
    if(!this.turn) return;
    this.observeRelay({type:'task_complete',turn_id:this.turn,error:failed?true:null,
      last_agent_message:reply?'present':null});
    this.turn=null;
    this.emit(failed?'agent.failed':'agent.returned',{},at);
  }
}
