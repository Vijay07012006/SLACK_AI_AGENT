export function renderWorkflowDesigner({demo=false}={}){
 const id=demo?'demo-workflow-designer':'workflow-designer';
 return `<div class="workflow-designer" id="${id}" data-workflow-designer>
 <div class="workflow-designer-toolbar"><label for="${id}-add">Add approved step<select id="${id}-add" data-designer-select disabled><option value="">All available steps added</option></select></label><button type="button" class="reset" data-designer-add disabled>Add step</button><button type="button" class="reset" data-designer-reset disabled>Reset design</button></div>
 <div class="workflow-graph" data-designer-graph role="list" aria-label="Workflow execution order"></div>
 <p class="workflow-design-status muted" data-designer-status role="status" aria-live="polite">Loading safe workflow design…</p>
 </div>`;
}
export function renderFictionalWorkflowDesigner(){
 return `<section class="panel" id="fictional-workflow-preview" aria-labelledby="fictional-workflow-heading"><div class="panel-head"><div><p class="eyebrow">PORTFOLIO · FICTIONAL WORKFLOW</p><h2 id="fictional-workflow-heading">Visual workflow designer</h2><p class="muted">Choose and reorder the same approved read-only steps. Preview a deterministic fictional result, without a live account or provider.</p></div><span class="tag">Simulation only</span></div>
 ${renderWorkflowDesigner({demo:true})}<button type="button" class="check-primary" id="fictional-workflow-run" disabled>Run fictional preview</button><p class="muted" id="fictional-workflow-status" role="status" aria-live="polite">No real execution, storage, or network request.</p><ol class="workflow-step-results" id="fictional-workflow-results"></ol></section>`;
}
