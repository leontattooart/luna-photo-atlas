'use strict';
// L21.8: one evidence state for every result. Compares the campaign result
// (counts and ready export written by the queue) with the independent
// adaptive audit, which rebuilds every proof from the persisted dossiers.
// Read-only diagnostics: it never approves, pays, imports or publishes.
const POLICY='LUNA_CURRENT_EVIDENCE_CONSISTENCY_V1';
function compare(final,audit){
 if(!audit)return {policy:POLICY,status:'audit_unavailable',publication_allowed:false};
 const reported=final?.counts?.premium_ready??null,confirmed=audit.counts?.confirmed_current_premium??null;
 const exportStatus=audit.export?.status||null;
 const issues=[];
 if(reported!==confirmed)issues.push('premium_count_differs_from_current_audit');
 if(exportStatus!=='matches_current_proofs')issues.push('ready_export_differs_from_current_proofs');
 if(audit.report_complete!==true)issues.push('audit_incomplete');
 return {policy:POLICY,status:issues.length?'inconsistent':'consistent',issues,
  reported_premium:reported,audit_confirmed_premium:confirmed,
  audit_premium_refs:audit.current_premium_refs||[],export_status:exportStatus,
  authoritative_premium:confirmed,publication_allowed:false};
}
module.exports={POLICY,compare};
