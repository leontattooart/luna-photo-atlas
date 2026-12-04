'use strict';
// Single technical vocabulary. Legacy checkpoint names remain readable.
// No content, authority, rights or attraction-quality decisions here.
const ALIASES={
  http_denied:'source_access_denied',http_access_denied:'source_access_denied',
  robots_disallowed:'robots_policy_blocks_scraping',robots_policy_blocked:'robots_policy_blocks_scraping',
  javascript_or_empty_text:'site_requires_browser_rendering_or_is_empty',
  timed_out:'source_network_timeout',tls_failure:'source_tls_failure',
  not_readable:'source_fetch_error_other',fetch_failed_other:'source_fetch_error_other',
  unsafe_or_unresolvable_host:'source_unsafe_host',
  readable_but_not_proven_same_venue:'readable_page_but_wrong_or_unconfirmed_place'
};
const canonical=status=>ALIASES[status]||status;
const URL_FAILURES=new Set(['source_access_denied','source_not_found','robots_policy_blocks_scraping',
 'site_requires_browser_rendering_or_is_empty','pdf_link_requires_distinct_document_pipeline',
 'source_rate_limited','source_network_timeout','source_tls_failure','source_fetch_error_other',
 'source_server_error','source_body_limit','source_unsupported_encoding','source_invalid_encoding',
 'source_unsupported_format','source_unsafe_host','source_empty_response','source_redirect_error']);
const VENUE_FAILURES=new Set(['readable_page_but_wrong_or_unconfirmed_place']);
const TRANSIENT=new Set(['source_rate_limited','source_network_timeout','source_tls_failure',
 'source_fetch_error_other','source_server_error']);
function classify(error){
  const code=error?.code||'',s=String(error?.message||error||'');
  if(error?.source_status)return canonical(error.source_status);
  if(['LOCAL_SOURCE_REPLAY','LOCAL_SEARCH_ALREADY_ATTEMPTED','HTTP_REQUEST_BUDGET_EXHAUSTED',
     'SOURCE_PREFLIGHT_DEFERRED'].includes(code))return 'local_preflight_skipped';
  if(code==='SOURCE_BODY_LIMIT'||/Größenlimit|Quellenantwort zu groß/iu.test(s))return 'source_body_limit';
  if(code==='SOURCE_UNSUPPORTED_ENCODING'||/Komprimierte Quellenantwort nicht unterstützt/iu.test(s))return 'source_unsupported_encoding';
  if(/^Z_/u.test(code)||/incorrect header check|unexpected end of file|brotli.*(?:error|fail)/iu.test(s))return 'source_invalid_encoding';
  if(code==='SOURCE_UNSUPPORTED_FORMAT'||/Keine unterstützte HTML|unsupported content.type/iu.test(s))return 'source_unsupported_format';
  const status=Number(error?.http_status||s.match(/HTTP\s+(\d{3})/iu)?.[1]);
  // Retry-After on robots.txt is still a real provider backoff, not a
  // permanent robots prohibition. No page GET takes place in either case.
  if(/robots\.txt|blockiert den bot/iu.test(s)){
    if(status===429)return 'source_rate_limited';
    if(status>=500&&status<=599)return 'source_server_error';
    return 'robots_policy_blocks_scraping';
  }
  if(status===401||status===403)return 'source_access_denied';
  if(status===429)return 'source_rate_limited';
  if(status===404||status===410)return 'source_not_found';
  if(status>=500&&status<=599)return 'source_server_error';
  if(/JavaScript|Wenig auswertbarer Text/iu.test(s))return 'site_requires_browser_rendering_or_is_empty';
  if(/Zeitlimit|timeout|abort|ETIMEDOUT/iu.test(s+' '+code))return 'source_network_timeout';
  if(/Zertifikat|TLS|SSL|certificate|EPROTO|handshake|self.signed/iu.test(s+' '+code))return 'source_tls_failure';
  if(/nicht öffentlich|private IP|DNS-Adresse|unsafe host|Ungültige HTTPS/iu.test(s))return 'source_unsafe_host';
  if(/Leerer Dokumenteninhalt/iu.test(s))return 'source_empty_response';
  if(/Weiterleitung|redirect/iu.test(s))return 'source_redirect_error';
  return 'source_fetch_error_other';
}
function error(status,message,code,details={}){
  return Object.assign(Error(message),{code:code||'SOURCE_PREFLIGHT_REJECTED',source_status:canonical(status)},details);
}
function formatStatus(url){
  let pathname;
  try{pathname=decodeURIComponent(new URL(url).pathname);}catch{return null;}
  if(/\.pdf$/iu.test(pathname))return 'pdf_link_requires_distinct_document_pipeline';
  // Explicit unsupported binary extensions only; do not guess based on
  // a URL's title, language, query values, or length of the expected text.
  if(/\.(?:zip|rar|7z|exe|dmg|mp4|mp3|jpg|jpeg|png|webp|gif|svg|woff2?|xlsx?|docx?|pptx?)$/iu.test(pathname))return 'source_unsupported_format';
  return null;
}
const isTextContentType=value=>!value||/^(?:text\/(?:html|plain)|application\/xhtml\+xml)(?:\s*;|\s*$)/iu.test(String(value).trim());
const isUrlFailure=s=>URL_FAILURES.has(canonical(s));
const isVenueFailure=s=>VENUE_FAILURES.has(canonical(s));
const isTransient=s=>TRANSIENT.has(canonical(s));
module.exports={canonical,classify,error,formatStatus,isTextContentType,isUrlFailure,isVenueFailure,isTransient};
