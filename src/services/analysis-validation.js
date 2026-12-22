export function validateAnalysis(content) {
  const raw=Array.isArray(content)&&content.every(x=>x?.type==='text'&&typeof x.text==='string')?content.map(x=>x.text).join(''):content;
  if(typeof raw!=='string')throw new Error('Invalid analysis response');
  const fenced=raw.trim().match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  let data;try{data=JSON.parse(fenced?fenced[1]:raw.trim())}catch{throw new Error('Invalid analysis JSON');}
  const validList=(v,min,max)=>Array.isArray(v)&&v.length>=min&&v.length<=max&&v.every(x=>typeof x==='string'&&x.trim().length>0&&x.length<=500);
  if(!data||typeof data!=='object'||!Number.isInteger(data.fitScore)||data.fitScore<0||data.fitScore>100||!validList(data.insights,1,5)||!validList(data.recommendations,1,3))throw new Error('Invalid analysis schema');
  return {fitScore:data.fitScore,insights:data.insights.map(s=>s.trim()),recommendations:data.recommendations.map(s=>s.trim())};
}
