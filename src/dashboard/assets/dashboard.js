'use strict';
(function(){
 const c=document.getElementById('controls'),b=document.getElementById('member-rows'),root=document.getElementById('main');if(!c||!b||!root)return;
 const q=document.getElementById('member-search'),f=document.getElementById('score-filter'),status=document.getElementById('status-filter'),sort=document.getElementById('member-sort'),reset=document.getElementById('reset-filter'),empty=document.getElementById('empty-row'),count=document.getElementById('result-count');
 const buttons=Array.from(document.querySelectorAll('.bucket[data-filter]')), collator=new Intl.Collator('en',{sensitivity:'base',numeric:true});
 const rows=Array.from(b.querySelectorAll('.member-row')).map((row,i)=>({row,i,name:row.querySelector('.member-name').textContent,role:row.querySelector('.member-role').textContent,score:Number(row.dataset.score),date:Number(row.dataset.date),review:row.dataset.review,crm:row.dataset.crm}));
 const threshold=Number(root.dataset.threshold);
 function inRange(v,s){if(s==='all')return true;if(s==='high')return v>=threshold;const m=/^(\d+)-(\d+)$/.exec(s);return !!m&&v>=Number(m[1])&&v<=Number(m[2]);}
 function apply(){const term=q.value.trim().toLocaleLowerCase(),s=status.value;let visible=0;const compare={recent:(a,z)=>z.date-a.date,desc:(a,z)=>z.score-a.score,asc:(a,z)=>a.score-z.score,name:(a,z)=>collator.compare(a.name,z.name)}[sort.value]??((a,z)=>a.i-z.i);
 for(const x of rows.slice().sort((a,z)=>compare(a,z)||a.i-z.i)){const match=(!term||(x.name+' '+x.role).toLocaleLowerCase().includes(term))&&inRange(x.score,f.value)&&(s==='all'||s===x.review||s==='crm-'+x.crm);x.row.hidden=!match;visible+=Number(match);b.insertBefore(x.row,empty);}
 empty.hidden=visible>0;count.textContent=visible+' of '+rows.length+' shown';for(const button of buttons)button.setAttribute('aria-pressed',String(button.dataset.filter===f.value));}
 c.disabled=false;for(const button of buttons){button.disabled=false;button.addEventListener('click',()=>{f.value=f.value===button.dataset.filter?'all':button.dataset.filter;apply();});}
 q.addEventListener('input',apply);for(const x of [f,status,sort])x.addEventListener('change',apply);
 reset.addEventListener('click',()=>{q.value='';f.value='all';status.value='all';sort.value='recent';apply();q.focus();});apply();
})();
