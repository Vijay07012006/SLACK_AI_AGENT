import { isIP } from 'node:net';
import { lookup } from 'node:dns';

export function normalizeDomain(value) {
  const domain = typeof value === 'string' ? value.toLowerCase().trim() : '';
  if (domain.length > 253 || isIP(domain) || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain)) return null;
  return domain;
}
export function allowedCompanyDomain(domain, env = process.env) {
  const normalized = normalizeDomain(domain);
  const allowed = String(env.RESEARCH_ALLOWED_DOMAINS ?? '').split(',').map(normalizeDomain).filter(Boolean);
  return env.RESEARCH_ENABLED === 'true' && normalized && allowed.includes(normalized) ? normalized : null;
}
// Fail closed: support public IPv4 only, deny local, shared, link-local,
// multicast, documentation, benchmarking, and reserved address blocks.
export function isPublicIPv4(value) {
  if (isIP(value) !== 4) return false;
  const [a,b,c] = value.split('.').map(Number);
  return !(a===0 || a===10 || a===127 || (a===100&&b>=64&&b<=127) ||
    (a===169&&b===254) || (a===172&&b>=16&&b<=31) || (a===192&&b===168) ||
    (a===192&&b===0) || (a===192&&b===88&&c===99) || (a===198&&(b===18||b===19)) ||
    (a===198&&b===51&&c===100) || (a===203&&b===0&&c===113) || a>=224);
}
export function safeLookup(hostname, options, callback) {
  lookup(hostname,{family:4,all:true},(error,addresses)=>{
    if (error) return callback(error);
    if (!addresses.length || addresses.some(({address})=>!isPublicIPv4(address))) return callback(new Error('Research destination is not public'));
    if (options?.all) return callback(null,addresses);
    callback(null,addresses[0].address,4);
  });
}
