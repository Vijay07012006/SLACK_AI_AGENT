import {dashboardAuth, dashboardCredentials, verifiedDashboardRole, parseCredential, hasDuplicateHeader} from './safety.service.js';
import {loginHeaders, renderLoginPage} from '../dashboard/login.js';

export const SESSION_COOKIE='__Host-slack-agent-session';
const SESSION_AGE=604800;
const validSession=value=>typeof value==="string"&&/^[A-Za-z0-9_-]{43}$/.test(value)&&Buffer.from(value,"base64url").length===32&&Buffer.from(value,"base64url").toString("base64url")===value;
export function privateHeaders(res){res.set('Cache-Control','no-store');res.set('Pragma','no-cache');res.set('X-Content-Type-Options','nosniff');res.set('Referrer-Policy','no-referrer');res.set('X-Frame-Options','DENY');res.set('Strict-Transport-Security','max-age=31536000');return res;}

export function dashboardOrigin(env=process.env){
  const raw=env.DASHBOARD_ORIGIN??env.RENDER_EXTERNAL_URL;
  if(typeof raw!=='string'||raw.length>2048)return null;
  try{
    const u=new URL(raw);
    return u.protocol==='https:'&&!u.username&&!u.password&&!u.search&&!u.hash&&u.pathname==='/'&&(raw===u.origin||raw===u.origin+'/')?u.origin:null;
  }catch{return null;}
}
export function readSessionCookie(req){
  const raw=req.get('cookie');
  if(raw===undefined)return {value:null};
  if(hasDuplicateHeader(req,'cookie')||typeof raw!=='string'||raw.length>8192)return {invalid:true};
  let value=null;
  for(const part of raw.split(';')){
    const [name,...rest]=part.trim().split('=');
    if(name.trim()!==SESSION_COOKIE)continue;
    if(name!==SESSION_COOKIE||value!==null||rest.length!==1||!validSession(rest[0]))return {invalid:true};
    value=rest[0];
  }
  return {value};
}
export function writeCookie(res,value){
  res.append('Set-Cookie',SESSION_COOKIE+'='+value+'; Path=/; Max-Age='+(value?SESSION_AGE:0)+'; HttpOnly; Secure; SameSite=Strict');
}
function isNavigation(req){
  const accept=req.get('accept')??'';
  return req.method==='GET'&&/\btext\/html\b/i.test(accept)&&(req.get('sec-fetch-mode')===undefined||req.get('sec-fetch-mode')==='navigate');
}
// Node fetch also adds Sec-Fetch-Mode: cors; by itself that is not a browser credential signal.
function browserRequest(req){return isNavigation(req)||req.get('sec-fetch-site')!==undefined||req.get('sec-fetch-dest')==='document';}
export function exactOrigin(req,env){
  const expected=dashboardOrigin(env),site=req.get('sec-fetch-site');
  return expected!==null&&!hasDuplicateHeader(req,'origin')&&req.get('origin')===expected&&(site===undefined||site==='same-origin');
}
function unauthenticated(req,res){
  if(isNavigation(req))return res.redirect(303,'/login');
  return res.status(401).send('Unauthorized');
}
export function authAmbiguous(req,session){
  const header=req.get('authorization');
  if(header===undefined)return false;
  if(hasDuplicateHeader(req,'authorization')||!parseCredential(header))return true;
  // Browser-cached Basic authentication is never granted authority; require a
  // fresh server session instead. Reject other simultaneous credentials.
  if(browserRequest(req)&&/^Basic /i.test(header))return false;
  return !!session.value||browserRequest(req);
}
export function sessionDashboardAuth(store,env=process.env,{allowViewer=false}={}){
  const legacy=dashboardAuth(env,{allowViewer});
  return async(req,res,next)=>{
    privateHeaders(res);
    const session=readSessionCookie(req);
    if(session.invalid||authAmbiguous(req,session))return res.status(401).send('Unauthorized');
    if(!dashboardCredentials(env).owner)return res.status(503).send('Dashboard access is not configured');
    if(session.value){
      try{
        const role=await store.resolve(session.value,env);
        if(role!=='owner'&&role!=='viewer')return unauthenticated(req,res);
        if(role==='viewer'&&!allowViewer)return res.status(403).send('Forbidden');
        req.dashboardRole=role;req.dashboardSession=true;
        return next();
      }catch{return res.status(503).send('Dashboard access unavailable');}
    }
    if(browserRequest(req))return unauthenticated(req,res);
    return legacy(req,res,next);
  };
}
function loginPage(res,status,error,passkeyEnabled=false){return loginHeaders(privateHeaders(res),{passkeyEnabled}).status(status).send(renderLoginPage({error,passkeyEnabled}));}
export function registerDashboardSessionRoutes(app,store,formParser,env=process.env,{passkeysAvailable=()=>false}={}){
  app.get('/login',(_req,res)=>{
    if(!dashboardOrigin(env)||!dashboardCredentials(env).owner)return loginPage(res,503,'unavailable');
    return loginPage(res,200,undefined,passkeysAvailable()===true);
  });
  app.post('/login',(req,res,next)=>{
    privateHeaders(res);
    if(!dashboardOrigin(env)||!dashboardCredentials(env).owner)return loginPage(res,503,'unavailable');
    if(!exactOrigin(req,env))return loginPage(res,403,'invalid');
    const session=readSessionCookie(req);
    if(session.invalid||authAmbiguous(req,session))return loginPage(res,403,'invalid');
    if(!req.is('application/x-www-form-urlencoded'))return loginPage(res,400,'invalid');
    return formParser(req,res,err=>err?loginPage(res,400,'invalid'):next());
  },async(req,res)=>{
    const {username,password}=req.body??{};
    const role=username==='admin'?'owner':username==='viewer'?'viewer':null;
    if(!role||typeof password!=='string'||!password||password.length>4096||Object.keys(req.body).length!==2)return loginPage(res,401,'invalid');
    try{
      if(!await store.reserveLoginAttempt(role))return loginPage(res,429,'limited');
      const configured=dashboardCredentials(env);
      if(verifiedDashboardRole({role,candidate:password},env)!==role)return loginPage(res,401,'invalid');
      const prior=readSessionCookie(req);
      if(prior.value)await store.revoke(prior.value);
      const raw=await store.issue(role,configured[role]);
      if(!validSession(raw))return loginPage(res,503,'unavailable');
      writeCookie(res,raw);return res.redirect(303,'/dashboard');
    }catch{return loginPage(res,503,'unavailable');}
  });
  app.post('/logout',async(req,res)=>{
    privateHeaders(res);
    if(!exactOrigin(req,env))return loginPage(res,403,'invalid');
    const session=readSessionCookie(req);
    if(session.invalid||authAmbiguous(req,session)||!session.value)return loginPage(res,401,'invalid');
    try{
      await store.revoke(session.value);
      writeCookie(res,'');return res.redirect(303,'/login');
    }catch{return loginPage(res,503,'unavailable');}
  });
}
export function sessionMutationOrigin(env=process.env){
  return (req,res,next)=>{
    privateHeaders(res);
    const session=readSessionCookie(req);
    // Reject cross-origin and missing-origin browser/cookie mutations before
    // session lookup/touch; explicit non-browser API clients may omit Origin.
    if(session.invalid)return res.status(401).send('Unauthorized');
    if((session.value||browserRequest(req)||req.get('origin')!==undefined)&&!exactOrigin(req,env))return res.sendStatus(403);
    return next();
  };
}
