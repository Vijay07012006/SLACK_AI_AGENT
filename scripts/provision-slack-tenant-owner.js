// Deliberate administrative operation; no importer side effects.
// Run only against an inspected database with private environment variables.
import pg from 'pg';
import {WebClient} from '@slack/web-api';
import {isOperator} from '../src/services/safety.service.js';
import {databaseConfig} from '../src/services/db-config.js';
import {verifiedSlackBootstrapIdentity,provisionVerifiedOwner} from '../src/services/slack-tenant-identity.js';

let pool;
try{
 if(process.argv.length!==3||process.argv[2]!=='--confirm-owner-bootstrap')throw Error('Explicit confirmation required');
 const e=process.env,owner=e.TENANT_BOOTSTRAP_OWNER_SLACK_ID;
 if(!e.TENANT_PROVISION_DATABASE_URI||!e.SLACK_BOT_TOKEN||!owner||!e.SLACK_PRIVATE_CHANNEL_ID||!e.SLACK_OPERATOR_IDS||!/^U[A-Z0-9]{1,79}$/.test(owner)||owner.trim()!==owner||!isOperator(owner,e.SLACK_PRIVATE_CHANNEL_ID,e))throw Error('Private configuration required');
 // Read-only metadata, no Slack messages or broad user listing.
 const slack=new WebClient(e.SLACK_BOT_TOKEN,{timeout:10000,retryConfig:{retries:0},rejectRateLimitedCalls:true});
 const [auth,user,channel,members]=await Promise.all([slack.auth.test(),slack.users.info({user:owner}),slack.conversations.info({channel:e.SLACK_PRIVATE_CHANNEL_ID}),slack.conversations.members({channel:e.SLACK_PRIVATE_CHANNEL_ID,limit:200})]);
 const identity=verifiedSlackBootstrapIdentity({auth,user,channel,members},owner,e);
 if(!identity)throw Error('Verified Slack owner and private channel membership required');
 pool=new pg.Pool({...databaseConfig({DATABASE_URI:e.TENANT_PROVISION_DATABASE_URI,DB_SSL_ENABLED:e.DB_SSL_ENABLED}),max:1,connectionTimeoutMillis:5000});
 pool.on('error',()=>{});
 const result=await provisionVerifiedOwner(pool,identity);
 if(result.status==='conflict')throw Error('Tenant already exists with a different or inactive owner');
 console.log(JSON.stringify(result));
}catch{
 console.error('Tenant owner bootstrap refused or unavailable. No credentials or identities logged.');
 process.exitCode=1;
}finally{if(pool)await pool.end().catch(()=>{});}
