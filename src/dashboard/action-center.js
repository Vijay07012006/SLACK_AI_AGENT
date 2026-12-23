// Owner browser session only. No live data or action markup in viewer/demo.
export function renderActionCenter(){
 return `<section class="panel action-center" id="action-center" aria-labelledby="action-center-title">
  <div class="panel-head"><div><p class="eyebrow">HUMAN APPROVAL · OPERATIONS</p><h2 id="action-center-title">Action Center</h2><p class="muted">Review a future check plan. Approval is a plan, never execution. Separately confirm the read-only database diagnostic.</p></div><span class="tag">Manual only</span></div>
  <div class="action-plan"><div><strong>Future integration check</strong><p>Review recorded evidence first, especially any uncertain delivery. Execute only a separately confirmed read-only database diagnostic and bounded recorded history check. No Slack/email, provider probes or member data. The separate Live data integration check is unchanged.</p></div><button type="button" class="reset" id="action-propose" disabled>Propose for today</button></div>
  <div class="action-toolbar"><p id="action-status" role="status" aria-live="polite">Loading owner action records…</p><button type="button" class="reset" id="action-refresh">Refresh proposals</button></div>
  <div id="action-list" class="action-list" aria-label="Recent operation proposals"></div>
  <p class="muted action-retention">One proposal per UTC day, at most one pending. Expires after 24 hours. Latest 30 UTC days retained; execution or resume requires your explicit confirmation.</p>
  <dialog class="check-dialog" id="action-dialog" aria-labelledby="action-dialog-title" aria-describedby="action-dialog-description"><div class="check-dialog-body"><h2 id="action-dialog-title">Confirm operational decision</h2><p id="action-dialog-description">Review the selected operation. No external provider request, notification or member-data access is made.</p></div><div class="check-dialog-actions"><button type="button" class="reset" id="action-cancel">Cancel</button><button type="button" class="check-primary" id="action-confirm">Record decision</button></div></dialog>
 </section>`;
}
