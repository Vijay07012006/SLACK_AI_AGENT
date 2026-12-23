import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const ROLES=['owner','viewer'];
const MAX_ACTIVE=10;
const MAX_ATTEMPTS=20;
const digest=(domain,value)=>createHash('sha256').update(domain).update('\0').update(value).digest('hex');
export const sessionHash=value=>digest('slack-agent:dashboard:session:v1',value);
export const version=(role,value)=>digest('slack-agent:dashboard:credential:v1:'+role,value);
const ownerValid=value=>typeof value==='string'&&value.length>=32;
const viewerValid=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{43,128}$/.test(value);
const equal=(a,b)=>timingSafeEqual(Buffer.from(digest('credential-comparison',a),'hex'),Buffer.from(digest('credential-comparison',b),'hex'));
export const rawValid=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{43}$/.test(value)&&Buffer.from(value,'base64url').length===32&&Buffer.from(value,'base64url').toString('base64url')===value;
const query=(pool,text,values=[])=>pool.query({text,values,query_timeout:5000});

export async function initDashboardSessions(client){
  // Caller holds the existing schema-initialization transaction lock.
  await client.query(`
    CREATE TABLE IF NOT EXISTS dashboard_sessions (
      session_hash CHAR(64) PRIMARY KEY CHECK(session_hash ~ '^[a-f0-9]{64}$'),
      role TEXT NOT NULL CHECK(role IN ('owner','viewer')),
      credential_version CHAR(64) NOT NULL CHECK(credential_version ~ '^[a-f0-9]{64}$'),
      created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
      last_seen_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
      CHECK(last_seen_at >= created_at)
    )`);
  await client.query(`CREATE INDEX IF NOT EXISTS idx_dashboard_sessions_role_created ON dashboard_sessions(role,created_at,session_hash)`);
  // Exactly two possible role slots; no attacker-controlled key or IP address.
  await client.query(`
    CREATE TABLE IF NOT EXISTS dashboard_login_budget (
      role TEXT PRIMARY KEY CHECK(role IN ('owner','viewer')),
      started_at TIMESTAMPTZ NOT NULL,
      attempts INTEGER NOT NULL CHECK(attempts BETWEEN 1 AND 20)
    )`);
}

// Internal shared issuance: normal login and verified passkey auth use the
// same role cap/version/session hash. Caller owns the database transaction.
export async function issueDashboardSessionInTransaction(client,role,configuredToken){
 if(!ROLES.includes(role)||!(role==='owner'?ownerValid(configuredToken):viewerValid(configuredToken)))throw Error('Dashboard credential unavailable');
 const raw=randomBytes(32).toString('base64url'),hash=sessionHash(raw),credentialVersion=version(role,configuredToken);
 await query(client,"SELECT pg_advisory_xact_lock(hashtext('slack-agent-dashboard-sessions-v1:' || $1))",[role]);
 await query(client,`DELETE FROM dashboard_sessions WHERE role=$1 AND
   (credential_version<>$2 OR created_at<=clock_timestamp()-INTERVAL '7 days'
     OR last_seen_at<=clock_timestamp()-INTERVAL '12 hours')`,[role,credentialVersion]);
 await query(client,`DELETE FROM dashboard_sessions WHERE session_hash IN (
   SELECT session_hash FROM dashboard_sessions WHERE role=$1
   ORDER BY created_at DESC,session_hash DESC OFFSET $2)`,[role,MAX_ACTIVE-1]);
 await query(client,`INSERT INTO dashboard_sessions(session_hash,role,credential_version) VALUES($1,$2,$3)`,[hash,role,credentialVersion]);
 return raw;
}
export function createDashboardSessionStore(pool){
  return {
    async reserveLoginAttempt(role){
      if(!ROLES.includes(role))return false;
      // Atomic rolling fixed-window counter. A rejected attempt cannot prolong
      // the window. Authenticated attempts count too; no unlimited reset route.
      const result=await query(pool,`
        INSERT INTO dashboard_login_budget(role,started_at,attempts)
        VALUES($1,statement_timestamp(),1)
        ON CONFLICT(role) DO UPDATE SET
          started_at=CASE WHEN dashboard_login_budget.started_at <= statement_timestamp()-INTERVAL '1 minute'
                          THEN statement_timestamp() ELSE dashboard_login_budget.started_at END,
          attempts=CASE WHEN dashboard_login_budget.started_at <= statement_timestamp()-INTERVAL '1 minute'
                        THEN 1 ELSE dashboard_login_budget.attempts+1 END
        WHERE dashboard_login_budget.started_at <= statement_timestamp()-INTERVAL '1 minute'
           OR dashboard_login_budget.attempts<$2
        RETURNING attempts`,[role,MAX_ATTEMPTS]);
      return result.rowCount===1;
    },

    // Internal only: caller must first verify the current role credential.
    async issue(role,configuredToken){
      if(!ROLES.includes(role)||!(role==='owner'?ownerValid(configuredToken):viewerValid(configuredToken)))throw Error('Dashboard credential unavailable');
      const client=await pool.connect();let committed=false;
      try{
        await query(client,'BEGIN');
        await query(client,"SET LOCAL statement_timeout='5s'");
        const raw=await issueDashboardSessionInTransaction(client,role,configuredToken);
        await query(client,'COMMIT');committed=true;
        return raw;
      } finally {
        if(!committed)try{await query(client,'ROLLBACK');}catch{}
        client.release(committed?undefined:true);
      }
    },

    async resolve(raw,env=process.env){
      if(!rawValid(raw)||!ownerValid(env.DASHBOARD_TOKEN))return null;
      const ownerVersion=version('owner',env.DASHBOARD_TOKEN);
      const viewerVersion=viewerValid(env.DASHBOARD_VIEWER_TOKEN)&&!equal(env.DASHBOARD_VIEWER_TOKEN,env.DASHBOARD_TOKEN)
        ?version('viewer',env.DASHBOARD_VIEWER_TOKEN):null;
      const hash=sessionHash(raw),values=[hash,ownerVersion,viewerVersion];
      const validConditions=`session_hash=$1 AND
        ((role='owner' AND credential_version=$2) OR (role='viewer' AND credential_version=$3))
        AND created_at>clock_timestamp()-INTERVAL '7 days'
        AND last_seen_at>clock_timestamp()-INTERVAL '12 hours'`;
      const result=await query(pool,`SELECT role,last_seen_at<=clock_timestamp()-INTERVAL '5 minutes' AS touch_due
        FROM dashboard_sessions WHERE ${validConditions}`,values);
      const row=result.rows[0];if(!row)return null;
      if(!ROLES.includes(row.role))return null;
      if(row.touch_due!==true)return row.role;
      // Concurrent resolution can legitimately touch the same row once.
      // A second touch sees a newer last_seen; no second write is needed.
      const touched=await query(pool,`UPDATE dashboard_sessions SET last_seen_at=clock_timestamp()
        WHERE ${validConditions} AND last_seen_at<=clock_timestamp()-INTERVAL '5 minutes'
        RETURNING role`,values);
      if(touched.rowCount===1)return touched.rows[0].role;
      // A concurrent logout/revocation must not be mistaken for a competing
      // touch. Re-check all validity conditions after the failed update.
      const check=await query(pool,`SELECT role FROM dashboard_sessions WHERE ${validConditions}`,values);
      return check.rows[0]?.role??null;
    },

    async revoke(raw){
      if(!rawValid(raw))return false;
      const result=await query(pool,'DELETE FROM dashboard_sessions WHERE session_hash=$1',[sessionHash(raw)]);
      return result.rowCount===1;
    }
  };
}
