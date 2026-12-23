// Read-only authorization metadata. This does not request, grant, or use history
// permissions. The only observable result is a fixed enum.
const AUTH_TEST_URL='https://slack.com/api/auth.test';
const SCOPE='groups:history';
const MAX_TIMEOUT_MS=5000;

export async function checkSlackHistoryScope(token,{fetchImpl=globalThis.fetch,timeoutMs=MAX_TIMEOUT_MS}={}){
  if(typeof token!=='string'||!token||token.length>4096||!/^[A-Za-z0-9._-]+$/.test(token)||typeof fetchImpl!=='function')return 'unknown';
  const controller=new AbortController();
  const deadline=Number.isFinite(timeoutMs)?Math.max(1,Math.min(MAX_TIMEOUT_MS,timeoutMs)):MAX_TIMEOUT_MS;
  let timer;
  const timeout=new Promise(resolve=>{
    timer=setTimeout(()=>{controller.abort();resolve('unknown');},deadline);
  });
  const inspect=async()=>{
    try{
      const response=await fetchImpl(AUTH_TEST_URL,{method:'POST',headers:{Authorization:'Bearer '+token,Accept:'application/json'},signal:controller.signal,redirect:'error',cache:'no-store'});
      if(response?.ok!==true||response.redirected===true)return 'unknown';
      const header=response.headers?.get?.('x-oauth-scopes');
      if(typeof header!=='string'||header.length>4096||!header.trim())return 'unknown';
      const scopes=header.split(',').map(value=>value.trim());
      // Malformed or incomplete metadata must not be interpreted as a missing
      // permission (or as present). Never return or log the list.
      if(scopes.some(value=>! /^[A-Za-z0-9_][A-Za-z0-9_:.-]*$/.test(value)))return 'unknown';
      const payload=await response.json();
      if(payload?.ok!==true)return 'unknown';
      return scopes.includes(SCOPE)?'present':'missing';
    }catch{return 'unknown';}
  };
  try{return await Promise.race([inspect(),timeout]);}
  finally{clearTimeout(timer);controller.abort();}
}
