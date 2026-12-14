// A reservation survives loss of either the view or the MCP process. Only the
// target log can establish receipt. Reading a reservation never sends work.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {PanelError,readVerifiedSync,writeExclusiveSync,sha256} from './paths.mjs';

const conflict=()=>new PanelError('relay_changed','Request or thread changed. Refresh and review the target.',409);
const sourceOf=run=>run.kind==='session' && run.agents.find(a=>a.isSource);
function location(controller,run) {
  const source=sourceOf(run);
  const entry=controller.observedSessions.find(e=>e.id===run.id && e.workspace===run.workspaceId);
  const workspace=controller.sessionWorkspaces.find(w=>w.id===run.workspaceId);
  if (!entry || !workspace || !source || source.parent || !/^session-[a-f0-9]{16}$/.test(source.id)) return null;
  const binding=sha256(JSON.stringify([source.id,entry.id,entry.file,workspace.id,workspace.root,...(entry.provider==='claude'?['claude']:[])]));
  const file=path.join(controller.stateDir,'relay-'+sha256(source.id)+'.json');
  return {binding,file};
}

function read(controller,{file,binding}) {
  try {
    const {data}=readVerifiedSync([controller.stateDir],file,{exact:file,maxBytes:1024});
    const record=JSON.parse(data.toString('utf8'));
    if(record.version!==1 || record.binding!==binding ||
       typeof record.digest!=='string' || !/^[a-f0-9]{64}$/.test(record.digest) ||
       !['unknown','requested'].includes(record.state)) throw conflict();
    return {digest:record.digest,state:record.state};
  } catch(error) {
    if(error.code==='artifact_missing') return null;
    throw new PanelError('relay_unsafe','Cannot verify the saved request for this thread.',409);
  }
}

export function restoreRelays(controller,snapshot) {
  if(snapshot.provenance!=='real') return snapshot;
  for(const run of snapshot.runs) {
    const loc=location(controller,run);
    if(!loc) continue;
    try { run.relay=read(controller,loc); }
    catch { run.relay={state:'unknown'};run.errors.push('Saved request unavailable. Check the original thread.'); }
  }
  return snapshot;
}

export const workspaceKey=root=>'.workspace-'+sha256(root);

export function assertWorkspaceFree(controller,runs,root,except=null) {
  const ids=new Set(controller.sessionWorkspaces.filter(w=>w.root===root).map(w=>w.id));
  for(const run of runs) {
    if(!ids.has(run.workspaceId)||run===except) continue;
    const loc=location(controller,run);
    const current=loc && read(controller,loc);
    const outcome=current && run.relayReceipts?.find(r=>r.digest===current.digest)?.state;
    if(run.state.startsWith('running') || (run.kind==='session' && run.errors.length) ||
       (current && !['replied','ended','cancelled','failed'].includes(outcome)))
      throw new PanelError('workspace_busy','Another session may still be working here. Review the workspace or use a separate worktree.',409);
  }
}

export async function updateRelay(controller,{action,target,runId,workspaceId,last,digest,previous}) {
  const workspace=controller.sessionWorkspaces.find(w=>w.id===workspaceId);
  if(!workspace) throw conflict();
  controller.checkState();
  const guard=action==='reserve'?controller.leases.acquire(workspaceKey(workspace.root),{kind:'reserve'}):null;
  try {
    await applyRelay(controller,{action,target,runId,workspaceId,last,digest,previous},workspace.root);
  } finally {if(guard) controller.leases.release(guard);}
}

async function applyRelay(controller,{action,target,runId,workspaceId,last,digest,previous},root) {
  const snapshot=await controller.snapshot();
  if(!controller.sessionWorkspaces.some(w=>w.id===workspaceId && w.root===root)) throw conflict();
  const matches=snapshot.runs.filter(r=>sourceOf(r)?.id===target);
  const run=matches[0];
  if(snapshot.provenance!=='real' || snapshot.readOnly || matches.length!==1 ||
     run.id!==runId || run.workspaceId!==workspaceId) throw conflict();
  const loc=location(controller,run);
  if(!loc) throw conflict();
  controller.checkState();
  const lease=controller.leases.acquire('.relay-'+target,{kind:'relay'});
  try {
    const current=read(controller,loc);
    const source=sourceOf(run);
    if(action==='reserve') {
      assertWorkspaceFree(controller,snapshot.runs,root,run);
      const age=Date.parse(snapshot.generatedAt)-Date.parse(source.last);
      const outcome=run.relayReceipts?.find(r=>r.digest===current?.digest)?.state;
      if((current?.digest??null)!==previous || (current && !['replied','ended','failed','cancelled'].includes(outcome)) ||
         run.relayReceipts?.some(r=>r.digest===digest) || run.state!=='idle' || run.errors.length ||
         run.failureKind || source.last!==last || !(age>=0 && age<=600000) ||
         run.agents.some(a=>a.verification==='failed'||a.status==='Failed') ||
         snapshot.reviews.some(r=>r.run===runId && r.state==='ready_for_review')) throw conflict();
    } else {
      if(current?.digest!==digest) throw conflict();
      if(action==='dismiss') {
        if(run.state!=='idle'||run.errors.length||last!==source.last) throw conflict();
        fs.unlinkSync(loc.file);
        return;
      }
      if(action!=='accept') throw conflict();
    }
    const record={version:1,binding:loc.binding,digest,state:action==='reserve'?'unknown':'requested'};
    const tmp=loc.file+'.'+crypto.randomUUID()+'.tmp';
    writeExclusiveSync(tmp,JSON.stringify(record)+'\n');
    try { fs.renameSync(tmp,loc.file); }
    finally { fs.rmSync(tmp,{force:true}); }
  } finally { controller.leases.release(lease); }
}
