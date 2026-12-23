// Operator-only integration alert presentation. Inputs are reduced to fixed
// status labels: never interpolate names, addresses, provider errors or payloads.
const STATES=Object.freeze({
  database:{passed:['Passed','good']},
  groq:{passed:['Passed','good']},
  sheets:{passed:['Read verified','good']},
  privateChannel:{verified:['Verified','good'],not_verified:['Not verified','warn']},
  slack:{passed:['API accepted','good']},
});
const KNOWN=Object.freeze({
  failed:['Failed','bad'],
  uncertain:['Unconfirmed','warn'],
  not_configured:['Not configured','warn'],
  not_attempted:['Not attempted','warn'],
});
const LABELS=Object.freeze({
  database:'PostgreSQL',
  groq:'Groq AI inference',
  sheets:'Google Sheets read',
  privateChannel:'Private operations channel',
  slack:'Slack message submission',
});
const PROBES=['database','groq','sheets','privateChannel'];
const TITLE='Slack AI Agent';
const TEST_NOTICE='No member or CRM record was created. This check uses fixed synthetic input.';
const SLACK_NOTE='Slack message delivery is not asserted by this notification. Email delivery is checked separately.';
const EMAIL_NOTE='Slack API acceptance is not proof of receipt. Email delivery must be confirmed separately from provider acceptance.';
const EMAIL_SUBJECT='Slack AI Agent | Production integration check';

function rowsFor(checks,keys){
  return keys.map(key=>{
    const value=checks?.[key];
    const specific=typeof value==='string'&&Object.hasOwn(STATES[key],value)?STATES[key][value]:undefined;
    const common=typeof value==='string'&&Object.hasOwn(KNOWN,value)?KNOWN[value]:undefined;
    const [status,tone]=specific??common??['Unknown','warn'];
    return {name:LABELS[key],status,tone};
  });
}
function timeLabel(at){
  const date=at instanceof Date?at:new Date(at??Date.now());
  return Number.isFinite(date.valueOf())?date.toISOString().replace('T',' ').replace(/\.\d{3}Z$/,' UTC'):'Time unavailable';
}
function summary(rows,includeSlack){
  return rows.every(row=>row.tone==='good')
    ? includeSlack?'Probes passed; Slack API accepted':'Integration probes passed'
    :'Review recommended';
}
const line=row=>row.name+': '+row.status;
const plain=(text)=>({type:'plain_text',text});
const mrkdwn=(text)=>({type:'mrkdwn',text,verbatim:true});
const htmlEscape=(v)=>String(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

export function buildProductionSlackAlert(checks,at){
  const rows=rowsFor(checks,PROBES);
  const heading=summary(rows,false);
  const timestamp=timeLabel(at);
  const text=['[PRODUCTION CHECK] '+TITLE,heading,'Run time: '+timestamp,...rows.map(line),TEST_NOTICE,SLACK_NOTE].join('\n');
  return {text,blocks:[
    {type:'header',text:plain('Production integration check')},
    {type:'section',text:mrkdwn('*'+TITLE+'*  |  Operator-triggered diagnostic\n*'+heading+'*\n'+timestamp)},
    {type:'divider'},
    {type:'section',fields:rows.map(row=>mrkdwn('*'+row.name+'*\n'+row.status))},
    {type:'divider'},
    {type:'context',elements:[plain(TEST_NOTICE),plain(SLACK_NOTE)]},
  ]};
}

const palette=Object.freeze({
  good:{background:'#e6f4ee',color:'#14532d'},
  bad:{background:'#feecec',color:'#991b1b'},
  warn:{background:'#fff3d8',color:'#854d0e'},
});

export function buildProductionEmailAlert(checks,at){
  const rows=rowsFor(checks,[...PROBES,'slack']);
  const timestamp=timeLabel(at);
  const heading=summary(rows,true);
  const text=[EMAIL_SUBJECT,heading,'Run time: '+timestamp,...rows.map(line),TEST_NOTICE,EMAIL_NOTE].join('\n');
  // Tables and inline styling work in common email clients, including those
  // that drop CSS media queries. Fluid width and wrapping avoid mobile overflow.
  const safe=htmlEscape;
  const rendered=rows.map(row=>{
    const {background,color}=palette[row.tone];
    return '<tr><th scope="row" align="left" style="font-weight:600;text-align:left;color:#24344c;padding:13px 0;border-bottom:1px solid #e2e8f0;font-size:14px;">'+safe(row.name)+'</th>'+
      '<td align="right" style="padding:11px 0 11px 12px;border-bottom:1px solid #e2e8f0;text-align:right;font-size:13px;">'+
      '<span style="display:inline-block;background:'+background+';color:'+color+';font-weight:600;padding:5px 9px;border-radius:5px;">'+safe(row.status)+'</span></td></tr>';
  }).join('');
  const html='<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>'+safe(EMAIL_SUBJECT)+'</title></head>'+
    '<body style="margin:0;background:#edf2f7;color:#17263c;font-family:Arial,Helvetica,sans-serif;"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="width:100%;background:#edf2f7;"><tr><td align="center" style="padding:24px 12px;">'+
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="width:100%;max-width:600px;border:1px solid #dce3ec;border-radius:10px;background:#fff;overflow:hidden;"><tr><td style="background:#13243b;border-top:5px solid #3ea99a;padding:25px 22px;color:#fff;">'+
    '<p style="margin:0 0 9px;font-size:11px;font-weight:700;letter-spacing:1.4px;color:#b8d9d5;">'+safe(TITLE.toUpperCase())+' / OPERATIONS</p><h1 style="font-size:25px;line-height:1.3;margin:0;">Production integration check</h1><p style="font-size:13px;line-height:1.5;color:#cbd5e1;margin:8px 0 0;">Operator-triggered diagnostic &middot; '+safe(timestamp)+'</p></td></tr>'+
    '<tr><td style="padding:24px 22px;"><h2 style="font-size:18px;line-height:1.4;color:#17263c;margin:0 0 5px;">'+safe(heading)+'</h2><p style="font-size:14px;line-height:1.6;color:#52647a;margin:0 0 15px;">Recorded outcomes for this integration test.</p><table width="100%" cellspacing="0" cellpadding="0" style="width:100%;border-collapse:collapse;"><caption style="text-align:left;font-size:12px;font-weight:700;letter-spacing:0.4px;color:#52647a;padding:7px 0;">INTEGRATION RESULTS</caption><thead><tr><th scope="col" align="left" style="text-align:left;color:#52647a;padding:7px 0;border-bottom:1px solid #e2e8f0;font-size:12px;">Integration</th><th scope="col" align="right" style="text-align:right;color:#52647a;padding:7px 0;border-bottom:1px solid #e2e8f0;font-size:12px;">Result</th></tr></thead><tbody>'+rendered+'</tbody></table>'+
    '<p style="background:#f1f5f9;border-left:3px solid #3d8179;padding:11px 12px;font-size:13px;line-height:1.6;color:#334155;margin:20px 0 0;">'+safe(TEST_NOTICE)+'</p><p style="font-size:12px;line-height:1.6;color:#475569;margin:11px 0 0;">'+safe(EMAIL_NOTE)+'</p></td></tr>'+
    '<tr><td style="padding:14px 22px;background:#f8fafc;border-top:1px solid #e2e8f0;text-align:left;color:#52647a;font-size:11px;">SLACK AI AGENT &middot; OPERATIONS NOTIFICATION</td></tr></table></td></tr></table></body></html>';
  return {subject:EMAIL_SUBJECT,text,html};
}
