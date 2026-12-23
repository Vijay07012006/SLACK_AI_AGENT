import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

// Reviewed public documentation only. Explicit line selections exclude
// source code blocks, credentials, provider setup URLs and private records.
const revision='2a2d830cf36e0cdd03fa087e68186c198c64dabd';
const selected={
 'durable-workflows.md':[[3,3],[24,26],[28,28],[32,33],[34,34],[35,35],[37,37],[41,42],[43,43],[44,44],[45,45]],
 'visual-workflow-designer.md':[[3,3],[7,8],[9,10],[12,12],[26,26],[28,28]],
 'github-release-events.md':[[3,3],[16,16],[17,17],[18,18],[19,19],[20,20],[21,21],[25,25],[32,32]],
 'owner-passkeys.md':[[3,3],[7,7],[8,8],[9,9],[10,10],[11,11]],
 'project-knowledge.md':[[3,3],[7,7],[8,8],[9,9],[10,10],[11,11],[15,16],[19,19]],
 'observability-incident-center.md':[[3,3],[13,16],[17,17],[19,19],[23,23],[25,25],[27,27]],
 'tenant-access.md':[[3,3],[21,25],[27,27],[31,32],[33,33],[34,34],[35,37],[41,41],[64,64]],
 'data-governance.md':[[53,53],[54,54],[55,55],[56,56],[68,68]],
 'controlled-workflow-execution.md':[[3,3],[7,8],[10,10],[14,14],[16,16],[18,18]],
 'security-reliability-center.md':[[3,3],[8,8],[9,9],[10,10],[11,11],[13,13],[17,17],[19,19]],
 'workspace-preferences.md':[[3,3],[7,7],[9,9],[13,14],[15,16]],
 'agent-evaluation.md':[[3,8],[12,16],[18,22],[26,30],[31,38],[40,41]],
 'durable-incident-management.md':[[3,8],[12,15],[17,25],[27,36],[38,41]],
 'persistent-observability.md':[[3,10],[12,19],[23,30],[32,34]],
 'connector-catalog.md':[[3,7],[11,19],[21,31],[33,36]],
 'slack-oauth-readiness.md':[[3,8],[12,15],[27,35],[40,42],[46,53],[54,58],[60,65],[66,72],[74,77]],
 'grounded-project-search.md':[[3,3],[7,8],[27,27],[29,29],[31,33],[37,37]]
};
const root=fileURLToPath(new URL('../',import.meta.url)),sources=[],passages=[];
for(const [file,ranges] of Object.entries(selected)){
 const path='docs/'+file,raw=execFileSync('git',['show',revision+':'+path],{cwd:root,encoding:'utf8',maxBuffer:200000});
 const lines=raw.split('\n'),title=lines[0].replace(/^#\s*/,'');
 sources.push({path,sha256:createHash('sha256').update(raw).digest('hex')});
 for(const [start,end] of ranges){
  if(start<1||end<start||end>lines.length)throw Error('Invalid reviewed range');
  const text=lines.slice(start-1,end).join('\n').trim();
  if(!text||text.length>1500||text.includes('```')||/https:\/\/[^\s)]*@|(?:xox[aboprs]-|gh[pousr]_|sk-[A-Za-z0-9]{16,})|-----BEGIN [A-Z ]*PRIVATE KEY-----/i.test(text))throw Error('Unsafe or oversized reviewed passage '+path+':'+start);
  const heading=lines.slice(0,start-1).reverse().find(line=>/^#{1,3} /.test(line))?.replace(/^#+ /,'')??title;
  passages.push({id:'doc-'+(passages.length+1),path,title,heading,start,end,text});
 }
}
const value=JSON.stringify({revision,sources,passages},null,2)+'\n';
const target=fileURLToPath(new URL('../src/knowledge/reviewed-catalog.json',import.meta.url));
if(process.argv.length===3&&process.argv[2]==='--check'){if(readFileSync(target,'utf8')!==value)throw Error('Reviewed catalog drift');}
else if(process.argv.length===2)writeFileSync(target,value,{mode:0o644});
else throw Error('Usage: node scripts/build-reviewed-knowledge.js [--check]');
console.log(sources.length+' pinned public sources; '+passages.length+' reviewed passages');
