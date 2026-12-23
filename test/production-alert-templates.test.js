import test from 'node:test';
import assert from 'node:assert/strict';
import {buildProductionSlackAlert,buildProductionEmailAlert} from '../src/services/production-alert-templates.js';

const healthy={database:'passed',groq:'passed',sheets:'passed',privateChannel:'verified',slack:'passed',email:'accepted'};
const at=new Date('2026-12-23T05:15:00Z');
test('Slack Block Kit and full accessible text accurately report fixed probe outcomes',()=>{
 const alert=buildProductionSlackAlert(healthy,at);
 assert.match(alert.text,/\[PRODUCTION CHECK\] Slack AI Agent/);
 assert.match(alert.text,/Run time: 2026-12-23 05:15:00 UTC/);
 for(const entry of ['PostgreSQL: Passed','Groq AI inference: Passed','Google Sheets read: Read verified','Private operations channel: Verified','No member or CRM record was created','Slack message delivery is not asserted','Email delivery is checked separately'])assert.ok(alert.text.includes(entry),entry);
 // Slack is composed before its own API call; never predict delivery or email outcome.
 assert.doesNotMatch(alert.text,/API accepted|Email: passed|all systems healthy/i);
 assert.equal(alert.blocks[0].type,'header');
 assert.equal(alert.blocks[0].text.type,'plain_text');assert.ok(alert.blocks[0].text.text.length<=150);
 const fields=alert.blocks.find(b=>b.fields).fields;
 assert.equal(fields.length,4);assert.ok(fields.every(x=>x.text.length<=2000&&x.verbatim));
 assert.ok(alert.blocks.length<=50&&alert.text.length<4000);
 assert.doesNotMatch(JSON.stringify(alert.blocks),/"type":"(?:button|actions|image)"/);
});
test('email has responsive semantic status card and complete plain text without delivery guarantees',()=>{
 const email=buildProductionEmailAlert(healthy,at);
 assert.equal(email.subject,'Slack AI Agent | Production integration check');
 for(const entry of ['PostgreSQL','Groq AI inference','Google Sheets read','Private operations channel','Slack message submission','API accepted','No member or CRM record was created','Slack API acceptance is not proof of receipt','Email delivery must be confirmed separately']) {
  assert.ok(email.text.includes(entry),entry);assert.ok(email.html.includes(entry),entry);
 }
 assert.match(email.html,/max-width:600px/);assert.match(email.html,/name="viewport"/);assert.match(email.html,/scope="row"/);
 assert.doesNotMatch(email.html,/<(?:script|img|iframe|a|link|form)\b|https?:\/\/|url\(/i);
 assert.doesNotMatch(email.text,/email delivered|all systems healthy/i);
});
test('uncertain and unavailable checks are distinct; untrusted values cannot be reflected by either renderer',()=>{
 const malicious='<script>alert("PRIVATE_SECRET")</script><!channel>';
 const states={database:'failed',groq:'uncertain',sheets:'not_configured',privateChannel:'not_verified',slack:'not_attempted',email:'accepted',slackError:malicious,memberName:malicious};
 const slack=buildProductionSlackAlert(states,at);
 const email=buildProductionEmailAlert(states,at);
 for(const output of [JSON.stringify(slack),JSON.stringify(email)]){
  for(const entry of ['Review recommended','Failed','Unconfirmed','Not configured','Not verified'])assert.ok(output.includes(entry),entry);
  assert.doesNotMatch(output,/PRIVATE_SECRET|<!channel>|<script>/i);
 }
 assert.match(email.text,/Slack message submission: Not attempted/);
 const injected={database:malicious,groq:'constructor',sheets:'__proto__',privateChannel:{secret:malicious},slack:malicious};
 for(const output of [JSON.stringify(buildProductionSlackAlert(injected,at)),JSON.stringify(buildProductionEmailAlert(injected,at))]){
  assert.match(output,/Unknown/);assert.doesNotMatch(output,/PRIVATE_SECRET|<!channel>|constructor|__proto__/i);
 }
 const uncertain=buildProductionEmailAlert({...healthy,slack:'uncertain'},at);
 assert.match(uncertain.text,/Slack message submission: Unconfirmed/);
 assert.doesNotMatch(uncertain.text,/Probes passed; Slack API accepted/);
});
