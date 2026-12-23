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
// Viewer enrollment is opt-in. Generate a separate 32-byte random base64url token.
const digest=s=>createHash('sha256').update(s).digest();
const equalSecret=(a,b)=>timingSafeEqual(digest(a),digest(b));
export function parseCredential(header){
  if(typeof header!=='string'||header.length>4096)return null;
  const bearer=/^Bearer ([^\s,]+)$/i.exec(header);
  if(bearer)return {candidate:bearer[1],role:null};
  const basic=/^Basic ([A-Za-z0-9+/]+={0,2})$/i.exec(header);
  if(!basic)return null;
  const decoded=Buffer.from(basic[1],'base64');
  if(decoded.toString('base64')!==basic[1])return null;
  const value=decoded.toString('utf8');
  if(!Buffer.from(value,'utf8').equals(decoded))return null;
  const match=/^(admin|viewer):([^\r\n]+)$/.exec(value);
  if(!match)return null;
  return {candidate:match[2],role:match[1]==='admin'?'owner':'viewer'};
}
export function dashboardCredentials(env=process.env){
  const owner=env.DASHBOARD_TOKEN;
  if(typeof owner!=='string'||owner.length<32)return {owner:null,viewer:null};
  const configuredViewer=env.DASHBOARD_VIEWER_TOKEN;
  const viewer=typeof configuredViewer==='string'&&/^[A-Za-z0-9_-]{43,128}$/.test(configuredViewer)&&!equalSecret(configuredViewer,owner)?configuredViewer:null;
  return {owner,viewer};
}
export function hasDuplicateHeader(req,name){
  return Array.isArray(req.rawHeaders)&&req.rawHeaders.filter((v,i)=>i%2===0&&v.toLowerCase()===name).length>1;
}
export function verifiedDashboardRole(credential,env=process.env){
  const {owner,viewer}=dashboardCredentials(env);
  if(!owner||!credential||typeof credential.candidate!=='string'||credential.candidate.length>4096)return null;
  const ownerMatch=equalSecret(credential.candidate,owner);
  const viewerMatch=viewer!==null&&equalSecret(credential.candidate,viewer);
  if(ownerMatch&&credential.role!=='viewer')return 'owner';
  if(viewerMatch&&credential.role!=='owner')return 'viewer';
  return null;
}
export function dashboardAuth(env=process.env,{allowViewer=false}={}){
  return (req,res,next)=>{
    res.set('Cache-Control','no-store');
    if(!dashboardCredentials(env).owner)return res.status(503).send('Dashboard access is not configured');
    const credential=hasDuplicateHeader(req,'authorization')?null:parseCredential(req.get('authorization'));
    const role=verifiedDashboardRole(credential,env);
    if(!role){res.set('WWW-Authenticate','Basic realm="Slack Agent Dashboard"');return res.status(401).send('Unauthorized');}
    if(role==='viewer'&&!allowViewer)return res.status(403).send('Forbidden');
    req.dashboardRole=role;
    return next();
  };
}
// Basic credentials can be sent by browsers automatically. Keep the non-simple
// explicit header gate and reject cross-origin browser requests even with it.
export function dashboardMutationGuard(req,res,next){
  const site=req.get('sec-fetch-site');
  if(req.get('x-agent-check')!=='run'||(site!==undefined&&site!=='same-origin'))return res.sendStatus(403);
  return next();
}
export function parseTrialUrl(raw){try{const url=new URL(raw);return url.protocol==='https:' && !url.username&&!url.password ? url.href : null;}catch{return null;}}
