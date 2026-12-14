// Read a bounded, explicitly registered CLI stream. Ignore text and cost fields.
import path from 'node:path';
import {readVerifiedSync} from './paths.mjs';
import {claude,windowsFor} from '../../plugins/codex-on-crack/skills/crack/scripts/lib/windows.mjs';

export function claudeWindows(file,id,now) {
  if(!file || !id) return [];
  try {
    const {data,stat}=readVerifiedSync([path.dirname(file)],file,{exact:file,maxBytes:8*1024*1024});
    if(!data.length || data.at(-1)!==10) return [];
    let last;
    for(const line of data.toString('utf8').split('\n')) {
      if(!line.trim())continue;
      const event=JSON.parse(line);
      if(event.session_id && event.session_id!==id)return [];
      if(event.type==='rate_limit_event')last=event;
    }
    if(last?.session_id!==id)return [];
    return windowsFor(claude(last,Math.floor(stat.mtimeMs/1000)),'claude',now).filter(row=>row.resetsAt>now);
  } catch {return [];}
}
