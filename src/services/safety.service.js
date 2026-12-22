import { createHash, timingSafeEqual } from 'node:crypto';
export const escapeHTML = (value = '') => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function escapeSlack(value='',max=1000){
  let out='';
  for(const c of String(value??'')){
    const encoded=({'&':'&amp;','<':'&lt;','>':'&gt;'})[c]??c;
    if(out.length+encoded.length>max)break;
    out+=encoded;
  }
  return out;
}
export const validMemberId = id => typeof id === 'string' && /^[UW][A-Z0-9]+$/.test(id);
export const parseIds = value => new Set(String(value ?? '').split(',').map(s=>s.trim()).filter(validMemberId));
export function getThresholds(env=process.env) {
  const read=(name,fallback)=>{ const raw=env[name]; if(raw===undefined||raw==='')return fallback; if(!/^\d{1,3}$/.test(raw)||Number(raw)>100)throw new Error(`Invalid ${name}: expected integer 0..100`);return Number(raw);};
  const dm=read('AUTO_DM_THRESHOLD',85), sales=read('SALES_TAG_THRESHOLD',60); if(sales>dm)throw new Error('SALES_TAG_THRESHOLD must not exceed AUTO_DM_THRESHOLD'); return {dm,sales};
}
export function isOperator(userId,channelId,env=process.env){return Boolean(env.SLACK_PRIVATE_CHANNEL_ID && channelId===env.SLACK_PRIVATE_CHANNEL_ID && parseIds(env.SLACK_OPERATOR_IDS).has(userId));}
export function isAllowedDM(userId,env=process.env){return env.AUTO_DM_ENABLED==='true' && parseIds(env.SLACK_DM_OPT_IN_USER_IDS).has(userId);}
export function dashboardAuth(env=process.env){return (req,res,next)=>{res.set('Cache-Control','no-store');const token=env.DASHBOARD_TOKEN;if(!token||token.length<32)return res.status(503).send('Dashboard access is not configured');const header=req.get('authorization')||'';let candidate='';if(header.startsWith('Bearer '))candidate=header.slice(7);else if(header.startsWith('Basic ')){const auth=Buffer.from(header.slice(6),'base64').toString('utf8');if(auth.startsWith('admin:'))candidate=auth.slice(6);}const digest=s=>createHash('sha256').update(s).digest();if(!timingSafeEqual(digest(candidate),digest(token))){res.set('WWW-Authenticate','Basic realm="Slack Agent Dashboard"');return res.status(401).send('Unauthorized');}return next();};}
export function parseTrialUrl(raw){try{const url=new URL(raw);return url.protocol==='https:' && !url.username&&!url.password ? url.href : null;}catch{return null;}}
