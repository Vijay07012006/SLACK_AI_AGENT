// Shared pure visual editor. No fetch, storage, provider credentials or
// workflow execution. Owner and fictional demo mount separate controllers.
(() => {
 const steps=Object.freeze(['database','release_evidence','recorded_diagnostics']);
 const catalog=Object.freeze({
  database:Object.freeze({title:'PostgreSQL',detail:'Connectivity · read only',tag:'Required'}),
  release_evidence:Object.freeze({title:'GitHub CI',detail:'Recorded signed evidence',tag:'Optional'}),
  recorded_diagnostics:Object.freeze({title:'Integrations',detail:'Recorded diagnostic history',tag:'Optional'})
 });
 const valid=x=>Array.isArray(x)&&x.length>=1&&x.length<=3&&x[0]==='database'&&Array.from(x).every(s=>steps.includes(s))&&new Set(x).size===x.length;
 const node=(tag,text,klass)=>{const e=document.createElement(tag);if(text!==undefined)e.textContent=text;if(klass)e.className=klass;return e;};
 function mount(root,{initial=steps,onChange=()=>{}}={}){
  if(!root||!valid(initial))return null;
  const graph=root.querySelector('[data-designer-graph]'),select=root.querySelector('[data-designer-select]'),add=root.querySelector('[data-designer-add]'),reset=root.querySelector('[data-designer-reset]'),status=root.querySelector('[data-designer-status]');
  if(!graph||!select||!add||!reset||!status)return null;
  let draft=[...initial],disabled=false,dragged=null;
  const focus=(element)=>element?.focus({preventScroll:true});
  function changed(message,focusKey,focusAction){
   draw();status.textContent=message+' · '+draft.length+' approved step'+(draft.length===1?'':'s')+'.';onChange([...draft]);
   if(focusKey&&focusAction){
    const next=Array.from(graph.querySelectorAll('button')).find(b=>b.dataset.step===focusKey&&b.dataset.action===focusAction&&!b.disabled);
    focus(next??Array.from(graph.querySelectorAll('button')).find(b=>b.dataset.step===focusKey&&!b.disabled)??(add.disabled?reset:add));
   }else if(focusAction==='add')focus(add.disabled?reset:add);
   else if(focusAction==='reset')focus(reset);
  }
  function move(key,target){
   if(disabled)return;const from=draft.indexOf(key);
   if(from<=0||target<=0||target>=draft.length||from===target)return;
   draft.splice(from,1);draft.splice(target,0,key);changed('Step reordered',key,target<from?'up':'down');
  }
  function control(label,key,action,callback,isDisabled=false){
   const b=node('button',label,'reset workflow-node-button');b.type='button';b.dataset.step=key;b.dataset.action=action;b.disabled=disabled||isDisabled;
   b.setAttribute('aria-label',label+' '+catalog[key].title);b.addEventListener('click',callback);return b;
  }
  function draw(){
   graph.replaceChildren();select.replaceChildren();
   const remaining=steps.filter(x=>!draft.includes(x));
   if(!remaining.length){const o=node('option','All available steps added');o.value='';select.append(o);}
   else for(const item of remaining){const o=node('option',catalog[item].title);o.value=item;select.append(o);}
   select.disabled=disabled||!remaining.length;add.disabled=disabled||!remaining.length;reset.disabled=disabled;
   for(const [index,key] of draft.entries()){
    const item=node('article',undefined,'workflow-node');item.setAttribute('role','listitem');item.dataset.node=key;
    const head=node('div',undefined,'workflow-node-head');head.append(node('span',String(index+1).padStart(2,'0'),'workflow-node-number'),node('span',catalog[key].tag,'tag'));
    item.append(head,node('h3',catalog[key].title),node('p',catalog[key].detail,'muted'));
    if(index>0){
     const buttons=node('div',undefined,'workflow-node-actions');
     buttons.append(control('Move earlier',key,'up',()=>move(key,index-1),index===1),control('Move later',key,'down',()=>move(key,index+1),index===draft.length-1),control('Remove',key,'remove',()=>{if(disabled)return;draft=draft.filter(x=>x!==key);changed('Step removed',null,'add');}));
     item.append(buttons);
     // Pointer drag is a convenience; equivalent keyboard buttons always exist.
     item.draggable=!disabled;
     item.addEventListener('dragstart',e=>{if(disabled)return;dragged=key;e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain','workflow-step');});
     item.addEventListener('dragend',()=>{dragged=null;});
     item.addEventListener('dragover',e=>{if(!disabled&&dragged){e.preventDefault();e.dataTransfer.dropEffect='move';}});
     item.addEventListener('drop',e=>{e.preventDefault();const d=dragged;dragged=null;if(d&&draft.includes(d))move(d,index);});
    }else item.append(node('p','Always first','workflow-node-required'));
    graph.append(item);
    if(index<draft.length-1){const connector=node('div','→','workflow-connector');connector.setAttribute('aria-hidden','true');graph.append(connector);}
   }
  }
  add.addEventListener('click',()=>{const key=select.value;if(!disabled&&steps.includes(key)&&!draft.includes(key)&&draft.length<3){draft.push(key);changed('Step added',null,'add');}});
  reset.addEventListener('click',()=>{if(!disabled){draft=[...steps];changed('Default design restored',null,'reset');}});
  draw();status.textContent=draft.length+' approved steps · execution order shown.';
  return {getSteps:()=>[...draft],setSteps:value=>{if(!valid(value))return false;draft=[...value];changed('Saved design loaded');return true;},setDisabled:value=>{disabled=value===true;dragged=null;draw();}};
 }
 window.SlackWorkflowDesigner=Object.freeze({mount});
})();
