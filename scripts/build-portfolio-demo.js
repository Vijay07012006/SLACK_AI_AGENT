import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderDashboard, demoDashboardView } from '../src/dashboard/render.js';

// The public export is generated exclusively from the fixed fictional fixtures.
// It does not import the agent, connect to PostgreSQL, or access provider tokens.
const root=fileURLToPath(new URL('../',import.meta.url));
const source=path.join(root,'src/dashboard/assets');
const target=path.join(root,'public-demo');
await fs.mkdir(path.join(target,'dashboard-assets'),{recursive:true});
const names=['dashboard.css','dashboard.js','sandbox.js','workflow-designer.js','workflow-demo.js','manrope-latin.woff2'];
for(const name of names)await fs.copyFile(path.join(source,name),path.join(target,'dashboard-assets',name));
const policy="default-src 'none'; style-src 'self'; font-src 'self'; script-src 'self'; connect-src 'none'; img-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
const html=renderDashboard(demoDashboardView()).replace('<meta charset="utf-8">',`<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="referrer" content="no-referrer">`);
await fs.writeFile(path.join(target,'index.html'),html);
// Standalone portfolio walkthrough, no runtime script or provider connection.
await fs.copyFile(path.join(root,'docs/portfolio-tour.html'),path.join(target,'portfolio-tour.html'));
console.log('Built public-demo from fictional fixtures; no provider calls');

// Also supply a self-contained offline preview. This separate file has an inline
// CSP for the fixed scripts/styles only, and is not the hosted output.
let offline=renderDashboard(demoDashboardView());
const font=await fs.readFile(path.join(source,'manrope-latin.woff2'));
const css=(await fs.readFile(path.join(source,'dashboard.css'),'utf8')).replace('./manrope-latin.woff2','data:font/woff2;base64,'+font.toString('base64'));
const js=await fs.readFile(path.join(source,'dashboard.js'),'utf8');
const sandbox=await fs.readFile(path.join(source,'sandbox.js'),'utf8');
const designer=await fs.readFile(path.join(source,'workflow-designer.js'),'utf8');
const workflowDemo=await fs.readFile(path.join(source,'workflow-demo.js'),'utf8');
offline=offline.replace('<link rel="stylesheet" href="/dashboard-assets/dashboard.css">','<style>'+css+'</style>').replace('<script src="/dashboard-assets/dashboard.js" defer></script>','').replace('<script src="/dashboard-assets/sandbox.js" defer></script>','').replace('<script src="/dashboard-assets/workflow-designer.js" defer></script>','').replace('<script src="/dashboard-assets/workflow-demo.js" defer></script>','').replace('</body>','<script>'+js+'</script><script>'+sandbox+'</script><script>'+designer+'</script><script>'+workflowDemo+'</script></body>');
offline=offline.replace('<meta charset="utf-8">',`<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy.replace("font-src 'self'","font-src data:").replaceAll("'self'","'unsafe-inline'")}">`);
await fs.writeFile(path.join(root,'docs/demo.html'),offline);
