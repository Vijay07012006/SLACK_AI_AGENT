import https from 'node:https';
import NodeCache from 'node-cache';
import logger from './logger.js';
import { allowedCompanyDomain, safeLookup } from './research-safety.js';

const companyCache = new NodeCache({ stdTTL: 3600, checkperiod: 600, maxKeys: 100 });
const agent = new https.Agent({ lookup: safeLookup, family: 4, rejectUnauthorized: true });
const BYTE_LIMIT = 256 * 1024;

export function isPersonalEmail(email) {
  const domain = typeof email === 'string' ? email.split('@')[1]?.toLowerCase() : '';
  return ['gmail.com','yahoo.com','hotmail.com','outlook.com','icloud.com'].includes(domain);
}

function fetchPage(url) {
  return new Promise((resolve,reject)=>{
    const request = https.get(url,{agent,headers:{'User-Agent':'SlackAgentResearch/1.0',Accept:'text/html','Accept-Encoding':'identity'}},response=>{
      if(response.statusCode!==200 || !String(response.headers['content-type']??'').toLowerCase().includes('text/html') ||
        (response.headers['content-encoding'] && response.headers['content-encoding']!=='identity')) {
        response.destroy();reject(new Error('Research response not accepted'));return;
      }
      let bytes=0;const chunks=[];
      response.on('data',chunk=>{bytes+=chunk.length;if(bytes>BYTE_LIMIT){request.destroy(new Error('Research response exceeds limit'));return;}chunks.push(chunk);});
      response.on('end',()=>resolve(Buffer.concat(chunks).toString('utf8')));
      response.on('error',reject);response.on('aborted',()=>reject(new Error('Research response interrupted')));
    });
    const timer=setTimeout(()=>request.destroy(new Error('Research request timed out')),5000);
    request.on('error',reject);request.on('close',()=>clearTimeout(timer));
  });
}

// Conservative extraction of bounded plain text, without executing or parsing active page content.
export function summarizeHomepage(html,domain) {
  const text=String(html).slice(0,BYTE_LIMIT);
  const normalize = value => String(value??'').replace(/\s+/g,' ').trim();
  const title=normalize(text.match(/<title\b[^>]{0,300}>([^<]{0,300})<\/title\s*>/i)?.[1]);
  const heading=normalize(text.match(/<h1\b[^>]{0,300}>([^<]{0,200})<\/h1\s*>/i)?.[1]);
  return {url:`https://${domain}`,title:title||'Company website',description:'',snippet:heading};
}

export async function getCompanyInfo(input) {
  const domain = allowedCompanyDomain(input);
  if (!domain) return null;
  if (companyCache.has(domain)) return companyCache.get(domain);
  try {
    const html=await fetchPage(`https://${domain}`);
    const result=summarizeHomepage(html,domain);
    try { companyCache.set(domain,result); } catch { /* bounded cache full */ }
    return result;
  } catch {
    logger.debug('Approved company website unavailable or blocked by research safeguards');
    return null;
  }
}

export async function doBasicResearch(memberInfo) {
  const email = typeof memberInfo?.email === 'string' ? memberInfo.email : '';
  if (email.split('@').length !== 2 || isPersonalEmail(email)) return [];
  const companyInfo = await getCompanyInfo(email.split('@')[1]);
  return companyInfo ? [companyInfo] : [];
}
