import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
test('standalone portfolio tour is explicitly fictional and network-disabled',()=>{
 const html=readFileSync(new URL('../docs/portfolio-tour.html',import.meta.url),'utf8');
 assert.match(html,/Fictional demonstration/);
 assert.match(html,/connect-src 'none'/);
 assert.match(html,/TESTED · NOT ACTIVE/);
 assert.match(html,/443 \/ 443/);
 assert.match(html,/60 \/ 60/);
 assert.doesNotMatch(html,/<(?:script|iframe|form|object|embed)\b|\son\w+=|\bsrc=|url\s*\(/i);
 assert.doesNotMatch(html,/slack-ai-agent-11gb|xox[baps]-|postgresql:\/\//i);
 assert.match(html,/https:\/\/github\.com\/Vijay07012006\/SLACK_AI_AGENT\/pull\/57/);
});
