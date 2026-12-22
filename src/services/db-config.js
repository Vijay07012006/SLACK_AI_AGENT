export function databaseConfig(env=process.env) {
  const raw = env.DATABASE_URI;
  // Importing the module for offline tests must not connect or require credentials.
  if (!raw) return {connectionString:undefined,ssl:false};
  let uri;
  try { uri = new URL(raw); } catch { throw new Error('DATABASE_URI is not a valid PostgreSQL URL'); }
  if (!['postgres:','postgresql:'].includes(uri.protocol)) throw new Error('DATABASE_URI must use PostgreSQL');
  const permitted=new Set(['sslmode','ssl','uselibpqcompat','channel_binding']);
  const seen=new Set();
  for (const [key,value] of uri.searchParams) {
    if (!permitted.has(key) || seen.has(key)) throw new Error('Unsupported or duplicate database connection parameter');
    if (key==='channel_binding' && !['disable','prefer','require'].includes(value)) throw new Error('Invalid channel binding setting');
    seen.add(key);
  }
  const local = ['localhost','127.0.0.1','[::1]'].includes(uri.hostname);
  const tls = env.DB_SSL_ENABLED !== 'false';
  if (!tls && !local) throw new Error('TLS cannot be disabled for a remote database');
  for(const flag of ['sslmode','ssl','uselibpqcompat']) uri.searchParams.delete(flag);
  uri.searchParams.set('sslmode', tls ? 'verify-full' : 'disable');
  return {connectionString:uri.toString(),ssl:tls?{rejectUnauthorized:true}:false};
}
