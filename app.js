/* ============================================================================
   SupplementScore — app.js
   Main client-side logic for the SPA. Loaded on every page via <script src>.

   ╔═══════════════ CODE MAP ═════════════════════════════════════════════════╗
   ║                                                                          ║
   ║   1–  75   Core helpers                                                  ║
   ║              localStorage wrappers, review-cadence helpers,              ║
   ║              citation source-key registry, feedback modal,               ║
   ║              HTML/JS escape utilities, medication chip rendering.        ║
   ║                                                                          ║
   ║  76– 160   Plan B3 — FORM PREFERENCES                                    ║
   ║              Maps a generic supplement to its optimal variant            ║
   ║              given the user's profile (e.g. magnesium glycinate          ║
   ║              vs. citrate). Order matters: first match wins.              ║
   ║                                                                          ║
   ║ 161– 487   Plan B2/B5/B6 — PROFILE AUGMENTATION PASS                     ║
   ║              The recommendation engine's filtering layer. Runs           ║
   ║              after demographic/goal/condition/bloodwork composition,     ║
   ║              before final render. Three jobs: condition-aware            ║
   ║              filtering, drug-class hard-blocks (SSRI serotonergic        ║
   ║              cascade etc.), diet-based boosts/demotions.                 ║
   ║                                                                          ║
   ║ 488– 634   Blocked-items renderer + rating chips + age/sex UI            ║
   ║              "Why these were removed" mini-section above recs,           ║
   ║              5-dot Efficacy/Safety/Research/Onset/Cost/Drug-int          ║
   ║              chips, profile sex/age picker with a11y aria-checked.       ║
   ║                                                                          ║
   ║ 635–3293   Plan B4 — PERSONALIZED DOSING + INTERACTIONS                  ║
   ║              Per-supplement dose calculators (weight, age, kidney,       ║
   ║              liver function); supplement↔supplement interactions;        ║
   ║              recommendation list assembly + sort; bloodwork PDF          ║
   ║              ingestion via pdfjs; hero subtitle live count;              ║
   ║              search filter against the rec list.                         ║
   ║                                                                          ║
   ║ 3294–4430   Phase 2/2 — DRUG_INTERACTIONS                                ║
   ║              Drug-class registry (SSRIs, statins, anticoagulants…)       ║
   ║              and the drug↔supplement interaction matrix parallel         ║
   ║              to SUPP_INTERACTIONS. Three layers: drug_groups,            ║
   ║              individual drugs, supplement-pair flags.                    ║
   ║                                                                          ║
   ║ 4431–4437   Share button on the supplement modal                         ║
   ║              navigator.share on mobile; clipboard copy on desktop.       ║
   ║                                                                          ║
   ║ 4438–5813   v2 ARTICLE HELPERS                                           ║
   ║              All scoped to the v2 article layout (see                    ║
   ║              mockups/mockup-article-layout-v6.html as design source).    ║
   ║              TOC builder, section wrap, trust strip, category-to-        ║
   ║              accent mapper, source-attribution rendering.                ║
   ║                                                                          ║
   ║ 5814–6560   Plan B1 — HEALTH STATUS INPUTS                               ║
   ║              Kidney function, liver function, allergies, smoking.        ║
   ║              These feed profileAugmentationPass (lines 161–487) to       ║
   ║              filter/demote recs. Persisted via saveProfile/loadProfile.  ║
   ║                                                                          ║
   ╚══════════════════════════════════════════════════════════════════════════╝

   Companion files:
     data.js           — Supplements, conditions, meds, biomarkers, articles
                         (single source of truth, ~2,200 lines, 1 MB).
     pairings-data.js  — Mechanism-graded supplement-supplement pairings.
     index.js          — Index/homepage-specific logic (extracted from
                         index.html for cacheability).
     supplement-modal.js — Modal overlay that intercepts supplement links
                         and loads supplement.html?slug=<slug> in an iframe.
     _site-ux.js       — Cross-page UX (theme guard, breadcrumb behavior).
     _research-chrome.js / _research-modal.js — Article-modal overlay.
     search-index.js   — Pre-built search index for nav-search.js.
============================================================================ */
let profileUnlocked=false;
let selectedMeds=new Set();
// Safe localStorage wrappers — Safari ITP, private browsing, and quota-exceeded all throw.
// Wrap reads + writes so a thrown exception never breaks the app flow.
function ssSuppHref(slug){
  if (window.SS && typeof window.SS.urlFor === 'function') return window.SS.urlFor('supplement', slug);
  return '/supplement.html?slug=' + encodeURIComponent(slug);
}
function lsGet(k){try{return localStorage.getItem(k);}catch(e){return null;}}
function lsSet(k,v){try{localStorage.setItem(k,v);return true;}catch(e){return false;}}
function lsRemove(k){try{localStorage.removeItem(k);}catch(e){}}
// Guard: if data.js failed to load, fail gracefully instead of white-screening.
if(typeof S==='undefined'){console.error('[SupplementScore] data.js failed to load');window.S=[];}
// O(1) supplement lookup — avoids repeated S.find() O(n) scans in hot paths
const _suppByName=new Map(S.map(s=>[s.n,s]));
// Phase 0 / Item #9: last-reviewed date per supplement. Falls back to LAST_REVIEW_DEFAULT.
function lastReviewedFor(name){try{return (typeof LAST_REVIEW!=='undefined'&&LAST_REVIEW[name])||(typeof LAST_REVIEW_DEFAULT!=='undefined'&&LAST_REVIEW_DEFAULT)||'';}catch(e){return '';}}
// Format a YYYY-MM-DD date as "Apr 27, 2026" for display. Returns '' on bad input.
function fmtReviewDate(d){if(!d||!/^\d{4}-\d{2}-\d{2}$/.test(d))return '';const months=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];const[y,m,day]=d.split('-').map(n=>parseInt(n,10));return months[m-1]+' '+day+', '+y;}
// Extract the "<!-- last-reviewed: YYYY-MM-DD -->" comment from an article source div.
function articleReviewedDate(srcEl){if(!srcEl)return '';const html=srcEl.innerHTML||'';const m=html.match(/<!--\s*last-reviewed:\s*(\d{4}-\d{2}-\d{2})\s*-->/);return m?m[1]:'';}
/* Phase 1 / Item #5: review cadence in days, derived from tier + category. Higher-stakes
   content (safety, Tier 4, kids) gets a faster cadence. Per-entry override possible via
   `lr_cadence` field on a supplement or `cadence` in an ARTICLES_BY_ID record. See
   docs/cadence-policy.md for the policy and the SKILL.md update needed for the daily run. */
const CADENCE_POLICY={t1:30,t2:60,t3:60,t4:30,safety:30,kids:30,breakthrough:30,guide:90,myth:90};
function cadenceForSupp(supp){if(!supp)return 60;if(supp.lr_cadence)return Number(supp.lr_cadence)||60;const t=supp.t||'t2';return CADENCE_POLICY[t]||60;}
function cadenceForArticle(articleId){const rec=(typeof ARTICLES_BY_ID!=='undefined')?ARTICLES_BY_ID[articleId]:null;if(!rec)return 90;if(rec.cadence)return Number(rec.cadence)||90;const c=rec.c||'guide';return CADENCE_POLICY[c]||90;}
/* Days since YYYY-MM-DD relative to today's UTC date — handy for "is this stale?" checks. */
function daysSinceReviewed(d){if(!d||!/^\d{4}-\d{2}-\d{2}$/.test(d))return null;const t=new Date(d+'T00:00:00Z').getTime();const now=new Date(new Date().toISOString().slice(0,10)+'T00:00:00Z').getTime();return Math.max(0,Math.round((now-t)/86400000));}
/* True when an entry is overdue for review per the cadence policy. */
function isOverdueSupp(supp){const lr=lastReviewedFor(supp.n);const d=daysSinceReviewed(lr);return d!==null&&d>=cadenceForSupp(supp);}
function isOverdueArticle(articleId,reviewedDate){const d=daysSinceReviewed(reviewedDate);return d!==null&&d>=cadenceForArticle(articleId);}
/* Phase 1 / Item #1: source-key -> {logo, label, tip} mapping for the citation renderer.
   Logo files live in /source-logos/. Stub adapters use a "regulator" fallback when no
   specific logo exists for a source. See sources/registry.json for the canonical source list. */
const SOURCE_LOGOS={
  ods:{logo:'nih.svg',label:'NIH ODS',tip:'NIH Office of Dietary Supplements — health-professional fact sheet'},
  efsa:{logo:'efsa.svg',label:'EFSA',tip:'European Food Safety Authority scientific opinion'},
  ema:{logo:'efsa.svg',label:'EMA',tip:'European Medicines Agency — herbal monograph'},
  cochrane:{logo:'cochrane.svg',label:'Cochrane',tip:'Cochrane systematic review'},
  openfda:{logo:'fda.svg',label:'openFDA',tip:'openFDA Drug Adverse Events (FAERS)'},
  health_canada:{logo:'who.svg',label:'Health Canada',tip:'Health Canada NNHPD monograph'},
  who:{logo:'who.svg',label:'WHO',tip:'WHO monograph on selected medicinal plants'},
  medlineplus:{logo:'nih.svg',label:'MedlinePlus',tip:'NIH MedlinePlus / NCCIH consumer summary'},
  pubmed:{logo:'pubmed.svg',label:'PubMed',tip:'PubMed indexed primary study'},
  nih:{logo:'nih.svg',label:'NIH',tip:'National Institutes of Health'},
  fda:{logo:'fda.svg',label:'FDA',tip:'U.S. Food and Drug Administration'},
  cdc:{logo:'cdc.svg',label:'CDC',tip:'U.S. Centers for Disease Control and Prevention'},
  nejm:{logo:'nejm.svg',label:'NEJM',tip:'New England Journal of Medicine'},
  lancet:{logo:'lancet.svg',label:'Lancet',tip:'The Lancet journal family'},
  harvard:{logo:'harvard.svg',label:'Harvard',tip:'Harvard health publication'},
  jhu:{logo:'jhu.svg',label:'Johns Hopkins',tip:'Johns Hopkins Medicine publication'},
  stanford:{logo:'stanford.svg',label:'Stanford',tip:'Stanford Medicine publication'}
};
/* Phase 0 / Item #10: reader feedback modal — citation-required inaccuracy reports.
   Posts to the existing Formspree endpoint with a 'feedback' source tag. */
let _fbCtx={kind:'',ref:''};
function openFeedback(kind,ref){_fbCtx={kind:kind||'',ref:ref||''};const m=document.getElementById('fb-modal');if(!m)return;const ctxEl=document.getElementById('fb-context');if(ctxEl){if(kind==='article'&&ref)ctxEl.textContent='Reporting on: article #'+ref;else if(kind==='supplement'&&ref)ctxEl.textContent='Reporting on: '+ref;else ctxEl.textContent='';}const f=document.getElementById('fb-form');if(f)f.reset();const ok=document.getElementById('fb-success');if(ok)ok.style.display='none';const err=document.getElementById('fb-err');if(err){err.style.display='none';err.textContent='';}const submit=document.getElementById('fb-submit');if(submit){submit.disabled=false;submit.textContent='Send';}m.classList.add('open');document.body.style.overflow='hidden';setTimeout(()=>{const c=document.getElementById('fb-claim');if(c)c.focus();},80);}
function closeFeedback(){const m=document.getElementById('fb-modal');if(m)m.classList.remove('open');document.body.style.overflow='';}
function submitFeedback(ev){if(ev&&ev.preventDefault)ev.preventDefault();const claim=(document.getElementById('fb-claim')||{}).value||'';const correction=(document.getElementById('fb-correction')||{}).value||'';const citation=((document.getElementById('fb-citation')||{}).value||'').trim();const email=((document.getElementById('fb-email')||{}).value||'').trim();const err=document.getElementById('fb-err');function showErr(msg){if(err){err.textContent=msg;err.style.display='block';}}if(!claim.trim()){showErr('Please describe the inaccurate claim.');return;}if(!correction.trim()){showErr('Please suggest a correction.');return;}if(!citation||!/^https?:\/\//i.test(citation)){showErr('A citation URL (PubMed, DOI, or regulator dossier) is required.');return;}if(email&&!isValidEmail(email)){showErr('Email looks invalid — leave blank if you don\'t want a reply.');return;}const submit=document.getElementById('fb-submit');if(submit){submit.disabled=true;submit.textContent='Sending...';}const payload={source:'feedback-inaccuracy',context_kind:_fbCtx.kind,context_ref:_fbCtx.ref,page_url:location.href,claim:claim,correction:correction,citation_url:citation,email:email||'(none provided)',submitted_at:new Date().toISOString()};fetch('https://formspree.io/f/mnjoylkz',{method:'POST',headers:{'Content-Type':'application/json','Accept':'application/json'},body:JSON.stringify(payload)}).then(r=>{if(r.ok){const f=document.getElementById('fb-form');const ok=document.getElementById('fb-success');if(ok)ok.style.display='block';if(f){['fb-claim','fb-correction','fb-citation','fb-email'].forEach(id=>{const el=document.getElementById(id);if(el)el.value='';});const submit=document.getElementById('fb-submit');if(submit){submit.style.display='none';}}setTimeout(closeFeedback,2200);}else{if(submit){submit.disabled=false;submit.textContent='Try again';}showErr('Submission failed — please try again or email yves@blueprintbuilds.com.');}}).catch(e=>{console.warn('[SupplementScore] feedback submit failed',e);if(submit){submit.disabled=false;submit.textContent='Try again';}showErr('Network error — please try again.');});}
// Escape a value for safe use inside an HTML attribute (single or double quoted)
function escAttr(s){return String(s).replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/'/g,'&#39;').replace(/</g,'&lt;').replace(/>/g,'&gt;');}
/* Escape a value for use inside a JavaScript string literal that lives in an HTML
   attribute, e.g. onclick="fn('<value>')". The HTML attribute parser would decode
   `&#39;` (escAttr's apostrophe escape) back to `'` and break the JS string for any
   value containing an apostrophe like "Lion's mane". This helper backslash-escapes
   apostrophes and backslashes (JS-string-safe) before HTML-escaping the rest. */
function escAttrJs(s){return escAttr(String(s).replace(/\\/g,'\\\\')).replace(/&#39;/g,"\\'");}
/* 2026-04-28 UX simplification: surface only the 4 most-prevalent medication classes
   as chips (statin, BP med, thyroid, SSRI). Anything else the user reaches via the
   "Specific medications" typeahead below the chips. Selected items NOT in TOP_4
   still render as chips so the user can see what they picked previously. */
/* Shared keyboard handler for toggle chips (wizard Steps 4–6: conditions,
   medications, diets, allergies). Enter/Space activates the chip's existing
   onclick so keyboard and screen-reader users can operate them. These chips
   render as role="checkbox" with a synced aria-checked. (2026-05-29 a11y fix.) */
function _chipKeydown(ev){
  if(ev && (ev.key==='Enter'||ev.key===' '||ev.key==='Spacebar')){
    ev.preventDefault();
    if(ev.currentTarget && typeof ev.currentTarget.click==='function') ev.currentTarget.click();
  }
}
const TOP_MED_CLASSES=['statin','bp','thyroid','ssri'];
function renderMedChips(){const el=document.getElementById('med-chips');if(!el)return;const keys=[...new Set([...TOP_MED_CLASSES,...Array.from(selectedMeds||[])])].filter(k=>MEDS[k]);el.innerHTML=keys.map(k=>{const m=MEDS[k];return`<div class="med-chip ${selectedMeds.has(k)?'on':''}" role="checkbox" tabindex="0" aria-checked="${selectedMeds.has(k)?'true':'false'}" onclick="toggleMed('${escAttrJs(k)}')" onkeydown="_chipKeydown(event)">${escHtml(m.label)}</div>`;}).join('');updateMedNote();}
function toggleMed(k){selectedMeds.has(k)?selectedMeds.delete(k):selectedMeds.add(k);renderMedChips();updatePfCounts();}
function updateMedNote(){const n=document.getElementById('med-note');if(!n)return;if(selectedMeds.size===0){n.style.display='none';return;}n.style.display='block';const avoidAll=new Set(),cautionAll=new Set(),extraAll=new Set();selectedMeds.forEach(k=>{const m=MEDS[k];if(!m)return;m.avoid.forEach(x=>avoidAll.add(x));m.caution.forEach(x=>cautionAll.add(x));m.extra.forEach(x=>extraAll.add(x));});n.innerHTML=`${avoidAll.size>0?'⚠ Will exclude: '+[...avoidAll].join(', ')+'. ':''}${cautionAll.size>0?'⚡ Will flag cautions on: '+[...cautionAll].join(', ')+'. ':''}${extraAll.size>0?'✚ Will add: '+[...extraAll].join(', ')+'.':''}`;}
function getMedInteractions(){const avoidAll=new Set(),cautionMap={},extraAll=new Set(),notes=[];selectedMeds.forEach(k=>{const m=MEDS[k];if(!m)return;m.avoid.forEach(x=>avoidAll.add(x));m.caution.forEach(x=>{if(!cautionMap[x])cautionMap[x]=[];cautionMap[x].push(m.label);});m.extra.forEach(x=>extraAll.add(x));notes.push({med:m.label,note:m.note});});return{avoid:avoidAll,caution:cautionMap,extra:[...extraAll],notes};}

/* ──────────────────────────────────────────────────────────────────────────
   Plan B3 — Form preferences. Maps a generic supplement recommendation
   to the optimal form variant given the user's profile. The augmentation
   pass walks each `recs` entry and annotates _preferredForm + _formReason.
   Order matters: first matching variant wins. Use `default: true` to
   provide a fallback when no specific test fires.
   ────────────────────────────────────────────────────────────────────────── */
const FORM_PREFERENCES = {
  'Vitamin B12': [
    {form:'Methylcobalamin (high-dose neurological)',
     test:({meds, conds})=> [...meds].some(k=>['ssri','tricyclic','atypical_antidep'].includes(k)) || conds.has('depression') || conds.has('neuropathy'),
     reason:'methylcobalamin is preferred for neurological / mood contexts (active form, crosses BBB)'},
    {form:'Hydroxocobalamin',
     test:({meds, conds})=> [...meds].some(k=>['ppi','h2_blocker','metformin'].includes(k)) || conds.has('celiac'),
     reason:'hydroxocobalamin is more absorbable when gastric acid is reduced (PPI/H2 blocker/metformin/atrophic gastritis/celiac)'},
    {form:'Adenosylcobalamin (dibencozide)',
     test:({conds})=> conds.has('cfs') || conds.has('fibromyalgia'),
     reason:'adenosylcobalamin is the mitochondrial-active B12 form; useful in fatigue / mitochondrial protocols'},
    {form:'Methylcobalamin (high-dose neurological)', default:true,
     reason:'methylcobalamin is the preferred active form for most adults; superior to cyanocobalamin in absorption and tissue retention'}
  ],
  'Folate (5-MTHF)': [
    // Already the active form — the legacy recommendation might use 'Folic acid (synthetic)'
    {form:'Folate (5-MTHF)', default:true,
     reason:'5-MTHF (methylfolate) is the active form, preferable to folic acid for everyone, essential for MTHFR variants'}
  ],
  'Folic acid (synthetic)': [
    {form:'Folate (5-MTHF)', default:true,
     reason:'5-MTHF is preferred over synthetic folic acid — works regardless of MTHFR status, no unmetabolized folic acid risk'}
  ],
  'Magnesium': [
    {form:'Magnesium glycinate',
     test:({conds})=> conds.has('insomnia') || conds.has('anxiety') || conds.has('rheumatoid_arthritis'),
     reason:'glycinate is best-tolerated, supports sleep + anxiety + minimal laxative effect'},
    {form:'Magnesium citrate',
     test:({conds})=> conds.has('ibs_c') || conds.has('kidney_stones'),
     reason:'citrate is preferred for constipation relief and prevents calcium-oxalate stones'},
    {form:'Magnesium L-threonate',
     test:({conds})=> conds.has('cfs') || conds.has('long_covid') || conds.has('adhd'),
     reason:'L-threonate crosses the blood-brain barrier — preferred for cognitive/CNS endpoints'},
    {form:'Magnesium taurate',
     test:({conds})=> conds.has('atrial_fibrillation') || conds.has('heart_failure') || conds.has('bp'),
     reason:'taurate has cardiovascular evidence (ratio with taurine supports cardiac rhythm and BP)'},
    {form:'Magnesium glycinate', default:true,
     reason:'glycinate is the most-recommended general-purpose form — well-tolerated and high-bioavailability'}
  ],
  'Iron': [
    {form:'Ferrous bisglycinate (gentle iron)', default:true,
     reason:'bisglycinate is gentler on the gut than ferrous sulfate and has comparable absorption — preferred for chronic dosing'}
  ],
  'Calcium': [
    {form:'Calcium hydroxyapatite (MCHC)',
     test:({conds})=> conds.has('osteoporosis'),
     reason:'MCHC carries the protein matrix bone needs — small advantage in osteoporosis protocols vs carbonate/citrate'},
    {form:'Calcium carbonate/citrate (bone health)',
     test:({meds})=> [...meds].some(k=>['ppi','h2_blocker'].includes(k)),
     reason:'citrate (over carbonate) is preferred when gastric acid is suppressed (PPI/H2 blocker)'},
    {form:'Calcium carbonate/citrate (bone health)', default:true,
     reason:'standard well-tolerated forms — take with food for absorption'}
  ],
  'Curcumin (bioavailable form)': [
    {form:'Meriva curcumin (phytosome)', default:true,
     reason:'phytosome (Meriva) and similar branded forms have ~30× the bioavailability of plain curcumin extract'}
  ],
  'CoQ10 (Ubiquinol)': [
    // Already the better form — leave default.
    {form:'CoQ10 (Ubiquinol)', default:true,
     reason:'ubiquinol is the reduced/active form; preferred over ubiquinone in older adults (>40) and those with statin myopathy'}
  ],
  'Selenium': [
    {form:'Selenium', default:true,
     reason:'selenomethionine is the standard form; cap at 200 mcg/day to avoid selenosis'}
  ],
  'Zinc': [
    {form:'Zinc bisglycinate',
     test:({conds})=> conds.has('gut') || conds.has('ibs_d') || conds.has('ibd_uc') || conds.has('ibd_crohn'),
     reason:'bisglycinate is gentlest on a sensitive gut'},
    {form:'Zinc carnosine',
     test:({conds})=> conds.has('gerd') || conds.has('gut'),
     reason:'zinc-carnosine has specific evidence for gastric mucosal healing'},
    {form:'Zinc bisglycinate', default:true,
     reason:'bisglycinate is well-tolerated and high-bioavailability for general use'}
  ]
};

/* ──────────────────────────────────────────────────────────────────────────
   Plan B2/B5/B6 — Profile accuracy augmentation pass (added 2026-05-04).
   Runs after the demographic/goal/condition/bloodwork composition layers but
   before final render. Three jobs:
     1. CONDITION-AWARE FILTERING — uses the new CONDITIONS schema fields
        (supps_avoid, supps_caution, dose_modifiers) added in Plan A2.
     2. DRUG-PAIR FILTERING — uses DRUG_INTERACTIONS.pairs explicit severity
        (avoid|caution|extra) layered on top of class-level med-interaction
        filtering. Catches per-molecule overrides the class layer misses.
     3. CONFIDENCE LABELS — assigns A/B/C confidence based on tier-quality
        plus the number of supporting layers (biomarkers, conditions, goals).
   Each pass mutates the recs[] array in place and returns a `blocked` array
   of removed items so the UI can surface "removed because..." entries.
   Backward-compatible: skips silently if new schema fields aren't present.
   ────────────────────────────────────────────────────────────────────────── */

/* Serotonergic stacking lists — hoisted to module scope so BOTH
   profileAugmentationPass (base recs) and _enforceHardBlocks (late-add safety
   net) read one source of truth. */
const _SEROTONERGIC_SUPPS = new Set([
  "St. John's Wort", '5-HTP', 'S-Adenosylmethionine (SAMe)',
  'Tryptophan (L-tryptophan)', 'L-Tryptophan',
  'Methylene blue (pharmaceutical grade)'
]);
const _SEROTONERGIC_DRUG_CLASSES = new Set([
  'ssri','snri','tricyclic','atypical_antidep','maoi','triptan','tramadol','dextromethorphan','linezolid','methylene_blue'
]);

/* Build a read-only predicate that returns a block-reason object for any
   supplement name that must be HARD-REMOVED for the current profile:
   condition supps_avoid (incl. the synthetic 'pregnant' condition), serotonergic
   stacking, drug-pair 'avoid', current-smoker beta-carotene, allergy, and
   diet-avoid. This mirrors the hard-removal criteria profileAugmentationPass
   applies to the base recs. Derivation only — never mutates state.
   Why this exists: the blood-work and goal-follow-up paths add supplements AFTER
   profileAugmentationPass runs, and those paths only checked mi.avoid /
   _profileBlocked — so a contraindicated supp pulled in by a follow-up answer
   (e.g. pregnant + "Cholesterol" → Berberine) bypassed every hard filter. */
function _buildHardAvoidPredicate(){
  const health = (typeof getHealthStatus === 'function') ? getHealthStatus() : null;
  const impliedConds = new Set();
  if(health && typeof CONDITIONS !== 'undefined'){
    if(health.kidney === 'moderate' && CONDITIONS.ckd_stage_3) impliedConds.add('ckd_stage_3');
    if(health.kidney === 'severe' && CONDITIONS.ckd_stage_4_5) impliedConds.add('ckd_stage_4_5');
    if(health.liver === 'cirrhosis' && CONDITIONS.liver) impliedConds.add('liver');
    if(health.liver === 'impaired' && CONDITIONS.nafld) impliedConds.add('nafld');
    if(typeof profilePregnancyCaution === 'function' && profilePregnancyCaution() && CONDITIONS.pregnant) impliedConds.add('pregnant');
  }
  const effectiveConds = new Set([...(typeof selectedConds!=='undefined'?selectedConds:[]), ...impliedConds]);
  const condAvoid = {};
  if(typeof CONDITIONS !== 'undefined'){
    effectiveConds.forEach(k => {
      const c = CONDITIONS[k]; if(!c) return;
      (c.supps_avoid||[]).forEach(n => { (condAvoid[n] = condAvoid[n] || []).push(c.label); });
    });
  }
  const allergyMatchers = [];
  if(health && health.allergies && health.allergies.length && typeof ALLERGY_TO_SUPP_PATTERNS !== 'undefined'){
    health.allergies.forEach(a => { (ALLERGY_TO_SUPP_PATTERNS[a]||[]).forEach(re => allergyMatchers.push({re, allergy:a})); });
  }
  const dietMatchers = [];
  if(health && health.diets && health.diets.length && typeof DIET_TO_SUPP_PATTERNS !== 'undefined'){
    health.diets.forEach(d => { const cfg = DIET_TO_SUPP_PATTERNS[d]; if(!cfg) return; (cfg.avoid||[]).forEach(re => dietMatchers.push({re, diet:d, reason:cfg.reason})); });
  }
  const smokingCurrent = !!(health && health.smoking === 'current');
  let onSerotonergic = false;
  if(typeof selectedMeds !== 'undefined'){ for(const k of selectedMeds){ if(_SEROTONERGIC_DRUG_CLASSES.has(k)){ onSerotonergic = true; break; } } }
  if(!onSerotonergic && typeof selectedDrugs !== 'undefined' && typeof DRUG_INTERACTIONS !== 'undefined' && DRUG_INTERACTIONS.drugs){
    for(const dk of selectedDrugs){ const d = DRUG_INTERACTIONS.drugs[dk]; if(d && d.class && _SEROTONERGIC_DRUG_CLASSES.has(d.class)){ onSerotonergic = true; break; } }
  }
  const drugAvoid = {};
  if(typeof DRUG_INTERACTIONS !== 'undefined' && DRUG_INTERACTIONS.pairs){
    const userDrugs = new Set();
    if(typeof selectedDrugs !== 'undefined'){ [...selectedDrugs].forEach(d => { const k = (typeof resolveDrugKey === 'function') ? resolveDrugKey(d) : String(d).toLowerCase(); if(k) userDrugs.add(k); }); }
    if(typeof selectedMeds !== 'undefined' && DRUG_INTERACTIONS.drugs){
      const t = DRUG_INTERACTIONS.drugs;
      [...selectedMeds].forEach(ck => { Object.keys(t).forEach(dkey => { if(t[dkey] && t[dkey].class === ck) userDrugs.add(dkey); }); });
    }
    if(userDrugs.size){
      DRUG_INTERACTIONS.pairs.forEach(p => { if(userDrugs.has(p.drug) && p.severity === 'avoid'){ (drugAvoid[p.supp] = drugAvoid[p.supp] || []).push(p); } });
    }
  }
  return function(name){
    if(condAvoid[name]) return { reason:`condition: avoid in ${condAvoid[name].join(' & ')}`, sourcedBy:'condition_avoid', labels:condAvoid[name] };
    if(onSerotonergic && _SEROTONERGIC_SUPPS.has(name)) return { reason:'serotonergic medication on board — additive serotonin-syndrome risk', sourcedBy:'serotonergic_hard_block', source:'NCCIH / FDA on serotonergic stacking' };
    if(drugAvoid[name]){ const w = drugAvoid[name][0]; return { reason:`drug interaction: ${w.mechanism}`, sourcedBy:'drug_avoid', drug:w.drug, mechanism:w.mechanism, source:w.source }; }
    if(smokingCurrent && /^beta-carotene/i.test(name)) return { reason:'current smoker — beta-carotene increased lung-cancer mortality in the CARET trial', sourcedBy:'smoking', source:'CARET trial / NEJM 1996' };
    const am = allergyMatchers.find(m => m.re.test(name)); if(am) return { reason:`allergy: contains ${am.allergy}`, sourcedBy:'allergy', allergy:am.allergy };
    const dm = dietMatchers.find(m => m.re.test(name)); if(dm) return { reason:`diet (${dm.diet}): ${dm.reason}`, sourcedBy:'diet', diet:dm.diet };
    return null;
  };
}

/* Late-add safety net. Runs AFTER all late-add paths (blood work + goal
   follow-ups). Strips any rec that violates the hard-avoid predicate and logs
   it to blockedArr so the "removed because…" section stays accurate. Strict
   filter — can only remove contraindicated items, never add. */
function _enforceHardBlocks(recs, blockedArr){
  let pred;
  try { pred = _buildHardAvoidPredicate(); } catch(e){ return; }
  if(typeof pred !== 'function') return;
  for(let i = recs.length - 1; i >= 0; i--){
    const hit = pred(recs[i].n);
    if(hit){
      if(Array.isArray(blockedArr) && !blockedArr.some(b => b && b.n === recs[i].n)){
        blockedArr.push(Object.assign({ n: recs[i].n }, hit));
      }
      recs.splice(i, 1);
    }
  }
}

function profileAugmentationPass(recs, opts){
  opts = opts || {};
  const blocked = [];
  const _suppByName = (typeof window!=='undefined' && window._suppByName) || (typeof globalThis!=='undefined' && globalThis._suppByName);

  // ── Pass 0: Health Status (Plan B1) — derive implied conditions from
  // kidney/liver inputs WITHOUT mutating the global selectedConds Set
  // (mutating it leaks state across renders and pollutes the chips UI).
  // Instead we build a *local* effective-conds set used only here.
  const health = (typeof getHealthStatus === 'function') ? getHealthStatus() : null;
  const _impliedConds = new Set();
  if(health && typeof CONDITIONS !== 'undefined'){
    if(health.kidney === 'moderate' && CONDITIONS.ckd_stage_3) _impliedConds.add('ckd_stage_3');
    if(health.kidney === 'severe' && CONDITIONS.ckd_stage_4_5) _impliedConds.add('ckd_stage_4_5');
    if(health.liver === 'cirrhosis' && CONDITIONS.liver) _impliedConds.add('liver');
    if(health.liver === 'impaired' && CONDITIONS.nafld) _impliedConds.add('nafld');
    /* Round-4 fix: inject 'pregnant' synthetic condition so the hard-avoid list
       (teratogens, abortifacients, uterine stimulants) prunes recommendations. */
    if(typeof profilePregnancyCaution === 'function' && profilePregnancyCaution() && CONDITIONS.pregnant) _impliedConds.add('pregnant');
  }
  const effectiveConds = new Set([...(typeof selectedConds!=='undefined'?selectedConds:[]), ..._impliedConds]);

  // ── Pass A: Allergy hard-filter (Plan B1) — remove supps matching allergen patterns ──
  if(health && health.allergies && health.allergies.length && typeof ALLERGY_TO_SUPP_PATTERNS !== 'undefined'){
    const allergyMatchers = [];
    health.allergies.forEach(a => {
      (ALLERGY_TO_SUPP_PATTERNS[a]||[]).forEach(re => allergyMatchers.push({re, allergy:a}));
    });
    for(let i = recs.length - 1; i >= 0; i--){
      const r = recs[i];
      const hit = allergyMatchers.find(m => m.re.test(r.n));
      if(hit){
        blocked.push({
          n: r.n,
          reason: `allergy: contains ${hit.allergy}`,
          sourcedBy: 'allergy',
          allergy: hit.allergy
        });
        recs.splice(i, 1);
      }
    }
  }

  // ── Pass A2: Diet-pattern filter (Plan B1 round 2) ──
  if(health && health.diets && health.diets.length && typeof DIET_TO_SUPP_PATTERNS !== 'undefined'){
    const dietMatchers = [];
    /* Round-4 fix: diet rules can also have a `boost` array (keto, mediterranean,
       etc.) that flags supplements as diet-aligned. Boosts annotate the rec with
       `_dietBoost` so the UI can credit the diet context; they don't change order. */
    const boostMatchers = [];
    health.diets.forEach(d => {
      const cfg = DIET_TO_SUPP_PATTERNS[d];
      if(!cfg) return;
      (cfg.avoid||[]).forEach(re => dietMatchers.push({re, diet: d, reason: cfg.reason}));
      (cfg.boost||[]).forEach(re => boostMatchers.push({re, diet: d, reason: cfg.reason}));
    });
    for(let i = recs.length - 1; i >= 0; i--){
      const r = recs[i];
      const hit = dietMatchers.find(m => m.re.test(r.n));
      if(hit){
        blocked.push({
          n: r.n,
          reason: `diet (${hit.diet}): ${hit.reason}`,
          sourcedBy: 'diet',
          diet: hit.diet
        });
        recs.splice(i, 1);
      }
    }
    /* Apply boost annotations to remaining recs. */
    if(boostMatchers.length){
      recs.forEach(function(r){
        const m = boostMatchers.find(function(b){ return b.re.test(r.n); });
        if(m){
          r._dietBoost = r._dietBoost || [];
          if(r._dietBoost.indexOf(m.diet) === -1) r._dietBoost.push(m.diet);
        }
      });
    }
  }

  // ── Pass B: Smoking-specific filters (Plan B1) ──
  if(health && health.smoking === 'current'){
    // β-carotene + current smokers → CARET trial showed harm
    for(let i = recs.length - 1; i >= 0; i--){
      const r = recs[i];
      if(/^beta-carotene/i.test(r.n)){
        blocked.push({
          n: r.n,
          reason: 'current smoker — beta-carotene supplementation increased lung-cancer mortality in the CARET trial',
          sourcedBy: 'smoking',
          source: 'CARET trial / NEJM 1996'
        });
        recs.splice(i, 1);
      }
    }
  }

  // ── Pass 1: Condition-aware caution/avoid (Plan A2 schema) ──
  // For each effective condition (selected + health-implied), gather
  // supps_avoid and supps_caution. Apply.
  const condAvoidMap = {};   // suppName -> [condition labels]
  const condCautionMap = {}; // suppName -> [{cond, dose_modifier?}]
  const condDoseModifiers = {};
  if(typeof CONDITIONS !== 'undefined'){
    effectiveConds.forEach(k => {
      const c = CONDITIONS[k];
      if(!c) return;
      (c.supps_avoid||[]).forEach(n => {
        condAvoidMap[n] = condAvoidMap[n] || [];
        condAvoidMap[n].push(c.label);
      });
      (c.supps_caution||[]).forEach(n => {
        condCautionMap[n] = condCautionMap[n] || [];
        condCautionMap[n].push({cond: c.label, key: k});
      });
      if(c.dose_modifiers){
        Object.entries(c.dose_modifiers).forEach(([n, mod]) => {
          condDoseModifiers[n] = condDoseModifiers[n] || [];
          condDoseModifiers[n].push({cond: c.label, modifier: mod});
        });
      }
    });
  }

  // Filter avoid (remove + log)
  const beforeLen = recs.length;
  for(let i = recs.length - 1; i >= 0; i--){
    const r = recs[i];
    if(condAvoidMap[r.n]){
      blocked.push({
        n: r.n,
        reason: `condition: avoid in ${condAvoidMap[r.n].join(' & ')}`,
        sourcedBy: 'condition_avoid',
        labels: condAvoidMap[r.n]
      });
      recs.splice(i, 1);
    }
  }

  // Mark caution (annotate but don't remove)
  recs.forEach(r => {
    if(condCautionMap[r.n]){
      r._condCautions = condCautionMap[r.n];
      // If supp was 'essential' or 'recommended', demote to 'consider' (severity-aware)
      if(r.p === 'essential') r.p = 'recommended';
      else if(r.p === 'recommended') r.p = 'consider';
    }
    if(condDoseModifiers[r.n]){
      r._doseModifiers = condDoseModifiers[r.n];
    }
  });

  /* Round-4 fix: serotonergic hard-block. When the user is on any SSRI / SNRI /
     TCA / atypical-antidepressant / MAOI / lithium / methylene-blue, prune the
     serotonergic supplements (St. John's Wort, 5-HTP, SAMe, L-tryptophan,
     Saffron at high dose) regardless of which condition or goal the engine
     used to pull them in. Defensive belt-and-suspenders — the per-drug-pair
     table already covers most pairs but a goal-driven addition (depression →
     SAMe) can slip through if the per-pair entry is missing. */
  /* _SEROTONERGIC_SUPPS and _SEROTONERGIC_DRUG_CLASSES are now module-level
     constants (shared with the late-add safety net) — see top of file. */
  const _onSerotonergic = (function(){
    if(typeof selectedMeds !== 'undefined'){
      for(const k of selectedMeds){ if(_SEROTONERGIC_DRUG_CLASSES.has(k)) return true; }
    }
    if(typeof selectedDrugs !== 'undefined' && typeof DRUG_INTERACTIONS !== 'undefined' && DRUG_INTERACTIONS.drugs){
      for(const dk of selectedDrugs){
        const d = DRUG_INTERACTIONS.drugs[dk];
        if(d && d.class && _SEROTONERGIC_DRUG_CLASSES.has(d.class)) return true;
      }
    }
    return false;
  })();
  if(_onSerotonergic){
    for(let i = recs.length - 1; i >= 0; i--){
      if(_SEROTONERGIC_SUPPS.has(recs[i].n)){
        blocked.push({
          n: recs[i].n,
          reason: 'serotonergic medication on board — additive serotonin-syndrome risk',
          sourcedBy: 'serotonergic_hard_block',
          source: 'NCCIH / FDA black-box on serotonergic stacking'
        });
        recs.splice(i, 1);
      }
    }
  }

  // ── Pass 2: Drug-pair explicit severity (DRUG_INTERACTIONS.pairs) ──
  // Round-4 fix: use BOTH selectedDrugs (typeahead) and infer from selectedMeds
  // (legacy class-level chips). Previously this only read selectedDrugs, so a user
  // who picked "Statin" from the class chip but never typed into the typeahead
  // got no per-pair severity layer at all.
  if(typeof DRUG_INTERACTIONS !== 'undefined' && DRUG_INTERACTIONS.pairs){
    const userDrugs = new Set();
    if(typeof selectedDrugs !== 'undefined'){
      [...selectedDrugs].forEach(d => {
        const k = (typeof resolveDrugKey === 'function') ? resolveDrugKey(d) : (String(d).toLowerCase());
        if(k) userDrugs.add(k);
      });
    }
    /* Round-4: also expand selectedMeds class keys → representative drug keys.
       For each class, pick all drugs whose `class` matches; this lets the per-pair
       table fire for class-only users at the cost of being slightly broader. */
    if(typeof selectedMeds !== 'undefined' && typeof DRUG_INTERACTIONS.drugs !== 'undefined'){
      const _drugTable = DRUG_INTERACTIONS.drugs;
      [...selectedMeds].forEach(function(classKey){
        Object.keys(_drugTable).forEach(function(drugKey){
          const d = _drugTable[drugKey];
          if(d && d.class === classKey) userDrugs.add(drugKey);
        });
      });
    }
    // Build pair lookup: drugKey -> { suppName -> {severity, mechanism, source} }
    const drugSuppMap = {};
    if(userDrugs.size > 0){
      DRUG_INTERACTIONS.pairs.forEach(p => {
        if(userDrugs.has(p.drug)){
          if(!drugSuppMap[p.supp]) drugSuppMap[p.supp] = [];
          drugSuppMap[p.supp].push(p);
        }
      });
    }

    // Apply per-rec
    for(let i = recs.length - 1; i >= 0; i--){
      const r = recs[i];
      const conflicts = drugSuppMap[r.n];
      if(!conflicts || !conflicts.length) continue;
      // Find the worst severity
      const worst = conflicts.reduce((acc, c) => {
        const order = {avoid:3, caution:2, extra:1};
        return (order[c.severity]||0) > (order[acc.severity]||0) ? c : acc;
      });
      if(worst.severity === 'avoid'){
        blocked.push({
          n: r.n,
          reason: `drug interaction: ${worst.mechanism}`,
          sourcedBy: 'drug_avoid',
          drug: worst.drug,
          mechanism: worst.mechanism,
          source: worst.source
        });
        recs.splice(i, 1);
      } else if(worst.severity === 'caution'){
        r._drugPairCautions = conflicts.filter(c => c.severity !== 'extra');
        // Demote one bucket
        if(r.p === 'essential') r.p = 'recommended';
        else if(r.p === 'recommended') r.p = 'consider';
      }
      // 'extra' severity is informational — annotate without demoting
      if(worst.severity === 'extra' || conflicts.some(c => c.severity === 'extra')){
        r._drugPairExtras = conflicts.filter(c => c.severity === 'extra');
      }
    }
  }

  // ── Pass 2.5: Form selection (Plan B3) ──
  // For "generic parent" recs (e.g., 'Vitamin B12', 'Magnesium', 'Iron'),
  // suggest the optimal form variant given the user's profile inputs.
  // We DON'T replace the rec — we annotate _preferredForm + _formReason so the
  // card can surface "Best form for your profile: X" without disrupting the
  // existing dose-recommendation logic which is keyed on the generic name.
  if(typeof FORM_PREFERENCES !== 'undefined'){
    recs.forEach(r => {
      const variants = FORM_PREFERENCES[r.n];
      if(!variants) return;
      // Walk variants in order; first match wins.
      for(const v of variants){
        const ok = (typeof v.test === 'function') ? v.test({health, conds: effectiveConds, meds: typeof selectedMeds!=='undefined'?selectedMeds:new Set()}) : !!v.default;
        if(ok){
          r._preferredForm = v.form;
          r._formReason = v.reason;
          break;
        }
      }
    });
  }

  // ── Pass 3: Confidence label (A/B/C) ──
  // A: high tier evidence (e+s ≥ 8) AND ≥2 layers support OR critical biomarker
  // B: e+s ≥ 6, single supportive layer
  // C: preliminary or extrapolated
  recs.forEach(r => {
    const e = r.e || 0;
    const sr = r.s || 0;  // safety score (0–5); paired with efficacy `e` for the evidence-quality sum.
                          // NOTE: rec objects carry `e`/`s` (efficacy/safety), never `r` — the old `r.r`
                          // read 0 for every card, pinning all confidence labels to "C". (Fixed 2026-05-29.)
    const evScore = e + sr;
    const layerCount = (r._goalExtra ? 1 : 0) + (r._condExtra ? 1 : 0) + (r._bwExtra ? 1 : 0) + (r.tf ? 1 : 0);
    let conf = 'C';
    if(evScore >= 8 && (layerCount >= 2 || (r._bwTriggers && r._bwTriggers.some(t => t.status === 'critical')))){
      conf = 'A';
    } else if(evScore >= 6 && layerCount >= 1){
      conf = 'B';
    } else if(evScore >= 6){
      conf = 'B';
    }
    // Demote confidence if any caution flag
    if(r._condCautions || r._drugPairCautions){
      conf = (conf === 'A') ? 'B' : conf;
    }
    r._confidence = conf;
  });

  return blocked;
}

/* Plan B5 — render the "blocked / removed" mini-section above the recommendations.
   Surfaces items that the augmentation pass dropped, with reason + source.
   Idempotent: renders nothing when blocked is empty; replaces existing render otherwise. */
function renderBlockedItems(blocked){
  if(typeof document === 'undefined') return;
  const containerId = 'profile-blocked-mini';
  let el = document.getElementById(containerId);
  if(!blocked || !blocked.length){
    if(el) el.remove();
    return;
  }
  // Group by reason source for cleaner display
  const byKind = {};
  blocked.forEach(b => {
    const kind = b.sourcedBy || 'other';
    byKind[kind] = byKind[kind] || [];
    byKind[kind].push(b);
  });
  const kindLabels = {
    'condition_avoid': 'Avoided due to your conditions',
    'drug_avoid': 'Avoided due to drug interactions',
    'other': 'Removed'
  };
  const html = `
    <div id="${containerId}" style="background:#FEF3C7;border:1px solid #FCD34D;border-radius:10px;padding:12px 16px;margin:8px 0">
      <div style="font-weight:700;font-size:12px;color:#92400E;text-transform:uppercase;letter-spacing:0.5px;margin-bottom:8px">⚠ ${blocked.length} supplement${blocked.length===1?'':'s'} removed for safety</div>
      ${Object.entries(byKind).map(([k, items]) => `
        <div style="margin-top:8px">
          <div style="font-size:11px;color:#78350F;font-weight:600;margin-bottom:3px">${kindLabels[k]||k}</div>
          ${items.map(b => `
            <div style="font-size:12px;color:#451A03;padding:4px 0">
              <b>${b.n}</b> — ${b.reason}
              ${b.source ? `<span style="color:#92400E;font-size:10px"> · ${b.source}</span>` : ''}
            </div>
          `).join('')}
        </div>
      `).join('')}
      <div style="font-size:10px;color:#78350F;margin-top:8px;font-style:italic">These supplements would conflict with your stated conditions or medications. Talk to your prescriber if you have questions.</div>
    </div>
  `;
  // Insert right before the essentials section (or fall back to res-sh)
  const anchor = document.getElementById('ess-sec') || document.getElementById('res-chips')?.parentElement;
  if(anchor && anchor.parentElement){
    if(el) el.outerHTML = html;
    else anchor.insertAdjacentHTML('beforebegin', html);
  }
}
function dots(n,tp){return Array.from({length:5},(_,i)=>`<div class="rt-dot ${i<n?'on-'+tp:''}"></div>`).join('');}
function rHtml(e,s,r,o,c,d){return`<div class="rt-section">${e!=null?`<div class="rt-row"><span class="rt-lbl">Efficacy</span><div class="rt-dots">${dots(e,'e')}</div><span class="rt-text">${EL[e]||''}</span></div>`:''}${s!=null?`<div class="rt-row"><span class="rt-lbl">Safety</span><div class="rt-dots">${dots(s,s<=2?'d':'s')}</div><span class="rt-text">${SL[s]||''}</span></div>`:''}${r!=null?`<div class="rt-row"><span class="rt-lbl">Research</span><div class="rt-dots">${dots(r,r<=2?'d':'e')}</div><span class="rt-text">${RL[r]||''}</span></div>`:''}${o!=null?`<div class="rt-row"><span class="rt-lbl">Onset</span><div class="rt-dots">${dots(o,o<=2?'d':'s')}</div><span class="rt-text">${OL[o]||''}</span></div>`:''}${c!=null?`<div class="rt-row"><span class="rt-lbl">Value</span><div class="rt-dots">${dots(c,c<=2?'d':'e')}</div><span class="rt-text">${CL[c]||''}</span></div>`:''}${d!=null?`<div class="rt-row"><span class="rt-lbl">Interact.</span><div class="rt-dots">${dots(d,d<=2?'d':'s')}</div><span class="rt-text">${DL[d]||''}</span></div>`:''}</div>`;}

function toggleSrcSidebar(){const d=document.getElementById('src-detail2');if(!d)return;const open=d.classList.toggle('open');const chv=document.getElementById('chv2');if(chv)chv.classList.toggle('open',open);const sml=document.getElementById('sml2');if(sml)sml.textContent=open?'Hide sources':'More info on sources';}
function decodeContact(e){e.preventDefault();const p=['yvese','ggleston','@','gm','ail','.com'];window.location.href='mai'+'lto:'+p.join('');}
// Minimal email format validator — accepts nearly anything with a local@domain.tld shape.
function isValidEmail(s){return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);}
function submitContrib(){const inp=document.getElementById('contrib-email');if(!inp)return;const email=inp.value.trim();if(!isValidEmail(email)){inp.style.borderColor='var(--t4c)';return;}const btn=document.querySelector('.abt-cta-email button');if(!btn)return;btn.textContent='Sending...';btn.disabled=true;fetch('https://formspree.io/f/mnjoylkz',{method:'POST',headers:{'Content-Type':'application/json','Accept':'application/json'},body:JSON.stringify({email:email,source:'contributor',date:new Date().toISOString()})}).then(r=>{if(r.ok){const form=document.querySelector('.abt-cta-email');if(form)form.style.display='none';const ok=document.getElementById('contrib-success');if(ok)ok.style.display='block';}else{btn.textContent='Try again';btn.disabled=false;}}).catch(err=>{console.warn('[SupplementScore] contrib submission failed',err);btn.textContent='Try again';btn.disabled=false;});}
function ageGroup(a){if(a<26)return'Young adult (18–25)';if(a<31)return'Young adult (26–30)';if(a<46)return'Adult (31–45)';if(a<61)return'Middle-aged adult (46–60)';if(a<76)return'Senior adult (61–75)';return'Older adult (76+)';}
function updAge(v){const el=document.getElementById('age-grp');if(el)el.textContent=ageGroup(parseInt(v));}
function stepAge(d){const el=document.getElementById('asl');if(!el)return;let v=parseInt(el.value||35)+d;v=Math.max(18,Math.min(90,v));el.value=v;updAge(v);}
function clampAge(el){if(!el)return;let v=parseInt(el.value);if(isNaN(v))v=35;v=Math.max(18,Math.min(90,v));el.value=v;updAge(v);}
const _ageInput=document.getElementById('asl');
if(_ageInput){
  _ageInput.addEventListener('input',function(){updAge(this.value);});
  updAge(_ageInput.value);
}
let sex=null;
/* null means the question was skipped. Skipping keeps pregnancy warnings on.
   Older saved profiles used sex 'fp'. */
let pregnantOrBf=null;
function _paintSex(){
  const bm=document.getElementById('bm'),bf=document.getElementById('bf');
  if(bm){bm.className='pf-sex-opt sx-btn'+(sex==='m'?' on-m':'');bm.setAttribute('aria-checked',sex==='m'?'true':'false');}
  if(bf){bf.className='pf-sex-opt sx-btn'+(sex==='f'?' on-f':'');bf.setAttribute('aria-checked',sex==='f'?'true':'false');}
  const no=document.getElementById('preg-no'),yes=document.getElementById('preg-yes');
  const answered=pregnantOrBf===true||pregnantOrBf===false;
  if(no){no.className='pf-sex-opt sx-btn'+(answered&&!pregnantOrBf?' on-f':'');no.setAttribute('aria-checked',answered&&!pregnantOrBf?'true':'false');}
  if(yes){yes.className='pf-sex-opt sx-btn'+(answered&&pregnantOrBf?' on-fp':'');yes.setAttribute('aria-checked',answered&&pregnantOrBf?'true':'false');}
  const field=document.getElementById('preg-field');
  if(field){
    const hide=sex==='m';
    field.hidden=hide;
    field.style.display=hide?'none':'';
  }
}
function pickSex(s){
  if(s==='fp'){sex='f';pregnantOrBf=true;_paintSex();const serr=document.getElementById('serr');if(serr)serr.style.display='none';return;}
  if(s!=='m'&&s!=='f')return;
  sex=s;_paintSex();
  const serr=document.getElementById('serr');if(serr)serr.style.display='none';
}
function setPregnantOrBf(yes){pregnantOrBf=!!yes;_paintSex();}
/* Explicit yes only. Dose text and the summary line use this. */
function profileIsPregnant(){return pregnantOrBf===true&&sex!=='m';}
/* Unanswered stays cautious. Male hides the question and turns the warnings off. */
function profilePregnancyCaution(){return sex!=='m'&&pregnantOrBf!==false;}
function profileSexLabel(kind){
  const preg=profileIsPregnant();
  if(kind==='adj'){const base=sex==='m'?'Male':'Female';return preg?base+', pregnant or breastfeeding':base;}
  const base=sex==='m'?'man':'woman';
  return preg?base+' who is pregnant or breastfeeding':base;
}
function editP(){
  const vres=document.getElementById('v-res');if(vres)vres.style.display='none';
  const vin=document.getElementById('v-input');if(vin)vin.style.display='block';
  /* Round-4 fix: return to the highest step the user has reached so they can
     change one answer (e.g. kidney function on step 6) without re-walking the
     whole wizard. The jump rail also lets them step back further if they want. */
  const targetStep = (typeof wizMaxReached === 'number' && wizMaxReached >= 1 && wizMaxReached <= WIZ_TOTAL) ? wizMaxReached : 1;
  wizStep = targetStep;
  if(typeof _wizShowStep === 'function') _wizShowStep(targetStep);
  // Scroll to top
  window.scrollTo(0,0);
}
/* Round-4 fix: jump-rail to any step the user has reached. Renders into the
   container with id="wiz-jump-rail" if present in the DOM. */
function _wizJumpTo(n) {
  if (typeof n !== 'number' || n < 1 || n > WIZ_TOTAL) return;
  if (n > wizMaxReached) return; // can't skip ahead — only revisit
  wizStep = n;
  if (typeof _wizShowStep === 'function') _wizShowStep(n);
}
const _WIZ_STEP_LABELS = ['Goals','Plan','About','Conds','Meds','Health','Labs'];
function _wizPaintJumpRail() {
  const rail = document.getElementById('wiz-jump-rail');
  if (!rail) return;
  /* Round-4 fix: render the rail only after the user has reached step ≥ 2.
     On step 1 (or first visit) the rail is empty — CSS :empty rule hides it. */
  if (typeof wizMaxReached !== 'number' || wizMaxReached < 2) {
    rail.innerHTML = '';
    return;
  }
  rail.innerHTML = _WIZ_STEP_LABELS.map(function(label, i){
    const n = i + 1;
    const active = (n === wizStep);
    const reached = (n <= wizMaxReached);
    const cls = 'wiz-jump-step' + (active ? ' act' : '') + (reached ? ' done' : '');
    const onclick = reached ? ('onclick="_wizJumpTo(' + n + ')"') : '';
    const aria = active ? 'aria-current="step"' : (reached ? 'aria-label="Go to step ' + n + '"' : 'aria-disabled="true"');
    return '<div class="' + cls + '" role="button" tabindex="' + (reached ? '0' : '-1') + '" ' + aria + ' ' + onclick + '><span class="step-n">' + n + '</span>' + label + '</div>';
  }).join('');
}
function tbadge(t){const m=TM[t];return m&&(t==='t1'||t==='t2')?`<span class="tbadge" style="background:${m.bg};color:${m.tx}">${t==='t1'?'Tier 1':'Tier 2'}</span>`:'';}
function getRecs(age,sx){const isPreg=(sx==='fp')||(typeof profileIsPregnant==='function'&&profileIsPregnant()),iF=sx==='f'||sx==='fp'||isPreg,repAge=iF&&age>=18&&age<=50,young=age<31,midA=age>=31&&age<46,midAged=age>=46&&age<61,senior=age>=61;const r=[];r.push({n:'Vitamin D3',p:'essential',tier:'t1',tf:true,e:4,s:4,why:'Deficiency affects ~40% of adults globally. VITAL trial: 2,000 IU/day reduced cancer mortality 17% and autoimmune disease risk significantly.',dose:'1,000–2,000 IU/day is a common adult maintenance range. Discuss the dose with your doctor.'});r.push({n:'Magnesium',p:'essential',tier:'t1',tf:false,e:4,s:5,why:'NIH ODS: ~48% of Americans fall below the EAR. Supports sleep, insulin sensitivity, cardiovascular, and cognitive health.',dose:'200–400 mg/day magnesium glycinate (sleep/CNS) or malate (energy/exercise); 30–45 min before bed for sleep support'});if(sx==='m')r.push({n:'Zinc',p:'recommended',tier:'t1',tf:false,e:4,s:4,why:'Men lose zinc through sweat at higher rates and require it for testosterone biosynthesis, immune function, and prostate health.',dose:'15–25 mg/day zinc picolinate or bisglycinate (do not exceed 40 mg/day)'});if(repAge){r.push({n:'Iron',p:'essential',tier:'t2',tf:true,e:4,s:3,why:'WHO: iron deficiency anaemia affects 24.8% of the global population, disproportionately women of reproductive age.',dose:'30–60 mg/day ferrous bisglycinate — test ferritin first'});r.push({n:'Folate (5-MTHF)',p:'essential',tier:'t2',tf:false,e:4,s:4,why:'USPSTF Grade A. WHO: 400 mcg daily for all women of reproductive age. Neural tube defects form days 21–28 — must begin before conception.',dose:'400–600 mcg/day 5-MTHF (methylfolate), preferred over synthetic folic acid'});}if(isPreg){r.push({n:'Omega-3 (EPA/DHA)',p:'essential',tier:'t1',tf:false,e:4,s:4,why:'DHA is the primary structural fat in the foetal brain and retina. WHO recommends 300 mg DHA/day during pregnancy. CHILD cohort: higher maternal DHA linked to improved neurodevelopmental outcomes.',dose:'300–600 mg DHA/day (from 1–2 g EPA+DHA); choose a prenatal-formulated fish or algal oil'});r.push({n:'Calcium',p:'essential',tier:'t2',tf:false,e:4,s:4,why:'Foetal skeletal mineralisation draws heavily from maternal stores. NIH: requirements increase to 1,000–1,300 mg/day during pregnancy. WHO meta-analysis: calcium supplementation reduces preeclampsia risk by 55% in low-intake populations.',dose:'500 mg elemental calcium × 2 daily with meals; space 2 hours from iron'});r.push({n:'Ginger (Zingiber officinale)',p:'recommended',tier:'t2',tf:false,e:4,s:5,why:'Cochrane meta-analysis: significant reduction in nausea and vomiting of pregnancy. First-line non-pharmacological therapy.',dose:'1–1.5 g/day in divided doses for NVP'});r.push({n:'Vitamin B6 (P5P)',p:'recommended',tier:'t2',tf:false,e:3,s:3,why:'USPSTF recommends 10–25 mg TID for nausea and vomiting of pregnancy. ACOG first-line monotherapy for mild NVP.',dose:'10–25 mg × 3 daily. Do not exceed 100 mg/day.'});r.push({n:'Choline',p:'recommended',tier:'t2',tf:false,e:3,s:4,why:'NIH ODS: essential for foetal brain development and neural tube closure. Most prenatal vitamins do not contain adequate choline.',dose:'450–550 mg/day from food + supplementation'});r.push({n:'Iodine',p:'essential',tier:'t2',tf:false,e:4,s:3,why:'WHO: iodine requirements increase 50% during pregnancy. Deficiency is the most preventable cause of cognitive impairment in newborns.',dose:'About 220 mcg/day is a published pregnancy figure, counting food. Discuss iodine with your doctor.'});}if(young){r.push({n:'Creatine monohydrate',p:'recommended',tier:'t1',tf:false,e:5,s:5,why:'ISSN Level A — most evidence-backed performance supplement. NIH ODS: strong long-term safety record. 2024 data confirmed cognitive benefits.',dose:'3–5 g/day — no loading needed'});r.push({n:'Omega-3 (EPA/DHA)',p:'recommended',tier:'t1',tf:false,e:4,s:4,why:'NIH VITAL trial (25,871 participants): 2,000 mg/day cut MI by 28% and reduced cancer mortality 17%. Building cardiovascular foundation now maximises cumulative benefit.',dose:'1–2 g/day EPA+DHA from a quality fish oil'});r.push({n:'Ashwagandha (KSM-66)',p:'consider',tier:'t2',tf:false,e:4,s:3,why:'Reduces cortisol and stress reactivity — highly relevant during high-demand academic or work phases. Works cumulatively over 4–8 weeks.',dose:'300 mg KSM-66 with dinner; cycle 8 wks on, 2–4 wks off'});r.push({n:'L-Theanine',p:'consider',tier:'t2',tf:false,e:3,s:5,why:'Promotes relaxed alertness without sedation. Particularly effective for exam stress and focus during cognitive work.',dose:'100–200 mg for focus; 200–400 mg alone for calm/sleep support'});r.push({n:'Rhodiola rosea',p:'consider',tier:'t2',tf:false,e:3,s:4,why:'2025 meta-analysis (26 RCTs): significant improvements in VO2max and time to exhaustion. Also reduces perceived mental fatigue under stress.',dose:'200–400 mg/day standardised extract; 6–8 wks on, 2–4 wks off'});}if(midA){r.push({n:'Omega-3 (EPA/DHA)',p:'essential',tier:'t1',tf:false,e:4,s:4,why:'CVD risk begins its meaningful rise in this decade. NIH VITAL trial and 2025 meta-analysis (42 RCTs) both confirm significant CVD mortality and MI reduction.',dose:'1–2 g/day EPA+DHA. Higher (2–4 g/day) if triglycerides are elevated.'});r.push({n:'Creatine monohydrate',p:'recommended',tier:'t1',tf:false,e:5,s:5,why:'Muscle mass declines from the early 30s at ~1% per year. Creatine with resistance training is the most evidence-backed intervention.',dose:'3–5 g/day continuously'});r.push({n:'Vitamin K2 (MK-7)',p:'recommended',tier:'t2',tf:false,e:3,s:5,why:'Arterial calcification risk begins rising in the 30s. Rotterdam Study: 57% reduced cardiac mortality in those with highest MK-7 intake. Pairs synergistically with Vitamin D3.',dose:'90–200 mcg/day MK-7 alongside Vitamin D3'});r.push({n:'Ashwagandha (KSM-66)',p:'consider',tier:'t2',tf:false,e:4,s:3,why:'Cortisol dysregulation peaks in this career and life stage. HPA axis modulation is most clinically relevant from age 30–55.',dose:'300–600 mg/day; cycle 8–12 wks on, 2–4 wks off'});r.push({n:'L-Theanine',p:'consider',tier:'t2',tf:false,e:3,s:5,why:'Supports calm focus and sleep quality without dependency — particularly useful if stress is impacting sleep or daytime performance.',dose:'200–400 mg/day; 30–45 min before bed for sleep support'});if(iF)r.push({n:'Saffron (Crocus sativus)',p:'consider',tier:'t2',tf:false,e:4,s:4,why:'2024 systematic review (46 RCTs): depression ES=−4.26, anxiety ES=−3.75. Particularly relevant for perimenopause mood changes. Non-inferior to conventional drugs.',dose:'28–30 mg/day standardised saffron extract'});}if(midAged){r.push({n:'Omega-3 (EPA/DHA)',p:'essential',tier:'t1',tf:false,e:4,s:4,why:'CVD risk accelerates significantly in this decade. 2025 meta-analysis (42 RCTs, 176K+) and VITAL trial both confirm meaningful CVD mortality reduction.',dose:'2–4 g/day EPA+DHA — higher if cardiovascular risk factors are present'});r.push({n:'Vitamin B12',p:'recommended',tier:'t1',tf:true,e:4,s:5,why:'NIH ODS: B12 absorption requires intrinsic factor that declines with age; PPIs and metformin significantly impair uptake. Deficiency affects ~20% of adults over 50.',dose:'500–1,000 mcg/day oral cyanocobalamin. Test serum B12 and MMA.'});r.push({n:'Creatine monohydrate',p:'recommended',tier:'t1',tf:false,e:5,s:5,why:'Muscle loss accelerates in this decade. Creatine with resistance training is the most evidence-backed strategy for preserving lean mass and cognitive function.',dose:'3–5 g/day continuously'});if(iF)r.push({n:'Vitamin K2 (MK-7)',p:'essential',tier:'t2',tf:false,e:3,s:5,why:'Declining oestrogen during perimenopause sharply accelerates bone loss. MK-7 activates osteocalcin (bone calcium) and matrix Gla protein (arterial protection).',dose:'90–200 mcg/day MK-7 alongside Vitamin D3'});else r.push({n:'Vitamin K2 (MK-7)',p:'recommended',tier:'t2',tf:false,e:3,s:5,why:'Arterial calcification risk rises meaningfully from middle age. Rotterdam Study: 57% reduced cardiac mortality in highest MK intake group.',dose:'90–200 mcg/day MK-7 alongside Vitamin D3'});r.push({n:'Lutein + Zeaxanthin',p:'consider',tier:'t2',tf:false,e:3,s:5,why:'AMD risk begins rising now. AREDS2 trial (NIH-funded): confirmed ~26% AMD progression risk reduction.',dose:'10 mg lutein + 2 mg zeaxanthin/day (AREDS2 formula) with a fatty meal'});r.push({n:'CoQ10 (Ubiquinol)',p:'consider',tier:'t2',tf:false,e:3,s:4,why:'NIH ODS: statins block CoQ10 synthesis; mitochondrial CoQ10 declines with age. 2024 meta-analysis (33 RCTs): reduces all-cause mortality in heart failure.',dose:'100–200 mg/day ubiquinol with a fatty meal'});r.push({n:'Saffron (Crocus sativus)',p:'consider',tier:'t2',tf:false,e:4,s:4,why:'Among the most evidence-backed botanicals for mood. 2024 review (46 RCTs): depression ES=−4.26. Relevant for both stress-related mood changes and sleep quality.',dose:'28–30 mg/day standardised saffron extract'});}if(senior){r.push({n:'Omega-3 (EPA/DHA)',p:'essential',tier:'t1',tf:false,e:4,s:4,why:'CVD is the leading cause of death in this age group. NIH VITAL trial and 2025 meta-analysis confirm significant reductions in CV mortality, MI, and CHD.',dose:'2–4 g/day EPA+DHA. Consider icosapent ethyl if CVD diagnosed.'});r.push({n:'Vitamin B12',p:'essential',tier:'t1',tf:true,e:4,s:5,why:'NIH ODS: deficiency affects ~20% of adults over 60; absorption impaired by gastric acid decline, PPIs, and metformin. Neurological damage is progressive.',dose:'500–1,000 mcg/day oral cyanocobalamin. Discuss IM injections with GP if absorption impaired.'});r.push({n:'Vitamin K2 (MK-7)',p:'essential',tier:'t2',tf:false,e:3,s:5,why:'Bone fracture and arterial calcification risk accelerate sharply after 60. K2 activates proteins that direct calcium into bone and away from arteries.',dose:'90–200 mcg/day MK-7, paired with Vitamin D3'});r.push({n:'Creatine monohydrate',p:'essential',tier:'t1',tf:false,e:5,s:5,why:'Sarcopenia is the primary driver of frailty and falls. NIH ODS: creatine with resistance training is the most evidence-backed intervention for preserving muscle and cognitive function after 60.',dose:'3–5 g/day — no loading needed. Take consistently including rest days.'});r.push({n:'Calcium',p:'essential',tier:'t2',tf:false,e:4,s:4,why:'Bone mineral density declines progressively after 60. NIH ODS: most older adults do not meet the 1,200 mg/day calcium requirement from diet alone. Paired with D3 and K2 for maximum skeletal benefit.',dose:'500 mg elemental calcium × 2 daily with meals; do not take single doses above 500 mg'});r.push({n:'Lutein + Zeaxanthin',p:'recommended',tier:'t2',tf:false,e:3,s:5,why:'AMD is the leading cause of blindness in adults over 60. AREDS2 trial (NIH-funded, 4,203 participants): ~26% AMD progression risk reduction.',dose:'10 mg lutein + 2 mg zeaxanthin/day (AREDS2 formula) with a fatty meal'});r.push({n:'HMB (β-Hydroxy-β-methylbutyrate)',p:'recommended',tier:'t2',tf:false,e:3,s:4,why:'NIH ODS: evidence strongest in older adults. 2025 meta-analysis (21 RCTs, 1,935 adults >50): significant improvements in lean mass.',dose:'3 g/day (1 g × 3 with meals). Allow ≥12 weeks alongside resistance exercise.'});r.push({n:'Whey protein',p:'recommended',tier:'t1',tf:false,e:4,s:5,why:'Appetite decreases with age while protein requirements increase. NIH ODS: adequate dietary protein is essential.',dose:'20–40 g/serving after resistance exercise. Target ≥1.2–1.6 g/kg body weight/day.'});r.push({n:'CoQ10 (Ubiquinol)',p:'recommended',tier:'t2',tf:false,e:3,s:4,why:'NIH ODS: CoQ10 depleted by statins and declines with age. 2024 meta-analysis (33 RCTs): reduces all-cause mortality (RR=0.64) in heart failure.',dose:'200–400 mg/day ubiquinol in 2 doses with fatty meals'});r.push({n:'Acetyl-L-Carnitine (ALCAR)',p:'consider',tier:'t2',tf:false,e:3,s:4,why:'NIH ODS: L-carnitine synthesis declines with age. Multiple meta-analyses confirm significant cognitive improvement in older adults with MCI.',dose:'1,500–2,000 mg/day in 2–3 divided doses (morning and early afternoon; avoid evening)'});r.push({n:'Phosphatidylserine',p:'consider',tier:'t2',tf:false,e:3,s:4,why:'FDA qualified health claim for cognitive decline. Multiple RCTs confirm improvements in memory, recall, and learning in older adults. Supports cortisol regulation and neuronal membrane integrity.',dose:'300–400 mg/day in 2–3 divided doses with meals; allow 4–8 weeks for full benefit'});r.push({n:'Ashwagandha (KSM-66)',p:'consider',tier:'t2',tf:false,e:4,s:3,why:'Supports HPA axis resilience, preserves lean muscle mass, and improves sleep quality — all key concerns in older adults.',dose:'300 mg KSM-66 with dinner; cycle 8 wks on, 2–4 wks off'});r.push({n:'L-Theanine',p:'consider',tier:'t2',tf:false,e:3,s:5,why:'Supports sleep quality and calm focus without drug interactions or dependency — ideal for older adults managing multiple medications.',dose:'200–400 mg/day; 30–45 min before bed for sleep support'});}const seen=new Set();return r.filter(x=>{if(seen.has(x.n))return false;seen.add(x.n);return true;});}
function applyMedExtras(recs,mi){
  mi.extra.forEach(n=>{
    if(!recs.find(r=>r.n===n)){
      const s=_suppByName.get(n);
      // Build the "because of …" attribution from currently selected meds only.
      // Filtering by selectedMeds keeps the attribution honest if the global MEDS
      // table later lists the supplement as an extra of a med the user didn't pick.
      // Defensive lookup: skip selected keys that no longer exist in MEDS (stale URL/localStorage).
      const _selMedLabels=[...selectedMeds].map(k=>MEDS[k]).filter(m=>m&&m.extra&&m.extra.includes(n)).map(m=>m.label);
      const _why=_selMedLabels.length
        ?`Recommended because of your selected medication(s) — ${_selMedLabels.join(', ')}.`
        :`Recommended because of your selected medication(s).`;
      if(s)recs.push({n:s.n,p:'recommended',tier:s.t,tf:false,e:s.e,s:s.s,
        why:_why,
        dose:s.dose,_medExtra:true});
    }
  });
}
function renderMedAlerts(mi){
  const ab=document.getElementById('med-alert-box');
  if(!ab)return;
  if(selectedMeds.size===0||(!mi.avoid.size&&!Object.keys(mi.caution).length&&!mi.notes.length)){ab.innerHTML='';return;}
  let html='<div class="med-alert"><div class="med-alert-hdr">\u26A0 Medication interactions considered</div>';
  if(mi.avoid.size>0)html+=`<div class="med-alert-item"><b>Removed from your list:</b> ${[...mi.avoid].join(', ')}</div>`;
  Object.entries(mi.caution).forEach(([n,meds])=>{html+=`<div class="med-alert-item"><b>${n}</b> — caution with: ${meds.join(', ')}</div>`;});
  mi.notes.forEach(x=>{html+=`<div class="med-alert-item"><b>${x.med}:</b> ${x.note}</div>`;});
  ab.innerHTML=html+'</div>';
}
// Render the "My Profile" supplement-stack interaction alert.
// Input: the recommended/essential/consider rec list. Flags any cross-conflicts across the stack.
function renderSuppStackAlerts(recs){
  // Banner disabled per user request — the in-stack supplement-interaction summary is
  // no longer shown on the My Profile page. The same warnings are still surfaced inline
  // on each supplement card (the "Stack caution" chip and the "INTERACTS WITH OTHER
  // SUPPLEMENTS IN YOUR PLAN" panel inside the card), so the information is still where
  // a user would act on it. To re-enable, restore the previous body from git history.
  const box=document.getElementById('supp-alert-box');
  if(box)box.innerHTML='';
}
/* ──────────────────────────────────────────────────────────────────────────
   Plan B4 — Personalized dose calculators. Each entry maps a supplement
   name (or normalized parent name) to a function that takes profile inputs
   and returns either { dose: 'string', basis: 'why' } or null.
   The function `getPersonalizedDose(r)` is the single entry point.
   Kidney/liver caps are applied AFTER the base calculation so they always win.
   ────────────────────────────────────────────────────────────────────────── */
const DOSE_CALCULATORS = {
  'Creatine monohydrate': (p) => {
    if(!p.wtKg) return null;
    /* Round-4 fix: compute the basis label on the un-clamped weight × 70 mg/kg,
       then label the clamp separately. Previously the basis string did
       `(mg/p.wtKg)` AFTER clamping, which made a 30-kg edge user see
       "100 mg/kg × your weight" because the floor (3 g) reverse-divides into
       100 mg/kg. */
    const rawMg = Math.round(p.wtKg * 70);
    const mg = Math.max(3000, Math.min(5000, rawMg));
    let basis = '70 mg/kg × your weight';
    if (mg !== rawMg) basis += ' (clamped to safety range 3–5 g)';
    return {dose: `${(mg/1000).toFixed(1)} g/day`, basis: basis};
  },
  'Whey protein': (p) => {
    if(!p.wtKg) return null;
    let g = Math.round(p.wtKg * 0.4);
    g = Math.max(20, Math.min(50, g));
    return {dose: `${g} g per serving (1-2× daily)`, basis: '0.4 g/kg per serving × your weight'};
  },
  'Sodium bicarbonate (sports)': (p) => {
    if(!p.wtKg) return null;
    let g = Math.round(p.wtKg * 0.25);
    g = Math.max(15, Math.min(25, g));
    return {dose: `${g} g 60-90 min pre-exercise`, basis: '0.25 g/kg × your weight'};
  },
  'Vitamin D3': () => {
    return {dose: '1,000–2,000 IU/day with a fatty meal is a common adult maintenance range. Discuss the dose with your doctor.', basis: 'general adult range'};
  },
  'Magnesium': (p) => {
    const kidneyNote = (p.kidney === 'severe' || p.kidney === 'moderate')
      ? ' Discuss the dose with your doctor before using magnesium with reduced kidney function.'
      : ' Discuss the dose with your doctor.';
    if(!p.wtKg) return {dose: '200–400 mg elemental/day.' + kidneyNote, basis: 'general adult range'};
    let mg = Math.round(p.wtKg * 4);  // 4 mg/kg/day elemental, kept inside a published range
    mg = Math.max(200, Math.min(600, mg));
    return {dose: `${mg} mg elemental/day.` + kidneyNote, basis: '4 mg/kg × your weight, inside a general range'};
  },
  'Iron': (p) => {
    if(p.pregnant) return {dose: 'Prenatal products often supply about 27 mg/day. Discuss the dose with your doctor.', basis: 'general pregnancy range'};
    if(p.sex === 'f' && p.age >= 18 && p.age <= 50) return {dose: '18 mg/day is the premenopausal RDA, usually from food first. Discuss the dose with your doctor.', basis: 'general adult range'};
    if(p.sex === 'm') return {dose: '8 mg/day is the adult male RDA, usually from food first. Discuss the dose with your doctor.', basis: 'general adult range'};
    return {dose: 'Discuss the dose with your doctor. Iron is not set from a lab value here.', basis: 'general range'};
  },
  'Omega-3 (EPA/DHA)': (p) => {
    let g = 1;
    const reasons = [];
    if(p.conds.has('depression')){ g = 2; reasons.push('depression — EPA-dominant'); }
    if(p.conds.has('rheumatoid_arthritis')){ g = 2.5; reasons.push('RA'); }
    if(p.conds.has('atrial_fibrillation')){ g = Math.min(g, 1); reasons.push('AFib — trials used about 1 g; high doses have an AF signal in REDUCE-IT/STRENGTH'); }
    if(p.kidney === 'severe' || p.kidney === 'moderate' || p.liver === 'cirrhosis' || p.liver === 'impaired'){
      reasons.push('discuss the dose with your doctor — no automatic kidney or liver cap');
    }
    return {dose: `${g} g/day combined EPA + DHA, with a fatty meal. Discuss the dose with your doctor.`, basis: reasons.length ? reasons.join(', ') : 'general adult range'};
  },
  'Choline': (p) => {
    if(p.pregnant) return {dose: 'Pregnancy adequate intake is often listed around 450 mg/day. Discuss the dose with your doctor.', basis: 'general pregnancy range'};
    if(p.sex === 'f') return {dose: '425 mg/day is the female adequate intake. Discuss the dose with your doctor.', basis: 'general adult range'};
    if(p.sex === 'm') return {dose: '550 mg/day is the male adequate intake. Discuss the dose with your doctor.', basis: 'general adult range'};
    return {dose: 'Discuss the dose with your doctor.', basis: 'general range'};
  },
  'Vitamin C (moderate dose)': (p) => {
    let mg = (p.sex === 'f') ? 75 : 90;
    const reasons = [];
    if(p.smoking === 'current'){ mg += 35; reasons.push('smoker (+35 mg)'); }
    if(p.kidney === 'severe' || p.kidney === 'moderate' || p.conds.has('kidney_stones')){
      return {dose: '75–90 mg/day is the adult RDA. Discuss the dose with your doctor before using vitamin C with reduced kidney function or a history of stones.', basis: 'general range; no automatic kidney cap'};
    }
    return {dose: `${mg}–500 mg/day in divided doses with food. Discuss the dose with your doctor.`, basis: reasons.length ? reasons.join(', ') : 'general adult range'};
  },
  'Selenium': () => {
    return {dose: '55–200 mcg/day selenomethionine is a common range. Do not start selenium or iodine from a thyroid lab. Discuss the dose with your doctor.', basis: 'general adult range'};
  },
  'Iodine': () => {
    return {dose: '150 mcg/day is a common adult amount from food and iodised salt. Pregnancy needs are often listed around 220 mcg/day. Discuss the dose with your doctor.', basis: 'general adult range'};
  },
  'Zinc': (p) => {
    let mg = (p.sex === 'f') ? 8 : 11;
    const reasons = [(p.sex === 'f' ? 'female' : 'male') + ' RDA'];
    if(p.pregnant){ mg = 12; reasons[0] = 'pregnancy RDA, as a general range'; }
    if(p.smoking === 'current') reasons.push('smoker');
    return {dose: `${mg}–25 mg/day with food is a common range. Discuss the dose with your doctor.`, basis: reasons.join(', ')};
  },
  'CoQ10 (Ubiquinol)': (p) => {
    let mg = 100;
    const reasons = [];
    if([...p.meds].some(k=>['statin'].includes(k))){ mg = 200; reasons.push('on statin (CoQ10 depletion)'); }
    if(p.conds.has('heart_failure')){ mg = 300; reasons.push('heart failure (Q-SYMBIO trial dose)'); }
    if(p.conds.has('migraine')){ mg = Math.max(mg, 100); reasons.push('migraine prophylaxis'); }
    if(p.age >= 50){ reasons.push('age 50+ — ubiquinol form preferred'); }
    return {dose: `${mg} mg/day ubiquinol with a fatty meal`, basis: reasons.length ? reasons.join(', ') : 'baseline'};
  },
  'NAC (N-Acetyl Cysteine)': (p) => {
    let mg = 600;
    const reasons = ['baseline antioxidant dose'];
    if(p.conds.has('long_covid') || p.conds.has('cfs')){ mg = 1200; reasons[0] = 'long COVID / CFS protocol'; }
    if(p.conds.has('ptsd')){ mg = 1200; reasons[0] = 'PTSD trial dose'; }
    if(p.liver === 'cirrhosis' || p.liver === 'impaired') reasons.push('discuss the dose with your doctor — no automatic liver cap');
    return {dose: `${mg} mg/day in divided doses (BID). Discuss the dose with your doctor.`, basis: reasons.join(', ')};
  },
  'Citrulline (L-citrulline, pure form)': (p) => {
    if(!p.wtKg) return {dose: '6-8 g pre-exercise', basis: 'general performance dose'};
    let g = Math.round(p.wtKg * 0.1 * 10) / 10;  // 0.1 g/kg
    g = Math.max(6, Math.min(10, g));
    return {dose: `${g} g 30-60 min pre-exercise`, basis: '0.1 g/kg × your weight (Pérez-Guisado 2010)'};
  },
  'Beta-Alanine': (p) => {
    if(!p.wtKg) return {dose: '3.2-6.4 g/day in split doses', basis: 'general performance dose'};
    let mg = Math.round(p.wtKg * 65);  // 65 mg/kg
    mg = Math.max(3200, Math.min(6400, mg));
    return {dose: `${(mg/1000).toFixed(1)} g/day in 4 split doses (avoid paresthesia)`, basis: '65 mg/kg/day, split-dosed'};
  },
  'Caffeine (standardised)': (p) => {
    if(!p.wtKg) return {dose: '100-200 mg pre-exercise; cap 400 mg/day total', basis: 'general performance dose'};
    let mgLow = Math.round(p.wtKg * 3);
    let mgHigh = Math.round(p.wtKg * 6);
    mgHigh = Math.min(mgHigh, 400);
    return {dose: `${mgLow}-${mgHigh} mg pre-exercise (cap 400 mg/day)`, basis: '3-6 mg/kg × your weight'};
  },
  'Folate (5-MTHF)': (p) => {
    let mcg = 400;
    const reasons = ['baseline RDA'];
    if(p.pregnant){ mcg = 600; reasons[0] = 'pregnancy RDA, as a general range'; }
    if(p.conds.has('female_fertility') || p.conds.has('male_fertility')){ mcg = Math.max(mcg, 800); reasons.push('preconception (start ≥3 months pre-TTC)'); }
    if([...p.meds].some(k=>['mood_stabilizer','seizure'].includes(k))){ mcg = Math.max(mcg, 800); reasons.push('on anticonvulsant — depletion offset'); }
    return {dose: `${mcg} mcg/day 5-MTHF with food`, basis: reasons.join(', ')};
  },
  'Vitamin B12': (p) => {
    let mcg = 250;
    const reasons = ['baseline'];
    if(p.age >= 50){ mcg = 500; reasons[0] = 'age 50+ (atrophic gastritis)'; }
    if([...p.meds].some(k=>['ppi','h2_blocker','metformin'].includes(k))){ mcg = 1000; reasons.push('on PPI/H2-blocker/metformin (depletion)'); }
    return {dose: `${mcg.toLocaleString()} mcg/day is a common oral range. A lab result does not set the dose. Discuss it with your doctor.`, basis: reasons.join(', ')};
  }
};
function getPersonalizedDose(r){
  const ageVal = parseInt(document.getElementById('asl')?.value) || 0;
  /* Round-11: read body metrics unit-aware (imperial or metric) — single source. */
  const _bm = (typeof _readBodyMetrics === 'function') ? _readBodyMetrics() : {wtKg:0, bmi:0};
  const wtKg = _bm.wtKg;
  const bmi = _bm.bmi;
  const labs = {};
  if(typeof bloodWork !== 'undefined' && bloodWork){
    for(const [k, v] of Object.entries(bloodWork)){ labs[k] = v.value || v; }
  }
  /* Round-4 fix: build a unified meds Set that includes BOTH the legacy
     class chips (selectedMeds) AND classes inferred from typeahead drugs
     (selectedDrugs → DRUG_INTERACTIONS.drugs[k].class). Previously CoQ10/B12/
     Folate dose-modifiers only fired for class-chip users — typeahead-only
     users (who typed "Lipitor" or "metformin" instead of ticking "Statin")
     were silently un-boosted. */
  const medsCombined = new Set(typeof selectedMeds !== 'undefined' ? [...selectedMeds] : []);
  if (typeof selectedDrugs !== 'undefined' && typeof DRUG_INTERACTIONS !== 'undefined' && DRUG_INTERACTIONS.drugs) {
    [...selectedDrugs].forEach(function(drugKey){
      const d = DRUG_INTERACTIONS.drugs[drugKey];
      if (d && d.class) medsCombined.add(d.class);
    });
  }
  const profile = {
    age: ageVal,
    sex: (typeof sex !== 'undefined' && sex === 'fp') ? 'f' : (typeof sex !== 'undefined' ? sex : ''),
    pregnant: typeof profileIsPregnant === 'function' ? profileIsPregnant() : false,
    wtKg, bmi,
    kidney: (document.getElementById('kidney-fn')?.value) || 'normal',
    liver: (document.getElementById('liver-fn')?.value) || 'normal',
    smoking: (document.getElementById('smoking-status')?.value) || 'never',
    conds: typeof selectedConds !== 'undefined' ? selectedConds : new Set(),
    meds: medsCombined,
    labs
  };
  const calc = DOSE_CALCULATORS[r.n] || DOSE_CALCULATORS[r._preferredForm];
  if(!calc) return null;
  try { return calc(profile); }
  catch(e){ console.warn('Dose calc failed for', r.n, e); return null; }
}
// Backward-compatible wrapper — old getWeightDose() returned a string. Keep that
// shape but route through the new system. Card UI renders this in the existing
// "📏 Your dose:" callout.
function getWeightDose(r){
  const result = getPersonalizedDose(r);
  if(!result) return null;
  return result.dose + (result.basis ? ` — ${result.basis}` : '');
}
const _svgIcons={
  morning:'<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#CA8A04" stroke-width="1.5" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg>',
  daytime:'<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#4B7BE5" stroke-width="1.5" stroke-linecap="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M8 2v4M16 2v4"/></svg>',
  night:'<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#534AB7" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>'
};
function getFoodInfo(s){const n=s.n.toLowerCase(),tag=(s.tag||'').toLowerCase();
if(n.includes('ashwagandha'))return{pair:'Take with food or warm milk. No specific pairing needed.',avoid:'Avoid combining with thyroid medications, sedatives, or immunosuppressants.',note:'Food reduces stomach upset. Traditional Ayurvedic use pairs it with warm milk before bed.'};
if(n.includes('vitamin d'))return{pair:'Eggs, avocado, nuts, olive oil, salmon — any meal with healthy fats',avoid:'Do not take on an empty stomach. Avoid excess alcohol which impairs vitamin D metabolism.',note:'Fat-soluble — absorption increases 30–50% when taken with a fat-containing meal.'};
if(n.includes('vitamin k'))return{pair:'Fatty meal: eggs, cheese, avocado, olive oil',avoid:'If on warfarin, keep vitamin K intake consistent day to day — sudden changes alter anticoagulation.',note:'Fat-soluble — requires dietary fat for absorption. Best paired with your vitamin D3 dose.'};
if(n.includes('omega')||n.includes('fish oil')||n.includes('epa')||(n.includes('dha')&&!n.includes('gandha'))||n.includes('krill'))return{pair:'Any meal containing fat — eggs, nuts, avocado, cheese',avoid:'Avoid on an empty stomach (fishy burps, nausea). Store capsules in the fridge.',note:'Absorbs significantly better with dietary fat. Refrigeration reduces oxidation and aftertaste.'};
if(n.includes('coq10')||n.includes('ubiquinol'))return{pair:'Fatty meal: eggs, nuts, avocado, olive oil, salmon',avoid:'Avoid taking in the evening — can be mildly stimulating.',note:'Fat-soluble — absorption is dramatically better with dietary fat. Split high doses across meals.'};
if(n.includes('curcumin')||n.includes('turmeric'))return{pair:'Fatty meal + black pepper (piperine). Pair with olive oil, coconut oil, or eggs.',avoid:'Avoid on an empty stomach (GI upset). Avoid grapefruit juice. Caution with blood thinners.',note:'Piperine increases curcumin absorption by 2,000%. Always choose a bioavailable form or add black pepper.'};
if(n.includes('lutein')||n.includes('zeaxanthin'))return{pair:'Eggs (yolks are rich in lutein), avocado, olive oil',avoid:'Do not take on an empty stomach — these are fat-soluble carotenoids.',note:'Fat-soluble. Absorption is negligible without dietary fat in the same meal.'};
if(n.includes('astaxanthin'))return{pair:'Salmon, eggs, avocado, olive oil — any fat-containing meal',avoid:'Avoid on an empty stomach.',note:'Fat-soluble carotenoid. Always take with dietary fat for meaningful absorption.'};
if(n==='iron'||n.includes('ferrous')||(n.includes('iron')&&!n.includes('lion')))return{pair:'Vitamin C sources: orange juice, bell peppers, strawberries, broccoli',avoid:'Dairy, tea, coffee, calcium, whole grains, and legumes within 2 hours — they block iron absorption by up to 60%.',note:'Vitamin C paired with iron boosts absorption by 2–3×. Take on an empty stomach if tolerated.'};
if(n.includes('zinc'))return{pair:'Take with a light meal. Meat, pumpkin seeds, and eggs enhance zinc absorption.',avoid:'Calcium, iron, coffee, high-phytate foods (whole grains, legumes) within 2 hours — they reduce zinc uptake.',note:'Competes with copper and iron for absorption. If taking >25 mg/day, add 1–2 mg copper.'};
/* Round-4 fix: form-specific timing — oxide and citrate at high dose are
   often used for laxative effect and work better on an empty stomach;
   glycinate / threonate / taurate / malate are best with food. */
if(n.includes('magnesium oxide'))return{pair:'On an empty stomach with water for laxative effect; otherwise with food.',avoid:'Calcium, iron, and zinc in the same meal — they compete for absorption.',note:'Oxide is poorly absorbed; better as a stool softener than for systemic Mg repletion. Glycinate or citrate are usually the better choice for everyday use.'};
if(n.includes('magnesium citrate'))return{pair:'Empty stomach for laxative use; with food otherwise.',avoid:'Calcium, iron, and zinc in the same meal.',note:'Higher absorption than oxide. Doses ≥400 mg can have a laxative effect — useful for occasional constipation.'};
if(n.includes('magnesium'))return{pair:'Take with food to reduce GI upset. Glycinate is gentlest. Space 2 h from iron / calcium / zinc / thyroid medication.',avoid:'Calcium, iron, and zinc in the same meal — they compete for absorption. Avoid excess alcohol.',note:'Glycinate form is gentlest on the stomach. L-threonate is preferred for cognitive endpoints; taurate for cardiac rhythm.'};
if(n.includes('calcium'))return{pair:'Take with meals. Vitamin D3 and K2 enhance calcium absorption and directing to bones.',avoid:'Iron, zinc, magnesium, and thyroid medication within 2 hours. Avoid spinach/oxalates in same meal.',note:'Never exceed 500 mg per dose — absorption drops sharply above this. Split throughout the day.'};
if(n.includes('creatine'))return{pair:'No strict food pairing needed. Some evidence suggests carbs + protein may enhance muscle uptake.',avoid:'No foods to avoid. Stay well hydrated throughout the day.',note:'Absorbs well regardless of meal timing. Consistency matters more than food pairing.'};
if(n.includes('whey')||n.includes('casein'))return{pair:'Mix with water, milk, or blend into a smoothie. Post-workout with carbs for recovery.',avoid:'No foods to avoid. Isolate form if lactose-sensitive.',note:'Complete protein. Ideally taken within 2 hours post-exercise, but total daily protein matters more than timing.'};
if(n.includes('collagen'))return{pair:'Pair with 50 mg vitamin C (citrus, berries) — required for collagen synthesis in the body.',avoid:'No specific foods to avoid. Can be added to hot or cold beverages.',note:'Vitamin C is essential for your body to use the collagen peptides. Without it, supplementation is less effective.'};
if(n.includes('probiotic')||n.includes('lactobacillus')||n.includes('bifidobacterium'))return{pair:'Prebiotic fibre: bananas, garlic, onion, oats — feeds the probiotic bacteria.',avoid:'Hot drinks (kills bacteria). Antibiotics within 2 hours (kills the probiotic).',note:'Some strains survive stomach acid better with food, others without — check product label.'};
if(n.includes('berberine'))return{pair:'Always take with meals — reduces blood sugar crash risk and stomach upset. Add piperine for absorption.',avoid:'Never on an empty stomach. Avoid grapefruit. Space 2+ hours from other medications.',note:'Taking with food slows absorption and prevents sudden blood sugar drops. Medical supervision essential.'};
if(n.includes('rhodiola'))return{pair:'Best on an empty stomach, 30 min before breakfast.',avoid:'Avoid caffeine within 1 hour (both stimulating). Avoid late-day dosing — can disrupt sleep.',note:'Empty stomach maximises absorption. Stimulating nature means morning-only dosing.'};
if(n.includes('b12'))return{pair:'Sublingual: dissolve under tongue (no food needed). Oral: take with breakfast.',avoid:'PPIs, antacids, metformin within 2 hours — they reduce B12 absorption significantly.',note:'Sublingual bypasses the gut and is ideal for those with absorption issues. Morning dosing preferred.'};
if(n.includes('folate')||n.includes('folic'))return{pair:'Take with any meal. No specific pairing needed.',avoid:'No significant food interactions. Alcohol impairs folate metabolism long-term.',note:'5-MTHF form is absorbed regardless of MTHFR genetics. Start before conception.'};
if(n.includes('theanine'))return{pair:'For focus: pair with caffeine (100–200 mg theanine : 50–100 mg caffeine). Green tea is a natural combo.',avoid:'No foods to avoid. No significant interactions.',note:'One of the few supplements that works synergistically with caffeine, reducing jitters while enhancing focus.'};
if(n.includes('melatonin'))return{pair:'Take on an empty or very light stomach for faster onset.',avoid:'Alcohol — disrupts sleep architecture and counteracts melatonin. Heavy meals delay absorption.',note:'Darkness amplifies melatonin\'s effects. Dim lights and avoid screens 30 min before and after taking.'};
if(n.includes('nac')||n.includes('n-acetyl cysteine'))return{pair:'Take with food to reduce stomach upset.',avoid:'Activated charcoal (binds to NAC). Space from chemotherapy drugs unless supervised.',note:'Food reduces the sulfurous taste and GI side effects common with NAC.'};
if(n.includes('elderberry'))return{pair:'Can be taken with or without food. Syrup form mixes into drinks.',avoid:'Only use commercially prepared extracts — raw elderberry contains cyanogenic glycosides.',note:'Best started within 48 hours of first symptoms. No significant food interactions.'};
if(n.includes('boswellia'))return{pair:'Always with a fat-containing meal — fat doubles absorption of boswellic acids.',avoid:'Do not take on an empty stomach.',note:'Fat is critical for boswellia absorption. Without it, most of the active compound passes through unabsorbed.'};
if(n.includes('bacopa'))return{pair:'Always take with food — significantly reduces nausea and cramps.',avoid:'Empty stomach causes GI distress in most people.',note:'Bacosides are fat-soluble. Taking with a meal containing fat improves both absorption and tolerance.'};
if(n.includes('caffeine')||n.includes('green tea extract'))return{pair:'Light food or empty stomach for faster effect.',avoid:'Iron supplements — caffeine reduces iron absorption. Avoid late in the day (sleep disruption).',note:'Half-life is 5–6 hours. Afternoon caffeine significantly impairs sleep quality even if you fall asleep fine.'};
if(n.includes('beta-alanine'))return{pair:'Take with meals to reduce tingling (paresthesia).',avoid:'No specific foods to avoid.',note:'Splitting doses across meals minimises the harmless but uncomfortable tingling sensation.'};
if(n.includes('citrulline'))return{pair:'Take on an empty stomach or light meal 60 min before exercise.',avoid:'No significant food interactions.',note:'Empty stomach allows faster absorption and peak nitric oxide levels before training.'};
if(n.includes('beetroot')||n.includes('nitrate'))return{pair:'Take 2–3 hours before exercise. Can mix juice with other beverages.',avoid:'Antibacterial mouthwash — kills oral bacteria needed to convert nitrate. Avoid brushing teeth right after.',note:'Oral bacteria are essential for nitrate → nitric oxide conversion. Mouthwash eliminates the benefit.'};
if(n.includes('hmb'))return{pair:'Take with meals. Split into 3 doses of 1 g each.',avoid:'No significant food interactions.',note:'Consistent timing with meals helps maintain stable blood levels throughout the day.'};
if(n.includes('saffron'))return{pair:'Take with any meal. No specific pairing needed.',avoid:'No significant food interactions.',note:'Standardised extract (30 mg/day) is well absorbed regardless of food timing.'};
if(n.includes('ginger'))return{pair:'Can be taken with food, tea, or on an empty stomach.',avoid:'Blood thinners at high doses — ginger has mild antiplatelet activity.',note:'For nausea: ginger tea or capsules before meals. Cooking does not destroy active compounds.'};
if(n.includes('saw palmetto'))return{pair:'Take with a fat-containing meal for better absorption.',avoid:'No significant food interactions.',note:'Fat-soluble extract. Absorption improves with dietary fat.'};
if(n.includes('echinacea'))return{pair:'Take with or without food.',avoid:'Avoid if on immunosuppressants.',note:'Short-term use at first sign of cold. Not for daily preventive use.'};
if(n.includes('vitamin a')||n.includes('beta-carotene'))return{pair:'Fatty meal: eggs, avocado, olive oil, butter',avoid:'Avoid excess alcohol. Do not combine with retinoid medications.',note:'Fat-soluble — requires dietary fat for absorption.'};
if(n.includes('vitamin e'))return{pair:'Fatty meal: nuts, seeds, avocado, olive oil',avoid:'Blood thinners at high doses. Do not combine with vitamin K antagonists.',note:'Fat-soluble antioxidant. High-dose supplementation (>400 IU/day) is controversial.'};
if(n.includes('vitamin b6')||n.includes('p5p'))return{pair:'Take with food in the morning.',avoid:'Avoid late-day dosing — may cause vivid dreams. Do not exceed 100 mg/day.',note:'P5P (pyridoxal-5-phosphate) is the active form, preferred over pyridoxine.'};
if(n.includes('vitamin c')||n.includes('ascorbic'))return{pair:'Take with iron to boost iron absorption. Can take with any meal.',avoid:'Mega-doses (>2 g) on an empty stomach may cause GI upset and diarrhea.',note:'Enhances iron and collagen absorption. Excess is excreted in urine.'};
if(n.includes('choline'))return{pair:'Take with meals. Eggs are the richest food source.',avoid:'Excess choline (>3.5 g/day) can cause fishy body odour and GI distress.',note:'Most prenatal vitamins lack adequate choline — supplementation often needed.'};
if(n.includes('iodine'))return{pair:'Take with food. Seaweed and dairy are rich food sources.',avoid:'Excess iodine can worsen thyroid conditions. Do not combine with thyroid medication without supervision.',note:'Requirements increase 50% during pregnancy. Both deficiency and excess harm the thyroid.'};
// Generics based on properties
if(tag.includes('sleep')||tag.includes('relaxation'))return{pair:'Light meal or warm drink before bed.',avoid:'Caffeine, heavy meals, and bright screens within 2 hours of dosing.',note:'Sleep supplements work best as part of a consistent wind-down routine.'};
if(tag.includes('performance')||tag.includes('endurance'))return{pair:'Take 30–60 min before exercise. Light carbs may enhance uptake.',avoid:'No specific foods to avoid.',note:'Timing relative to exercise matters more than food pairing for most performance supplements.'};
const def={pair:'Can generally be taken with food.',avoid:'No significant food interactions established.',note:s.s>=4?'Well-tolerated supplement. Follow product label for specific guidance.':'Follow product label. Take with food if stomach upset occurs.'};
return def;}
function getExcessInfo(s){const n=s.n.toLowerCase(),tag=(s.tag||'').toLowerCase();
if(n.includes('ashwagandha'))return{risk:'Rare but serious liver injury reported. May suppress thyroid function excessively.',threshold:'Do not exceed 600 mg/day. Limit to 8–12 week cycles.',long:'Safety beyond 3 months not well established. Stop immediately if abdominal pain or jaundice occur. NCCIH recommends caution.'};
if(n.includes('vitamin d'))return{risk:'Hypercalcemia: nausea, kidney stones, vascular calcification, and organ damage.',threshold:'Do not exceed 10,000 IU/day without medical supervision. Toxic levels at 25-OH-D >150 ng/mL.',long:'Monitor blood levels every 6–12 months. Reduce dose in summer if sun exposure increases.'};
if(n.includes('vitamin k'))return{risk:'No established toxicity at supplemental doses.',threshold:'If on warfarin: even moderate doses alter anticoagulation dangerously.',long:'Safe for long-term use. Critical to maintain consistent intake if on blood thinners.'};
if(n.includes('omega')||n.includes('fish oil')||n.includes('epa')||(n.includes('dha')&&!n.includes('gandha')))return{risk:'Increased bleeding risk, immune suppression, raised LDL cholesterol.',threshold:'Doses above 5 g/day EPA+DHA increase bleeding risk significantly.',long:'Safe indefinitely at recommended doses. Blood-thinning effect is cumulative.'};
if(n.includes('coq10')||n.includes('ubiquinol'))return{risk:'Mild: GI upset, insomnia at high doses (>300 mg). May reduce warfarin effectiveness.',threshold:'No serious toxicity reported even at 1,200 mg/day in studies.',long:'Safe for long-term daily use. No cycling needed.'};
if(n.includes('curcumin')||n.includes('turmeric'))return{risk:'GI distress, nausea, diarrhea. Mild anticoagulant effect increases bleeding risk.',threshold:'Avoid >2,000 mg/day curcuminoids. Caution with blood thinners and gallbladder disease.',long:'Safe for continuous use at recommended doses. Take breaks if digestive discomfort occurs.'};
if(n.includes('lutein')||n.includes('zeaxanthin'))return{risk:'Very safe. Extremely high doses may cause harmless temporary skin yellowing (carotenodermia).',threshold:'No established toxicity at supplemental doses.',long:'Safe for indefinite daily use. AREDS2 formula studied for 5+ years safely.'};
if(n==='iron'||n.includes('ferrous')||(n.includes('iron')&&!n.includes('lion')))return{risk:'Excess iron is toxic — oxidative damage to liver, heart, and pancreas. Acute overdose is a medical emergency.',threshold:'Do not supplement without testing ferritin first. Upper limit 45 mg/day elemental iron.',long:'Retest ferritin every 8–12 weeks. Stop supplementing once levels normalise. Chronic excess causes hemochromatosis.'};
if(n.includes('zinc'))return{risk:'Copper depletion leading to anemia, weakened immunity, and neurological damage.',threshold:'Do not exceed 40 mg/day long-term. Add 1–2 mg copper if taking >25 mg/day.',long:'Chronic high-dose zinc without copper causes irreversible nerve damage. Always pair with copper.'};
if(n.includes('magnesium'))return{risk:'Diarrhea and GI distress (especially oxide form). In kidney disease: dangerous hypermagnesemia.',threshold:'Supplemental upper limit 350 mg/day (excluding food). Kidney patients require medical supervision.',long:'Safe long-term in healthy individuals — kidneys excrete excess. Dangerous if kidney function is impaired.'};
if(n.includes('calcium'))return{risk:'Kidney stones, hypercalcemia, arterial calcification. May increase cardiovascular risk at high doses.',threshold:'Do not exceed 2,500 mg/day total (food + supplements). Never >500 mg per single dose.',long:'Pair with D3 and K2 to direct calcium to bones. Excess calcium without K2 may calcify arteries.'};
if(n.includes('creatine'))return{risk:'Very safe — no credible evidence of kidney or liver harm in healthy people. Minor: water retention, mild GI discomfort.',threshold:'Even 30 g/day showed no adverse effects in studies. Standard 3–5 g/day is extremely well tolerated.',long:'One of the most studied supplements for long-term safety. Safe indefinitely. Stay hydrated.'};
if(n.includes('whey')||n.includes('casein'))return{risk:'Excessive protein (>3 g/kg/day) may strain kidneys in those with pre-existing kidney disease. Bloating, acne.',threshold:'Safe within 1.6–2.2 g/kg/day total protein from all sources.',long:'Safe for long-term daily use. Adequate hydration important at high intake.'};
if(n.includes('collagen'))return{risk:'Very safe. Minor: bloating or GI discomfort at very high doses (>20 g/day).',threshold:'No established toxicity. Avoid marine collagen if allergic to fish/shellfish.',long:'Safe for indefinite daily use. Effects reverse gradually if stopped.'};
if(n.includes('berberine'))return{risk:'Hypoglycemia (dangerously low blood sugar), especially with diabetes drugs. GI distress. Statin toxicity risk.',threshold:'Do not exceed 1,500 mg/day. Never combine with statins without medical supervision.',long:'Requires ongoing medical supervision. Monitor liver enzymes every 3–6 months.'};
if(n.includes("john's wort")||n.includes('st. john'))return{risk:'Dramatically reduces blood levels of warfarin, contraceptives, HIV meds, chemotherapy. Fatal serotonin syndrome with SSRIs.',threshold:'Do not exceed 900 mg/day. Never self-prescribe — medical supervision essential.',long:'Do not use long-term without regular medication reviews. Dangerous interactions are dose-dependent.'};
if(n.includes('melatonin'))return{risk:'Morning grogginess, worsened depression, suppressed natural melatonin production.',threshold:'Optimal dose is 0.3–1 mg. Most products contain 10–30× more than needed.',long:'Chronic nightly use >1 mg may reduce your body\'s own melatonin production. Use situationally.'};
if(n.includes('b12'))return{risk:'Very safe — excess excreted in urine. Very rare: may aggravate acne in some individuals.',threshold:'No established toxicity even at high doses.',long:'Safe for indefinite daily use. Essential to continue if vegan, elderly, or on PPIs/metformin.'};
if(n.includes('folate')||n.includes('folic'))return{risk:'Doses >1,000 mcg/day may mask B12 deficiency, allowing irreversible nerve damage to progress.',threshold:'Upper limit 1,000 mcg/day for folic acid. 5-MTHF form may be safer at higher doses.',long:'Safe long-term at recommended doses. Always ensure adequate B12 status when supplementing folate.'};
if(n.includes('theanine'))return{risk:'Extremely safe. Mild drowsiness at very high doses (>600 mg).',threshold:'No serious adverse effects reported in studies up to 900 mg/day.',long:'Safe for indefinite daily use. One of the safest supplements known.'};
if(n.includes('rhodiola'))return{risk:'Overstimulation, insomnia, irritability, elevated blood pressure at high doses.',threshold:'Do not exceed 600 mg/day. Avoid afternoon/evening dosing.',long:'Effectiveness may diminish with continuous use. Cycle 6–8 weeks on, 2–4 off.'};
if(n.includes('bacopa'))return{risk:'Significant GI distress: nausea, cramps, diarrhea. May lower heart rate excessively.',threshold:'Do not exceed 450 mg/day. Always take with food.',long:'Long-term safety beyond 6 months not established. Some recommend 12 weeks on, 4 weeks off.'};
if(n.includes('beta-alanine'))return{risk:'Paresthesia (skin tingling) at doses >800 mg at once — harmless but uncomfortable.',threshold:'No serious toxicity known. Upper limit not established.',long:'Safe for long-term daily use. Muscle carnosine benefits require continuous supplementation.'};
if(n.includes('nac')||n.includes('n-acetyl cysteine'))return{risk:'Nausea, vomiting, diarrhea at high doses. Paradoxical pro-oxidant effect possible.',threshold:'Do not exceed 2,400 mg/day without medical supervision. Mild anticoagulant effect.',long:'Safe for continuous use at standard doses. Used clinically for years for OCD and respiratory conditions.'};
if(n.includes('elderberry'))return{risk:'Raw elderberry contains cyanogenic glycosides (toxic). Only use commercial extracts.',threshold:'Follow product dosing. Use for 3–5 days during illness, not indefinitely.',long:'Not recommended as a daily preventive. Prolonged immune stimulation is not advisable.'};
if(n.includes('boswellia'))return{risk:'GI distress, acid reflux, skin rash at high doses.',threshold:'Generally well tolerated. No established toxicity at supplemental doses.',long:'Safe for continuous use based on studies up to 6 months.'};
if(n.includes('citrulline'))return{risk:'Very safe. Minor GI discomfort at very high doses (>15 g).',threshold:'No established toxicity. Well tolerated even at high doses.',long:'Safe for long-term daily use as a pre-workout supplement.'};
if(n.includes('beetroot')||n.includes('nitrate'))return{risk:'Red/pink urine and stool (harmless). Additive hypotension with blood pressure meds.',threshold:'Monitor blood pressure if on antihypertensives. Standard doses well tolerated.',long:'Safe for regular use. No cycling needed.'};
if(n.includes('saffron'))return{risk:'Doses >5 g are toxic (abortifacient). Nausea and vomiting at >200 mg/day.',threshold:'Absolutely do not exceed 30 mg/day of standardised extract. Toxic dose is relatively low.',long:'Safe at 28–30 mg/day for up to 12 weeks in studies.'};
if(n.includes('ginger'))return{risk:'Heartburn, GI upset at high doses. Mild blood-thinning effect.',threshold:'Do not exceed 4 g/day. Caution with blood thinners at high doses.',long:'Safe for continuous use at culinary and standard supplemental doses.'};
if(n.includes('vitamin b6')||n.includes('p5p'))return{risk:'Peripheral neuropathy (nerve damage) from chronic high doses — numbness, tingling in hands and feet.',threshold:'Do not exceed 100 mg/day. Nerve damage reported at 200+ mg/day chronically.',long:'Safe at recommended doses (10–50 mg). Nerve damage from excess is usually reversible if caught early.'};
if(n.includes('vitamin c')||n.includes('ascorbic'))return{risk:'Kidney stones, GI distress, diarrhea at mega-doses.',threshold:'Upper limit 2,000 mg/day. Excess is excreted in urine but still stresses kidneys.',long:'Safe at moderate doses long-term. Mega-dosing (>2 g/day) not recommended.'};
if(n.includes('vitamin a'))return{risk:'Liver toxicity, birth defects (teratogenic), increased intracranial pressure.',threshold:'Do not exceed 10,000 IU/day preformed retinol. Beta-carotene form is much safer.',long:'Chronic excess causes liver damage. Pregnant women must not exceed 3,000 IU/day retinol.'};
if(n.includes('choline'))return{risk:'Fishy body odour, GI distress, excessive sweating.',threshold:'Upper limit 3,500 mg/day. Most experience side effects above 1,000 mg.',long:'Safe at recommended doses (450–550 mg/day) long-term.'};
if(n.includes('iodine'))return{risk:'Both excess and deficiency harm the thyroid. Can trigger hyper- or hypothyroidism.',threshold:'Upper limit 1,100 mcg/day. Excess especially dangerous with pre-existing thyroid conditions.',long:'Safe at recommended doses. Monitor thyroid function if supplementing long-term.'};
if(n.includes("lion's mane"))return{risk:'Mild GI upset. One case report of respiratory distress. Avoid if mushroom allergy.',threshold:'No established toxicity. Long-term data is limited.',long:'Benefits reverse within 4 weeks of stopping. Safety beyond a few months not well characterised.'};
if(n.includes('saw palmetto'))return{risk:'GI upset, headache. Rare: liver injury.',threshold:'Standard 320 mg/day well tolerated. Do not exceed without supervision.',long:'Studies up to 2 years show good tolerance.'};
if(n.includes('hmb'))return{risk:'Very safe. No significant adverse effects reported.',threshold:'Standard 3 g/day well tolerated in studies.',long:'Safe for long-term daily use alongside resistance training.'};
if(n.includes('probiotics')||n.includes('probiotic'))return{risk:'Generally safe. Rare: infections in severely immunocompromised. Temporary bloating when starting.',threshold:'No upper limit established for healthy individuals.',long:'Safe for indefinite daily use. Benefits depend on consistent supplementation.'};
// Generic fallback
if(s.s>=4)return{risk:'Generally well tolerated. Minor GI discomfort possible at high doses.',threshold:'Follow product label. Do not exceed recommended dose without medical advice.',long:'Safe for long-term use at recommended doses based on current evidence.'};
if(s.s===3)return{risk:'Moderate safety profile — side effects more likely at higher doses.',threshold:'Do not exceed recommended dose. Medical supervision advised for prolonged use.',long:'Consider periodic breaks. Long-term data may be limited.'};
return{risk:'Limited safety data. Side effects possible even at standard doses.',threshold:'Do not exceed recommended dose. Consult a healthcare provider before use.',long:'Use the shortest effective duration. Medical supervision recommended.'};}
const _nightSupps=new Set(['Magnesium','L-Theanine','Ashwagandha (KSM-66)','Glycine','Melatonin','Tart cherry (Montmorency)','Magnesium L-threonate','Magnolia bark (honokiol + magnolol)','Valerian root','Apigenin','Saffron (Crocus sativus)','Lemon balm (Melissa officinalis)','Passionflower (Passiflora incarnata)','California poppy (Eschscholzia californica)','Jujube (Ziziphus jujuba)','Chamomile extract (Matricaria chamomilla)','5-HTP','Tryptophan (L-tryptophan)','Lavender oil oral (Silexan)','Phosphatidylserine']);
const _morningSupps=new Set(['Vitamin D3','Iron','Vitamin B12','Folate (5-MTHF)','Vitamin B6 (P5P)','S-Adenosylmethionine (SAMe)','Rhodiola rosea','Tyrosine (L-tyrosine)','Acetyl-L-Carnitine (ALCAR)','Vitamin D3 liquid drops','Omega-3 (EPA/DHA)','CoQ10 (Ubiquinol)','Choline','Zinc','Iodine','Vitamin K2 (MK-7)','Ferrous bisglycinate (gentle iron)','Vitamin C (moderate dose)']);
function getTimingLabel(r){
  if(_nightSupps.has(r.n))return{time:'Night',icon:_svgIcons.night,cat:'night'};
  if(_morningSupps.has(r.n))return{time:'Morning',icon:_svgIcons.morning,cat:'morning'};
  const s=_suppByName.get(r.n);
  if(!s||!s.tips)return{time:'Daytime',icon:_svgIcons.daytime,cat:'daytime'};
  const t=s.tips.toLowerCase();
  if(t.includes('before bed')||t.includes('evening')||t.includes('before sleep')||t.includes('at night'))return{time:'Night',icon:_svgIcons.night,cat:'night'};
  if(t.includes('morning')||t.includes('empty stomach'))return{time:'Morning',icon:_svgIcons.morning,cat:'morning'};
  return{time:'Daytime',icon:_svgIcons.daytime,cat:'daytime'};
}
function renderRecCard(r,mi){
  const cList=mi.caution[r.n]||[];
  const hasWarn=cList.length>0;
  const warnHtml=hasWarn?`<div class="rc-warn">\u26A1 Caution with: ${cList.join(', ')} — monitor closely and consult your prescriber.</div>`:'';
  const medExtraNote=r._medExtra?'<span class="warn-badge">+ from your meds</span>':'';
  const goalExtraNote=r._goalExtra?'<span class="warn-badge" style="background:var(--t2bg);color:var(--t2tx)">+ from your goals</span>':'';
  const condExtraNote=r._condExtra?'<span class="warn-badge" style="background:var(--t1bg);color:var(--t1tx)">+ from your conditions</span>':'';
  // Plan B6 — Confidence label (A/B/C) — surfaces evidence quality + profile match strength
  const conf=r._confidence||'';
  const confColors={A:['#DCFCE7','#15803D'],B:['#DBEAFE','#1D4ED8'],C:['#FEF3C7','#A16207']};
  const confTitle={A:'Strong, profile-matched (multiple RCTs/meta + your inputs reinforce)',B:'Solid evidence; less personalised',C:'Preliminary or extrapolated; talk to a clinician'};
  const confBadge=conf?`<span class="warn-badge" title="${confTitle[conf]||''}" style="background:${(confColors[conf]||['','#666'])[0]};color:${(confColors[conf]||['','#666'])[1]};font-weight:700">${conf}</span>`:'';
  // Plan B2 — Caution chip when condition or drug-pair caution applies
  const condCautionBadge=r._condCautions?`<span class="warn-badge" title="Caution from: ${r._condCautions.map(c=>c.cond).join(', ')}" style="background:#FEF3C7;color:#92400E">⚠ condition caution</span>`:'';
  const drugCautionBadge=r._drugPairCautions?`<span class="warn-badge" title="Drug-pair caution: ${r._drugPairCautions.map(c=>c.mechanism).join('; ')}" style="background:#FEE2E2;color:#991B1B">⚠ drug pair</span>`:'';
  // Plan B2 — Dose-modifier callout (e.g., "Vitamin C: cap 250 mg in CKD stage 3")
  const doseModNote=r._doseModifiers?`<div style="font-size:11px;color:#92400E;background:#FEF3C7;padding:8px 8px;border-radius:6px;margin-top:4px;border:0.5px solid #FCD34D">⚠ <b>Dose adjusted for:</b> ${r._doseModifiers.map(m=>`${m.cond} — ${m.modifier}`).join('; ')}</div>`:'';
  // Plan B3 — Preferred form callout (only shown when the form differs from the rec name)
  const formNote=(r._preferredForm && r._preferredForm !== r.n)?`<div style="font-size:11px;color:var(--t1tx);background:var(--t1bg);padding:8px 8px;border-radius:6px;margin-top:4px;border:0.5px solid rgba(13,148,136,.3)">💡 <b>Best form for you:</b> ${r._preferredForm} <span style="opacity:.85;font-style:italic">— ${r._formReason}</span></div>`:'';
  // Score
  const sup=_suppByName.get(r.n);
  const sc=sup?calcScore(sup):0;
  const scCls=sc>=72?'score-high':sc>=60?'score-mid':sc>=40?'score-low':'score-bad';
  // Weight-based / personalized dose (Plan B4)
  const personalDose=getPersonalizedDose(r);
  const wDose=personalDose?personalDose.dose:null;
  const wDoseBasis=personalDose?personalDose.basis:null;
  // Timing
  const timing=getTimingLabel(r);
  // Tips
  const tips=sup?.tips||'';
  return`<div class="rc${hasWarn?' has-warn':''}" style="display:flex;gap:0;overflow:hidden;padding:0"><div style="width:52px;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:8px;flex-shrink:0;background:${scCls==='score-high'?'linear-gradient(180deg,var(--t1c),#0F766E)':scCls==='score-mid'?'linear-gradient(180deg,var(--t2c),#3B5FC0)':scCls==='score-low'?'linear-gradient(180deg,var(--t3c),#A16207)':'linear-gradient(180deg,var(--t4c),#991B1B)'};border-radius:10px 0 0 10px"><span style="font-size:18px;font-weight:700;color:#fff;line-height:1">${sc}</span><span style="font-size:7px;color:rgba(255,255,255,.7);text-transform:uppercase;margin-top:2px">Score</span></div><div style="flex:1;padding:.75rem .9rem"><div class="rc-top"><span class="rc-name">${r.n}</span>${r.tf?'<span class="tfirst">test first</span>':''}${confBadge}${medExtraNote}${goalExtraNote}${condExtraNote}${condCautionBadge}${drugCautionBadge}</div><div class="rc-why">${r.why}</div>${warnHtml}${timing?`<div style="display:flex;align-items:center;gap:8px;margin-bottom:8px;font-size:11px;color:var(--color-text-secondary);background:var(--color-background-secondary);padding:8px 8px;border-radius:6px;border:0.5px solid var(--color-border-tertiary)">${timing.icon}<b>${timing.time}</b></div>`:''}<div class="rc-dose"><b>Dose:</b> ${r.dose}</div>${formNote}${doseModNote}${wDose?`<div style="font-size:11px;color:var(--t1tx);background:var(--t1bg);padding:8px 8px;border-radius:6px;margin-top:4px;border:0.5px solid rgba(13,148,136,.25)">📏 <b>Your dose:</b> ${wDose}${wDoseBasis?`<div style="font-size:10px;color:var(--t1tx);opacity:.85;font-style:italic;margin-top:2px">Why: ${wDoseBasis}</div>`:''}</div>`:''} ${tips?`<div style="font-size:10px;color:var(--color-text-tertiary);margin-top:8px;font-style:italic">${tips}</div>`:''}</div></div>`;
}
function renderPriSection(prefix,items,mkC){
  const el=document.getElementById(prefix+'-cards');
  const cnt=document.getElementById(prefix+'-cnt');
  const sec=document.getElementById(prefix+'-sec');
  cnt.textContent=`${items.length} supplement${items.length!==1?'s':''}`;
  el.innerHTML=items.length?items.map(mkC).join(''):'<div class="empty">None identified for this profile.</div>';
  sec.style.display=items.length?'block':'none';
}
/* ── Blood work ── */
let bloodWork={};

const BW_ICONS={
  sun:'<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2"/></svg>',
  pulse:'<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2"><path d="M22 12h-4l-3 9L9 3l-3 9H2"/></svg>',
  clock:'<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></svg>',
  moon:'<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2"><path d="M21 12.79A9 9 0 1111.21 3 7 7 0 0021 12.79z"/></svg>',
  leaf:'<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2"><path d="M12 22c-4-3.5-8-7-8-12a8 8 0 1116 0c0 5-4 8.5-8 12z"/></svg>',
  thyroid:'<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M12 8v4l2 2"/></svg>',
  bolt:'<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2"><path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z"/></svg>',
  globe:'<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M2 12h20"/><path d="M12 2a15.3 15.3 0 014 10 15.3 15.3 0 01-4 10 15.3 15.3 0 01-4-10 15.3 15.3 0 014-10z"/></svg>',
  shield:'<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>',
  droplet:'<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2"><path d="M12 2.69l5.66 5.66a8 8 0 11-11.31 0z"/></svg>',
  heart:'<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2"><path d="M20.84 4.61a5.5 5.5 0 00-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 00-7.78 7.78L12 21.23l8.84-8.84a5.5 5.5 0 000-7.78z"/></svg>',
  heartPlus:'<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2"><path d="M20.84 4.61a5.5 5.5 0 00-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 00-7.78 7.78L12 21.23l8.84-8.84a5.5 5.5 0 000-7.78z"/><path d="M12 11v4M10 13h4"/></svg>'
};

function renderBwGrid(){
  const grid=document.getElementById('bw-grid');
  if(!grid)return;
  grid.innerHTML=Object.entries(BIOMARKERS).map(([key,bio])=>{
    const rangeText=bio.highOnly?'Optimal: <'+bio.optHigh+' '+bio.unit:'Optimal: '+bio.optLow+'-'+bio.optHigh+' '+bio.unit;
    return`<div class="bw-row" id="bw-row-${key}"><div class="bw-row-icon" style="background:linear-gradient(135deg,${bio.gradient[0]},${bio.gradient[1]})">${BW_ICONS[bio.icon]||''}</div><div class="bw-row-info"><div class="bw-list-name">${bio.name}</div><div class="bw-row-range">${rangeText}</div></div><input type="text" id="bw-${key}" placeholder="\u2014" oninput="updateBwRow('${key}',this.value)"><div class="bw-list-unit">${bio.unit}</div><div class="bw-list-dot"></div></div>`;
  }).join('');
}

function updateBwRow(key,val){
  const num=parseFloat(val);
  const row=document.getElementById('bw-row-'+key);
  const input=document.getElementById('bw-'+key);
  const dot=row?.querySelector('.bw-row-dot');
  if(!row||!input)return;
  const isEmpty=val==null||(typeof val==='string'&&val.trim()==='');
  if(isNaN(num)||isEmpty){
    delete bloodWork[key];
    row.classList.remove('has-val');
    input.style.borderColor='';input.style.color='';input.style.fontWeight='';
    if(dot)dot.style.background='';
  }else{
    bloodWork[key]=num;
    row.classList.add('has-val');
    const bio=BIOMARKERS[key];
    let color;
    if(bio.highOnly){
      color=num<=bio.optHigh?'var(--t1c)':num<=bio.high?'var(--t3c)':'var(--t4c)';
    }else if(bio.higherBetter){
      if(num<bio.low)color='var(--t4c)';
      else if(num<bio.optLow)color='var(--t3c)';
      else if(num<=bio.high)color='var(--t1c)';
      else color='var(--t2c)';
    }else{
      if(num<bio.low)color='var(--t4c)';
      else if(num<bio.optLow)color='var(--t3c)';
      else if(num<=bio.optHigh)color='var(--t1c)';
      else if(num<=bio.high)color='var(--t2c)';
      else color='var(--t4c)';
    }
    input.style.borderColor=color;input.style.color=color;input.style.fontWeight='700';
    if(dot)dot.style.background=color;
  }
  updateBwCount();
  if(typeof updatePfCounts==='function')updatePfCounts();
}

function updateBwCount(){
  const ct=document.getElementById('bw-count');
  if(!ct)return;
  const total=Object.keys(BIOMARKERS).length;
  const filled=Object.keys(bloodWork).length;
  if(!filled){ct.textContent='';return;}
  let critical=0,low=0,elevated=0;
  for(const[k,v]of Object.entries(bloodWork)){
    const b=BIOMARKERS[k];if(!b)continue;
    if(b.highOnly){
      if(v>b.high)critical++;
      else if(v>b.optHigh)elevated++;
    }else if(b.higherBetter){
      if(v<b.low)critical++;
      else if(v<b.optLow)low++;
      else if(v>b.high)elevated++;
    }else{
      if(v<b.low||v>b.high)critical++;
      else if(v<b.optLow)low++;
      else if(v>b.optHigh)elevated++;
    }
  }
  let txt=`<b>${filled}</b> of ${total} entered`;
  if(critical)txt+=` \u00B7 <span style="color:var(--t4c);font-weight:600">${critical} critical</span>`;
  if(low)txt+=` \u00B7 <span style="color:var(--t3c);font-weight:600">${low} below optimal</span>`;
  if(elevated)txt+=` \u00B7 <span style="color:var(--t2c);font-weight:600">${elevated} elevated</span>`;
  ct.innerHTML=txt;
}

function toggleBwManual(){
  const m=document.getElementById('bw-manual');
  const btn=document.getElementById('bw-manual-toggle');
  if(!m)return;
  // Use computed style in case display isn't set inline yet.
  const computed=m.style.display||getComputedStyle(m).display;
  const open=computed==='none';
  m.style.display=open?'block':'none';
  if(btn)btn.innerHTML=open?'Hide manual entry &#9652;':'Enter values manually &#9662;';
}

// Each biomarker: name patterns to find on a line, and a unit-conversion map
// (source unit string -> multiplier that converts the raw value into the canonical
// unit used by BIOMARKERS). "exclude" patterns disqualify a line for this biomarker
// (used so that e.g. "HDL CHOLESTEROL" doesn't get claimed as total cholesterol).
const BW_ALIASES={
  hdl:{names:[/\bhdl[\s\-]*(?:cholesterol|chol|c|ceolester[oa]l|cho?les?ter[oa]l)?\b/i,/high[\s\-]*density\s*lipo/i],
    exclude:[/non[\s\-]*hdl/i,/non[\s\-]*hd1/i,/\bratio\b/i,/tc\s*\/[\s\-]*hdl/i,/hdl[\s\-]*\/[\s\-]*ldl/i],
    units:{'mg/dl':1,'mg/dL':1,'mmol/l':38.67,'mmol/L':38.67}},
  ldl:{names:[/\bldl[\s\-]*(?:cholesterol|chol|c|ceolester[oa]l|cho?les?ter[oa]l)?(?:[\s\-]*calc\.?)?\b/i,/low[\s\-]*density\s*lipo/i],
    exclude:[/\bratio\b/i,/hdl[\s\-]*\/[\s\-]*ldl/i,/ldl[\s\-]*\/[\s\-]*hdl/i],
    units:{'mg/dl':1,'mg/dL':1,'mmol/l':38.67,'mmol/L':38.67}},
  triglycerides:{names:[/triglycerides?/i,/\btrig\b/i,/\btg\b/i],
    units:{'mg/dl':1,'mg/dL':1,'mmol/l':88.57,'mmol/L':88.57}},
  totalChol:{names:[/total\s*cholesterol/i,/cholesterol[\s,]*total/i,/^\s*cholesterol\b/i,/\bcholesterol\b/i,
    // OCR-resilient variants — tesseract.js commonly mangles CHOLESTEROL → CEOLESTEROL
    // (H↔E confusion at index 1) and a few other letter-substitutions seen in the wild.
    /total\s*ce?olester[oa]l/i,/\bce?olester[oa]l\b/i,/\bcholestrol\b/i,/\bcholestoral\b/i,
    /\bcho?les?ter[oa]l\b/i],
    exclude:[/\bhdl\b/i,/\bldl\b/i,/non[\s\-]*hdl/i,/non[\s\-]*hd1/i,/vldl/i,/tc\s*\//i,/ratio/i],
    units:{'mg/dl':1,'mg/dL':1,'mmol/l':38.67,'mmol/L':38.67}},
  vitD:{names:[/25[\s\-]*hydroxy\s*vitamin\s*d\b/i,/vitamin\s*d[,.\s]*25[\s\-]*(?:oh|hydroxy)/i,/25[\s\-]*\(?\s*oh\s*\)?[\s\-]*d\b/i,/25[\s\-]*(?:oh|hydroxy)/i,/\bvit(?:amin)?\s*d[23]?\b/i],
    units:{'ng/ml':1,'ng/mL':1,'nmol/l':0.4,'nmol/L':0.4}},
  b12:{names:[/\bvitamin\s*b[\s\-]*12\b/i,/\bb[\s\-]*12\b/i,/\bcobalamin\b/i,/methylcobalamin/i,/cyanocobalamin/i,
    // OCR variants — B↔8 confusion ("VITAMIN 812", "8-12")
    /\bvitamin\s*8[\s\-]*?12\b/i,/\b8[\s\-]*?12\s*(?:vitamin|level)?\b/i],
    units:{'pg/ml':1,'pg/mL':1,'pmol/l':1.355,'pmol/L':1.355}},
  folateRbc:{names:[/folate[\s,]*rbc/i,/rbc\s*folate/i,/red\s*(?:blood\s*)?cell\s*folate/i,/erythrocyte\s*folate/i],
    units:{'ng/ml':1,'ng/mL':1,'nmol/l':0.441,'nmol/L':0.441}},
  folate:{names:[/\bfolate\b/i,/\bfolic\s*acid\b/i,/5[\s\-]*mthf\b/i],
    exclude:[/\brbc\b/i,/erythrocyte/i,/red\s*(?:blood\s*)?cell/i],
    units:{'ng/ml':1,'ng/mL':1,'nmol/l':0.441,'nmol/L':0.441}},
  ferritin:{names:[/\bferritin\b/i],
    units:{'ng/ml':1,'ng/mL':1,'ug/l':1,'µg/l':1,'mcg/l':1}},
  magRbc:{names:[/magnesium[\s,]*(?:rbc|red\s*blood|erythrocyte)/i,/(?:rbc|erythrocyte)[\s,]*mag/i,/mag[\s,]*rbc/i],
    units:{'mg/dl':1,'mg/dL':1,'mmol/l':2.43,'mmol/L':2.43,'mEq/L':1.216,'meq/l':1.216}},
  tsh:{names:[/\btsh\b/i,/thyroid\s*stim/i,/thyrotropin/i],
    units:{'miu/l':1,'mIU/L':1,'uiu/ml':1,'µIU/mL':1,'mu/l':1}},
  crp:{names:[/(?:hs[\s\-]?)?c[\s\-]?reactive\s*protein/i,/\bhs[\s\-]?crp\b/i,/\bcrp\b/i,/high[\s\-]*sensitivity\s*crp/i],
    units:{'mg/l':1,'mg/L':1,'nmol/l':0.105,'mg/dl':10,'mg/dL':10}},
  omega3:{names:[/omega[\s\-]*3\s*index/i,/epa[\s\+]*dha\s*index/i,/omega[\s\-]*3/i],
    units:{'%':1}},
  zinc:{names:[/\bzinc\b/i,/\bzn\b/i],
    exclude:[/\bzinc\s*(?:hair|urine)\b/i],
    units:{'mcg/dl':1,'ug/dl':1,'µg/dl':1,'umol/l':6.538,'µmol/l':6.538}},
  hba1c:{names:[/\bhba1c\b/i,/\bhgba1c\b/i,/\ba1c\b/i,/hemoglobin\s*a1c/i,/glyc(?:ated|osylated)\s*(?:hemo|haemo)/i],
    units:{'%':1}},
  testosterone:{names:[/\btestosterone[\s,]*total\b/i,/total[\s,]*testosterone/i,/\btestosterone\b/i],
    exclude:[/\bfree\b/i,/\bbio(?:available)?\b/i,/shbg/i],
    units:{'ng/dl':1,'ng/dL':1,'nmol/l':28.85,'nmol/L':28.85,'ng/ml':100,'ng/mL':100}},
  freeTesto:{names:[/free\s*testosterone/i,/testosterone[\s,]*free/i],
    units:{'pg/ml':1,'pg/mL':1,'pmol/l':0.288,'pmol/L':0.288,'ng/dl':10,'ng/dL':10}},
  fastingGlucose:{names:[/fasting\s*glucose/i,/glucose[\s,]*fasting/i,/\bglucose\b/i],
    exclude:[/urine/i,/tolerance/i,/2[\s\-]*h(?:our|r)/i,/post[\s\-]*prandial/i],
    units:{'mg/dl':1,'mg/dL':1,'mmol/l':18.02,'mmol/L':18.02}},
  // ── Cardiometabolic ────────────────────────────────────────────────────
  apoB:{names:[/apolipo[\s\-]*protein\s*b(?:[\s\-]*100)?/i,/\bapo[\s\-]*b(?:100)?\b/i],
    units:{'mg/dl':1,'mg/dL':1,'g/l':100,'g/L':100}},
  lpA:{names:[/lipoprotein[\s\-]*\(?\s*a\s*\)?/i,/\blp\s*\(?\s*a\s*\)?\b/i],
    units:{'nmol/l':1,'nmol/L':1,'mg/dl':2.5,'mg/dL':2.5}},
  fastingInsulin:{names:[/fasting\s*insulin/i,/insulin[\s,]*fasting/i,/\binsulin\b/i],
    exclude:[/urine/i,/c[\s\-]*peptide/i,/glucose/i,/igf/i,/like\s*growth/i],
    units:{'uiu/ml':1,'µiu/ml':1,'miu/l':1,'mU/L':1,'pmol/l':0.144,'pmol/L':0.144}},
  homaIR:{names:[/\bhoma[\s\-]*ir\b/i,/homeostatic\s*model.*?insulin/i,/insulin\s*resistance\s*index/i],
    units:{'':1,'index':1}},
  // ── Liver enzymes ──────────────────────────────────────────────────────
  alt:{names:[/\balt\b/i,/alanine\s*amino[\s\-]*transferase/i,/\bsgpt\b/i,/serum\s*glutamic[\s\-]*pyruvic/i],
    exclude:[/\bsalt\b/i,/altitude/i,/\balternati/i],
    units:{'u/l':1,'U/L':1,'iu/l':1,'IU/L':1,'units/l':1}},
  ast:{names:[/\bast\b/i,/aspartate\s*amino[\s\-]*transferase/i,/\bsgot\b/i,/serum\s*glutamic[\s\-]*oxaloacetic/i],
    exclude:[/\bfast\b/i,/asthma/i,/\bastra/i,/\bpast\b/i],
    units:{'u/l':1,'U/L':1,'iu/l':1,'IU/L':1,'units/l':1}},
  ggt:{names:[/\bggt\b/i,/gamma[\s\-]*glutamyl[\s\-]*transferase/i,/gamma[\s\-]*gt/i,/\bggtp\b/i],
    units:{'u/l':1,'U/L':1,'iu/l':1,'IU/L':1,'units/l':1}},
  // ── Kidney ─────────────────────────────────────────────────────────────
  eGFR:{names:[/\begfr\b/i,/estimated\s*gfr/i,/glomerular\s*filtration/i,/e[\s\-]*gfr/i],
    units:{'ml/min/1.73m2':1,'mL/min/1.73m²':1,'ml/min':1,'mL/min':1}},
  // ── Thyroid panel (beyond TSH) ─────────────────────────────────────────
  freeT3:{names:[/free\s*t[\s\-]*3/i,/\bft3\b/i,/triiodothyronine[\s,]*free/i,/free[\s,]*triiodothyronine/i],
    exclude:[/total/i,/reverse/i,/\brt3\b/i],
    units:{'pg/ml':1,'pg/mL':1,'pmol/l':0.651,'pmol/L':0.651}},
  freeT4:{names:[/free\s*t[\s\-]*4/i,/\bft4\b/i,/thyroxine[\s,]*free/i,/free[\s,]*thyroxine/i],
    exclude:[/total/i],
    units:{'ng/dl':1,'ng/dL':1,'pmol/l':0.0777,'pmol/L':0.0777}},
  // ── Hormonal ───────────────────────────────────────────────────────────
  dheaS:{names:[/\bdhea[\s\-]*s\b/i,/dhea[\s\-]*sulfate/i,/dehydroepiandrosterone[\s\-]*sulfate/i,/dehydroepiandrosterone\s*s/i],
    units:{'ug/dl':1,'mcg/dl':1,'µg/dl':1,'umol/l':36.84,'µmol/l':36.84}},
  shbg:{names:[/\bshbg\b/i,/sex[\s\-]*hormone[\s\-]*binding\s*globulin/i],
    units:{'nmol/l':1,'nmol/L':1}},
  // ── Methylation / Cardio risk ──────────────────────────────────────────
  homocysteine:{names:[/homocyste(?:ine)?/i,/\bhcy\b/i],
    units:{'umol/l':1,'µmol/l':1,'mg/l':7.397,'mg/L':7.397}},
  // ── Other ──────────────────────────────────────────────────────────────
  uricAcid:{names:[/uric\s*acid/i,/\burate\b/i],
    units:{'mg/dl':1,'mg/dL':1,'umol/l':0.0168,'µmol/l':0.0168}},
  selenium:{names:[/\bselenium\b/i,/\bse\s*serum\b/i],
    exclude:[/\bsemen\b/i,/\bsensitiv/i],
    units:{'ug/l':1,'µg/l':1,'mcg/l':1,'umol/l':78.96,'µmol/l':78.96,'ng/ml':1,'ng/mL':1}},
  nonHdl:{names:[/non[\s\-]*hdl[\s\-]*(?:cholesterol|chol|c|ceolester[oa]l|cho?les?ter[oa]l)?/i,/non[\s\-]*hd1[\s\-]*(?:cholesterol|chol|c)?/i],
    units:{'mg/dl':1,'mg/dL':1,'mmol/l':38.67,'mmol/L':38.67}},
  vitA:{names:[/vitamin\s*a\b/i,/\bretinol\b/i],
    exclude:[/vitamin\s*a\s*(?:and|&|\+)/i,/vitamin\s*a[a-z]/i],
    units:{'umol/l':1,'µmol/l':1,'ug/dl':0.0349,'mcg/dl':0.0349,'µg/dl':0.0349,'iu/dl':0.00105,'iu/l':0.0000105}}
};

// Order matters: specific patterns first so "HDL CHOLESTEROL" doesn't get
// claimed by totalChol. Total cholesterol is deliberately placed after lipids.
const BW_PARSE_ORDER=['apoB','lpA','homaIR','homocysteine','dheaS','shbg','freeT3','freeT4','eGFR','nonHdl','hdl','ldl','triglycerides','freeTesto','testosterone','folateRbc','folate','magRbc','totalChol','vitD','vitA','b12','ferritin','tsh','crp','omega3','selenium','zinc','hba1c','fastingInsulin','fastingGlucose','alt','ast','ggt','uricAcid'];

// Update the upload zone's text to show progress. msg=null resets to default.
function setBwUploadStatus(msg){
  const up=document.getElementById('bw-upload');
  if(!up)return;
  const primary=up.querySelector('[data-bw-primary]');
  const secondary=up.querySelector('[data-bw-secondary]');
  if(msg){
    up.style.pointerEvents='none';up.style.opacity='0.75';
    if(primary)primary.textContent='Reading your lab report...';
    if(secondary)secondary.textContent=msg;
  }else{
    up.style.pointerEvents='';up.style.opacity='';
    if(primary)primary.textContent='Drop lab report PDF here';
    if(secondary)secondary.textContent='or click to choose file';
  }
}

/* Lazy-load pdf.js (CDN ~320KB) only when a lab PDF is uploaded.
   Homepage visitors who never use blood-work upload skip the download. */
let _pdfJsLoadPromise=null;
function loadPdfJs(){
  if(typeof pdfjsLib!=='undefined')return Promise.resolve();
  if(_pdfJsLoadPromise)return _pdfJsLoadPromise;
  _pdfJsLoadPromise=new Promise((resolve,reject)=>{
    const s=document.createElement('script');
    s.src='https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
    s.onload=()=>typeof pdfjsLib!=='undefined'?resolve():reject(new Error('pdf.js load failed'));
    s.onerror=()=>reject(new Error('Could not load PDF.js'));
    document.head.appendChild(s);
  });
  return _pdfJsLoadPromise;
}

// Pull text from a text-layer PDF via pdf.js. Groups items by y-coordinate so
// same-row items stay on the same logical line (preserves the results column
// vs. reference-range column ordering).
async function extractPdfTextLayer(file){
  if(typeof pdfjsLib==='undefined')throw new Error('pdf.js not loaded');
  pdfjsLib.GlobalWorkerOptions.workerSrc='https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
  const buf=await file.arrayBuffer();
  const pdf=await pdfjsLib.getDocument({data:buf}).promise;
  const lines=[];
  for(let i=1;i<=pdf.numPages;i++){
    const page=await pdf.getPage(i);
    const tc=await page.getTextContent();
    const byY=new Map();
    for(const it of tc.items){
      if(!it.transform)continue;
      const y=Math.round(it.transform[5]);
      if(!byY.has(y))byY.set(y,[]);
      byY.get(y).push(it);
    }
    const ys=[...byY.keys()].sort((a,b)=>b-a); // pdf.js y-origin is bottom-left, so top first
    for(const y of ys){
      const items=byY.get(y).sort((a,b)=>a.transform[4]-b.transform[4]);
      lines.push(items.map(it=>it.str).join(' '));
    }
  }
  return lines.join('\n');
}

// Lazy-load Tesseract.js from CDN on first use so users who only type values
// manually don't pay the ~200KB library + 13MB traineddata download cost.
let _tesseractLoadPromise=null;
function loadTesseract(){
  if(window.Tesseract)return Promise.resolve(window.Tesseract);
  if(_tesseractLoadPromise)return _tesseractLoadPromise;
  _tesseractLoadPromise=new Promise((resolve,reject)=>{
    const s=document.createElement('script');
    s.src='https://cdn.jsdelivr.net/npm/tesseract.js@5.0.4/dist/tesseract.min.js';
    s.onload=()=>window.Tesseract?resolve(window.Tesseract):reject(new Error('Tesseract load failed'));
    s.onerror=()=>reject(new Error('Could not load OCR library'));
    document.head.appendChild(s);
  });
  return _tesseractLoadPromise;
}

// OCR fallback: render each PDF page to canvas via pdf.js, run Tesseract, concatenate.
async function extractPdfViaOcr(file,onProgress){
  if(typeof pdfjsLib==='undefined')throw new Error('pdf.js not loaded');
  pdfjsLib.GlobalWorkerOptions.workerSrc='https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
  onProgress&&onProgress('Loading OCR engine (first run only)...');
  const T=await loadTesseract();
  const buf=await file.arrayBuffer();
  const pdf=await pdfjsLib.getDocument({data:buf}).promise;
  const worker=await T.createWorker('eng');
  const parts=[];
  try{
    for(let i=1;i<=pdf.numPages;i++){
      onProgress&&onProgress('Scanning page '+i+' of '+pdf.numPages+'...');
      const page=await pdf.getPage(i);
      const viewport=page.getViewport({scale:2.0});
      const canvas=document.createElement('canvas');
      canvas.width=viewport.width;canvas.height=viewport.height;
      const ctx=canvas.getContext('2d');
      await page.render({canvasContext:ctx,viewport}).promise;
      const r=await worker.recognize(canvas);
      parts.push((r&&r.data&&r.data.text)||'');
    }
  }finally{
    try{await worker.terminate();}catch(_){}
  }
  return parts.join('\n');
}

// Count alphanumeric chars to decide if the text layer has real content.
function _alphaNumCount(s){let n=0;for(let i=0;i<s.length;i++){const c=s.charCodeAt(i);if((c>=48&&c<=57)||(c>=65&&c<=90)||(c>=97&&c<=122))n++;}return n;}

// Find the first plausible numeric value after the biomarker-name match position.
// Returns {value, endIdx} or null. Skips numbers glued to letters (e.g. the "25"
// in "25-HYDROXY"), date fragments like "12/18", and year-like integers.
function _firstNumberAfter(line,afterIdx){
  const rx=/-?\d+(?:[.,]\d+)?/g;
  rx.lastIndex=afterIdx;
  let m;
  while((m=rx.exec(line))){
    const raw=m[0].replace(',','.');
    const v=parseFloat(raw);
    if(!isFinite(v))continue;
    const endIdx=m.index+m[0].length;
    const before=line[m.index-1]||'';
    const after=line[endIdx]||'';
    // Skip date fragments (d/d or d-d where both sides are digits)
    if(before==='/'||(before==='-'&&/\d/.test(line[m.index-2]||'')))continue;
    if(after==='/'||(after==='-'&&/\d/.test(line[endIdx+1]||'')))continue;
    // Skip numbers stuck to letters (part of a compound name like "25-HYDROXY" or "B12")
    if(/[A-Za-z]/.test(before))continue;
    if(/[A-Za-z]/.test(after))continue;
    if(before==='-'&&/[A-Za-z]/.test(line[m.index-2]||''))continue;
    if(after==='-'&&/[A-Za-z]/.test(line[endIdx+1]||''))continue;
    // Skip year-like integers (1900-2100)
    if(Number.isInteger(v)&&v>=1900&&v<=2100)continue;
    return {value:v,endIdx:endIdx};
  }
  return null;
}

// Find the unit on the line that is closest to the value's position.
// After-value positions beat before-value, and closer beats farther. This
// handles dual-unit lines like "48 ng/mL (120 nmol/L)" where we want ng/mL.
function _detectUnitFactor(line,unitsMap,valuePos){
  const norm=line.replace(/[µμ]/g,'u');
  const keys=Object.keys(unitsMap).sort((a,b)=>b.length-a.length);
  let bestFactor=null,bestScore=Infinity;
  for(const k of keys){
    const pat=k.replace(/[/.+*?^$()[\]{}|\\]/g,'\\$&');
    const m=norm.match(new RegExp('(?:^|[\\s(=,:])'+pat+'(?:$|[\\s).,;])','i'));
    if(!m)continue;
    const unitPos=m.index+(m[0].length-k.length);
    // after-value positions preferred; penalize before-value positions heavily
    const score=unitPos>=valuePos?unitPos-valuePos:(valuePos-unitPos)+10000;
    if(score<bestScore){bestScore=score;bestFactor=unitsMap[k];}
  }
  return bestFactor;
}

// Per-biomarker line parser. Returns {extracted, found, sources} where sources[key]
// records the original line, matched name span, raw value, and canonical value — used
// by the review modal so the user can verify each extraction against the source PDF text.
function parseBiomarkers(text){
  const lines=text.split(/\r?\n/).map(l=>l.replace(/\s+/g,' ').trim()).filter(Boolean);
  const claimed=new Set();
  const extracted={};
  const sources={};
  for(const key of BW_PARSE_ORDER){
    const def=BW_ALIASES[key];
    const bio=BIOMARKERS[key];
    if(!def||!bio)continue;
    for(let li=0;li<lines.length;li++){
      if(claimed.has(li))continue;
      const line=lines[li];
      if(def.exclude&&def.exclude.some(rx=>rx.test(line)))continue;
      let bestStart=-1,bestEnd=-1;
      for(const rx of def.names){
        const m=line.match(rx);
        if(!m)continue;
        const s=m.index,e=m.index+m[0].length;
        if(bestStart===-1||s<bestStart||(s===bestStart&&e>bestEnd)){bestStart=s;bestEnd=e;}
      }
      if(bestStart===-1)continue;
      const num=_firstNumberAfter(line,bestEnd);
      if(num==null)continue;
      const factor=_detectUnitFactor(line,def.units,num.endIdx);
      const canonical=factor!=null?num.value*factor:num.value;
      const ceiling=bio.high*5;
      if(!isFinite(canonical)||canonical<0||canonical>ceiling)continue;
      const rounded=Math.round(canonical*100)/100;
      extracted[key]=rounded;
      sources[key]={
        line:line,
        matchStart:bestStart,
        matchEnd:bestEnd,
        rawValue:num.value,
        rawValueEnd:num.endIdx,
        unitFactor:factor,
        canonical:rounded,
        lineIndex:li
      };
      claimed.add(li);
      break;
    }
  }
  return {extracted,found:Object.keys(extracted).length,sources};
}

// Review modal between PDF parse and bloodWork[] commit. Shows each extracted value
// with the original line of text it came from (matched name span highlighted), an
// editable numeric input, and an accept/skip checkbox. "Confirm" commits accepted
// values; "Cancel" discards everything; "Skip review" commits all original values.
function _showBwReviewModal(opts){
  const {extracted,sources,fileName,onCommit,onCancel}=opts;
  const keys=Object.keys(extracted);
  // Build modal scaffold
  const overlay=document.createElement('div');
  overlay.className='bw-review-overlay';
  overlay.setAttribute('role','dialog');
  overlay.setAttribute('aria-modal','true');
  overlay.setAttribute('aria-label','Review extracted biomarker values');
  const modal=document.createElement('div');
  modal.className='bw-review-modal';
  // Header
  const fileHtml=fileName?`<div class="bw-review-file" title="${escAttr(fileName)}">${escHtml(fileName)}</div>`:'';
  modal.innerHTML=`<div class="bw-review-hdr">
    <div>
      <div class="bw-review-title">Review extracted values</div>
      <div class="bw-review-sub">Confirm or correct each value before it commits to your profile.</div>
      ${fileHtml}
    </div>
    <button type="button" class="bw-review-x" aria-label="Close review">\u00D7</button>
  </div>
  <div class="bw-review-body" id="bw-review-body"></div>
  <div class="bw-review-foot">
    <button type="button" class="bw-review-skip" id="bw-review-skip">Skip review &middot; commit all</button>
    <div style="flex:1"></div>
    <button type="button" class="bw-review-cancel" id="bw-review-cancel">Cancel</button>
    <button type="button" class="bw-review-confirm" id="bw-review-confirm">Confirm</button>
  </div>`;
  overlay.appendChild(modal);
  document.body.appendChild(overlay);
  document.body.style.overflow='hidden';
  // Build one row per extracted value
  const body=modal.querySelector('#bw-review-body');
  body.innerHTML=keys.map(k=>{
    const bio=BIOMARKERS[k];const src=sources[k];
    if(!bio||!src)return '';
    // Highlight the matched substring in the source line
    const before=escHtml(src.line.substring(0,src.matchStart));
    const match=escHtml(src.line.substring(src.matchStart,src.matchEnd));
    const after=escHtml(src.line.substring(src.matchEnd));
    const lineHtml=`${before}<mark>${match}</mark>${after}`;
    return `<div class="bw-review-row" data-key="${escAttr(k)}">
      <label class="bw-review-check">
        <input type="checkbox" class="bw-review-accept" data-key="${escAttr(k)}" checked>
        <span></span>
      </label>
      <div class="bw-review-info">
        <div class="bw-review-name">${escHtml(bio.name)}</div>
        <div class="bw-review-source">From PDF: <span class="bw-review-line">${lineHtml}</span></div>
      </div>
      <div class="bw-review-val">
        <input type="number" step="0.01" inputmode="decimal" class="bw-review-input" data-key="${escAttr(k)}" value="${src.canonical}">
        <span class="bw-review-unit">${escHtml(bio.unit||'')}</span>
      </div>
    </div>`;
  }).join('');
  // Wire interactions — toggling the accept checkbox dims/restores the row
  body.querySelectorAll('.bw-review-accept').forEach(chk=>{
    chk.addEventListener('change',()=>{
      const row=chk.closest('.bw-review-row');
      if(row)row.classList.toggle('bw-review-row-skipped',!chk.checked);
    });
  });
  // Close handlers
  const _close=()=>{
    document.body.style.overflow='';
    if(overlay.parentNode)overlay.parentNode.removeChild(overlay);
  };
  modal.querySelector('.bw-review-x').addEventListener('click',()=>{_close();onCancel&&onCancel();});
  modal.querySelector('#bw-review-cancel').addEventListener('click',()=>{_close();onCancel&&onCancel();});
  modal.querySelector('#bw-review-skip').addEventListener('click',()=>{
    _close();
    onCommit&&onCommit(Object.assign({},extracted));
  });
  modal.querySelector('#bw-review-confirm').addEventListener('click',()=>{
    const accepted={};
    body.querySelectorAll('.bw-review-row').forEach(row=>{
      const key=row.getAttribute('data-key');
      const chk=row.querySelector('.bw-review-accept');
      if(!chk||!chk.checked)return;
      const inp=row.querySelector('.bw-review-input');
      const val=parseFloat(inp&&inp.value);
      if(isFinite(val))accepted[key]=val;
    });
    _close();
    onCommit&&onCommit(accepted);
  });
  // Escape closes (treats as cancel)
  const _esc=e=>{if(e.key==='Escape'){document.removeEventListener('keydown',_esc);_close();onCancel&&onCancel();}};
  document.addEventListener('keydown',_esc);
}

/* Round-4 fix: validate the file is a PDF before pdfjs ingestion. The HTML
   accept=".pdf" attribute does not bind on drag-drop, so a user can drop a
   .docx or .jpg and crash pdfjs (or worse, fall through to OCR which hangs
   on non-image data). Two checks: extension hint + magic-bytes verification
   ("%PDF-" at byte 0). */
async function _isLikelyPdf(file){
  if(!file)return false;
  const name = (file.name || '').toLowerCase();
  if(name.endsWith('.pdf')){
    /* Extension says yes, double-check the magic bytes. */
  } else if(file.type && !/pdf/i.test(file.type)){
    return false;
  }
  try{
    const head = await file.slice(0, 5).arrayBuffer();
    const sig = new Uint8Array(head);
    return sig[0]===0x25 && sig[1]===0x50 && sig[2]===0x44 && sig[3]===0x46 && sig[4]===0x2D;
  }catch(e){ return false; }
}
async function handleBwUpload(file){
  if(!file)return;
  const uploadEl=document.getElementById('bw-upload');
  const uploadedEl=document.getElementById('bw-uploaded');
  if(!uploadEl||!uploadedEl)return;
  /* Round-4 fix: validate file is actually a PDF before invoking pdfjs/OCR. */
  const _isPdf = await _isLikelyPdf(file);
  if(!_isPdf){
    setBwUploadStatus(null);
    alert('That file does not look like a PDF. Please upload a lab report PDF, or enter values manually below.');
    return;
  }
  try{
    try{
      setBwUploadStatus('Loading PDF reader...');
      await loadPdfJs();
    }catch(loadErr){
      console.warn('pdf.js load failed',loadErr);
      setBwUploadStatus(null);
      alert('Could not load the PDF reader. Please enter values manually, or check your connection and try again.');
      return;
    }
    setBwUploadStatus('Reading PDF text...');
    let text='';
    try{text=await extractPdfTextLayer(file);}catch(e){console.warn('text-layer extract failed',e);}
    // If the text layer is empty/sparse (scanned/faxed PDF), fall back to OCR.
    if(_alphaNumCount(text)<80){
      setBwUploadStatus('No text layer found. Preparing OCR...');
      try{
        text=await extractPdfViaOcr(file,setBwUploadStatus);
      }catch(e){
        console.warn('OCR failed',e);
        setBwUploadStatus(null);
        alert('Could not read this PDF (OCR failed to load). Please enter values manually.');
        return;
      }
    }
    const {extracted,found,sources}=parseBiomarkers(text);
    setBwUploadStatus(null);
    if(!found){
      // Nothing recognized — let the user fall back to manual entry without a modal.
      uploadEl.style.display='none';
      uploadedEl.style.display='flex';
      const _fn=document.getElementById('bw-file-name');if(_fn)_fn.textContent=file.name;
      const _ec=document.getElementById('bw-extracted-count');if(_ec)_ec.textContent='0 biomarkers extracted';
      const _bm=document.getElementById('bw-manual');if(_bm)_bm.style.display='block';
      const _bmt=document.getElementById('bw-manual-toggle');if(_bmt)_bmt.innerHTML='Hide manual entry &#9652;';
      setTimeout(()=>{alert('We could not identify any recognized biomarkers in this report. Please enter values manually below.');},50);
      return;
    }
    // Show the review modal — the user can accept, edit, or skip each extracted value
    // before anything is committed to bloodWork[]. Prevents OCR blips from silently
    // driving recommendations.
    _showBwReviewModal({extracted,sources,fileName:file.name,
      onCommit:(accepted)=>{
        const acceptedCount=Object.keys(accepted).length;
        for(const[k,v]of Object.entries(accepted)){
          bloodWork[k]=v;
          const input=document.getElementById('bw-'+k);
          if(input){input.value=v;updateBwRow(k,String(v));}
        }
        uploadEl.style.display='none';
        uploadedEl.style.display='flex';
        const _fn=document.getElementById('bw-file-name');if(_fn)_fn.textContent=file.name;
        const _ec=document.getElementById('bw-extracted-count');if(_ec)_ec.textContent=acceptedCount+' biomarker'+(acceptedCount!==1?'s':'')+' extracted';
        const _bm=document.getElementById('bw-manual');if(_bm)_bm.style.display='block';
        const _bmt=document.getElementById('bw-manual-toggle');if(_bmt)_bmt.innerHTML='Hide manual entry &#9652;';
        updateBwCount();
        if(typeof updatePfCounts==='function')updatePfCounts();
      },
      onCancel:()=>{
        // User backed out — leave upload zone untouched and the manual grid empty.
      }
    });
  }catch(e){
    console.warn('PDF parse error:',e);
    setBwUploadStatus(null);
    alert('Could not parse this PDF. Please enter values manually.');
  }
}

function clearBwUpload(){
  const up=document.getElementById('bw-upload');if(up)up.style.display='flex';
  const ud=document.getElementById('bw-uploaded');if(ud)ud.style.display='none';
  const fi=document.getElementById('bw-file');if(fi)fi.value='';
  // Clear extracted values so re-uploading starts fresh
  bloodWork={};
  for(const key of Object.keys(BIOMARKERS)){
    const input=document.getElementById('bw-'+key);
    if(input){input.value='';updateBwRow(key,'');}
  }
  updateBwCount();
  if(typeof updatePfCounts==='function')updatePfCounts();
}

function analyzeBloodWork(){
  const results=[];
  for(const[key,val]of Object.entries(bloodWork)){
    const bio=BIOMARKERS[key];
    if(!bio)continue;
    let status,statusLabel,color;
    if(bio.highOnly){
      if(val<=bio.optHigh){status='optimal';statusLabel='Optimal';color='t1';}
      else if(val<=bio.high){status='high';statusLabel='Elevated';color='t3';}
      else{status='critical';statusLabel='High';color='t4';}
    }else if(bio.higherBetter){
      if(val<bio.low){status='critical';statusLabel='Low';color='t4';}
      else if(val<bio.optLow){status='low';statusLabel='Below optimal';color='t3';}
      else if(val<=bio.high){status='optimal';statusLabel='Optimal';color='t1';}
      else{status='high';statusLabel='Very high';color='t2';}
    }else{
      if(val<bio.low){status='critical';statusLabel='Deficient';color='t4';}
      else if(val<bio.optLow){status='low';statusLabel='Below optimal';color='t3';}
      else if(val<=bio.optHigh){status='optimal';statusLabel='Optimal';color='t1';}
      else if(val<=bio.high){status='high';statusLabel='Elevated';color='t2';}
      else{status='critical';statusLabel='High';color='t4';}
    }
    results.push({key,val,bio,status,statusLabel,color,needsAction:status!=='optimal'});
  }
  const order={critical:0,low:1,high:2,optimal:3};
  results.sort((a,b)=>order[a.status]-order[b.status]);
  return results;
}

function renderBwResults(results){
  const hdr=document.getElementById('bw-results-header');
  const strip=document.getElementById('bw-summary-strip');
  const cards=document.getElementById('bw-deficiency-cards');
  if(!hdr||!strip||!cards)return;

  const needsAtt=results.filter(r=>r.needsAction).length;
  const total=results.length;

  hdr.innerHTML=`<div class="bw-score-badge"><div style="font-size:18px;font-weight:700;color:#fff;line-height:1">${needsAtt}</div><div style="font-size:7px;color:rgba(255,255,255,.7);text-transform:uppercase;letter-spacing:.05em;margin-top:2px">of ${total}</div></div><div style="flex:1"><div style="font-size:14px;font-weight:700">Blood Work Analysis</div><div style="font-size:11px;color:var(--color-text-secondary);margin-top:2px">${needsAtt?needsAtt+' biomarker'+(needsAtt!==1?'s':'')+' need attention':'All biomarkers in optimal range'}</div></div>`;

  const counts={critical:0,low:0,optimal:0,high:0};
  results.forEach(r=>counts[r.status]=(counts[r.status]||0)+1);

  strip.innerHTML=[
    {n:counts.critical,l:'Critical',c:'var(--t4c)'},
    {n:counts.low,l:'Below optimal',c:'var(--t3c)'},
    {n:counts.optimal,l:'Optimal',c:'var(--t1c)'},
    {n:counts.high,l:'Elevated',c:'var(--t2c)'}
  ].map(s=>`<div class="bw-summary-item"><div style="font-size:18px;font-weight:700;color:${s.c};line-height:1">${s.n}</div><div style="font-size:8px;color:var(--color-text-tertiary);margin-top:3px;text-transform:uppercase;letter-spacing:.04em">${s.l}</div></div>`).join('');

  const colorMap={t1:'var(--t1c)',t2:'var(--t2c)',t3:'var(--t3c)',t4:'var(--t4c)'};
  const bgMap={t1:'var(--t1bg)',t2:'var(--t2bg)',t3:'var(--t3bg)',t4:'var(--t4bg)'};
  const txMap={t1:'var(--t1tx)',t2:'var(--t2tx)',t3:'var(--t3tx)',t4:'var(--t4tx)'};
  const statusClass={critical:'bw-critical',low:'bw-low',optimal:'bw-optimal',high:'bw-high'};

  // Mockup-1 compact list — one row per biomarker, click to expand for description + supps.
  // Optimal markers collapse into a single summary row at the bottom (kept tappable so
  // they can still be expanded into a small list).
  const _scGrad=(sc)=>sc>=72?'linear-gradient(180deg,var(--t1c),#0F766E)':sc>=60?'linear-gradient(180deg,var(--t2c),#3B5FC0)':sc>=40?'linear-gradient(180deg,var(--t3c),#A16207)':'linear-gradient(180deg,var(--t4c),#991B1B)';
  const _markPct=(r)=>{
    if(r.bio.highOnly)return Math.max(2,Math.min(98,(r.val/r.bio.high)*100));
    const range=r.bio.high-(r.bio.low||0);
    const base=r.bio.low||0;
    return Math.max(2,Math.min(98,((r.val-base)/range)*100));
  };
  const _statusClass=(s)=>s==='critical'?'bw-list-crit':s==='high'?'bw-list-elev':s==='low'?'bw-list-low':'bw-list-opt';
  const _rangeBar=(r)=>{
    const pct=_markPct(r);
    const fillClass=r.bio.highOnly?'bw-list-fill bw-list-fill-highonly':'bw-list-fill';
    const labels=r.bio.highOnly
      ?`<span>0</span><span>Optimal &lt; ${r.bio.optHigh}</span><span>${r.bio.high}</span>`
      :`<span>${r.bio.low||0}</span><span>${r.bio.optLow}-${r.bio.optHigh} Optimal</span><span>${r.bio.high}</span>`;
    return `<div class="bw-list-bar"><div class="${fillClass}"></div><div class="bw-list-mark" style="left:${pct}%;background:${colorMap[r.color]}"></div></div><div class="bw-list-labels">${labels}</div>`;
  };
  const _suppChips=(r)=>{
    if(!r.needsAction||!r.bio.supps||!r.bio.supps.length)return '';
    let chips='';
    r.bio.supps.forEach(sr=>{
      const sup=_suppByName.get(sr.name);
      const sc=sup?calcScore(sup):0;
      chips+=`<div class="bw-supp-rec"><div class="bw-supp-rec-sc" style="background:${_scGrad(sc)}">${sc}</div><div class="bw-supp-rec-body"><div class="bw-supp-rec-name">${escHtml(sr.name)} \u2014 ${escHtml(sr.dose)}</div><div class="bw-supp-rec-note">${escHtml(sr.note||'')}</div></div></div>`;
    });
    return chips;
  };

  // Split into attention-needing + optimal
  const attention=results.filter(r=>r.needsAction);
  const optimal=results.filter(r=>!r.needsAction);

  let html='';
  attention.forEach((r,i)=>{
    const id=`bw-row-${escAttr(r.key)}-${i}`;
    const miniPct=_markPct(r);
    html+=`<div class="bw-list-row ${_statusClass(r.status)}" data-bw-row="${id}" onclick="_toggleBwRow(this)">
      <span class="bw-list-dot"></span>
      <div class="bw-list-name">${escHtml(r.bio.name)} <span class="bw-list-pill" style="background:${bgMap[r.color]};color:${txMap[r.color]}">${escHtml(r.statusLabel)}</span></div>
      <div class="bw-list-mini"><div class="bw-list-mini-fill"></div><div class="bw-list-mini-mark" style="left:${miniPct}%;background:${colorMap[r.color]}"></div></div>
      <div class="bw-list-val" style="color:${colorMap[r.color]}">${r.val}<span class="bw-list-unit">${escHtml(r.bio.unit||'')}</span></div>
    </div>
    <div class="bw-list-detail" data-bw-detail="${id}">
      <div class="bw-list-desc">${escHtml(r.bio.desc||'')}</div>
      ${_rangeBar(r)}
      ${_suppChips(r)?'<div class="bw-list-supps">'+_suppChips(r)+'</div>':''}
    </div>`;
  });
  if(optimal.length){
    const id='bw-row-optimal-summary';
    const names=optimal.map(o=>escHtml(o.bio.name)).join(' · ');
    html+=`<div class="bw-list-row bw-list-opt bw-list-summary" data-bw-row="${id}" onclick="_toggleBwRow(this)">
      <span class="bw-list-dot"></span>
      <div class="bw-list-name" style="font-weight:500;color:var(--color-text-secondary)">${escHtml(optimal.length+' optimal')} <span class="bw-list-pill bw-list-pill-opt">In range</span></div>
      <div class="bw-list-mini"><div class="bw-list-mini-fill"></div><div class="bw-list-mini-mark" style="left:50%;background:var(--t1c)"></div></div>
      <div class="bw-list-val" style="color:var(--t1c);font-size:11px">${optimal.length} markers</div>
    </div>
    <div class="bw-list-detail" data-bw-detail="${id}">
      <div class="bw-list-optimal-list">`+
        optimal.map(o=>`<div class="bw-list-optimal-item"><span>${escHtml(o.bio.name)}</span><span class="bw-list-optimal-val">${o.val} <span class="bw-list-optimal-unit">${escHtml(o.bio.unit||'')}</span></span></div>`).join('')
      +`</div>
    </div>`;
  }

  cards.innerHTML=html;
}

// Toggle the inline detail beneath a clicked biomarker row.
function _toggleBwRow(rowEl){
  if(!rowEl)return;
  const id=rowEl.getAttribute('data-bw-row');
  if(!id)return;
  const detail=document.querySelector('[data-bw-detail="'+id+'"]');
  if(!detail)return;
  const expanded=rowEl.classList.toggle('bw-list-open');
  detail.classList.toggle('bw-list-detail-open',expanded);
}

/* Round-4 update: loader text matches the actual decision pipeline so the wait
   feels deliberate rather than padded. */
const LOAD_STEPS=[
  {at:0, text:'Filtering 734 supplements…', sub:'Matching to your age, sex, and goals'},
  {at:20,text:'Noting medications you listed…', sub:'A partial list of known conflicts, not a complete screen'},
  {at:45,text:'Reading the labs you entered…', sub:'Flagging results outside a typical range. Doses stay general.'},
  {at:70,text:'Ranking by personal fit…', sub:'Evidence × your profile'},
  {at:90,text:'Finalising recommendations…', sub:'Almost ready'}
];
let _genRecsRaf=null;
function genRecs(){
  if(!sex){
    // Navigate to step 3 where sex selection lives so the user sees the error
    wizStep=3;if(typeof _wizShowStep==='function')_wizShowStep(3);
    const serr=document.getElementById('serr');if(serr)serr.style.display='block';
    return;
  }
  // Show loading
  // Round-4 fix: scope to the wizard's Next button by id, not the first .go-btn on the page
  // (which on initial render is the gate-form button, not the wizard Next).
  const btn=document.getElementById('wiz-next-btn')||document.querySelector('#p1 .go-btn');
  if(btn)btn.disabled=true;
  const vin=document.getElementById('v-input');if(vin)vin.style.display='none';
  const lo=document.getElementById('v-loading');if(lo)lo.classList.add('vis');
  const bar=document.getElementById('load-bar');
  const lt=document.getElementById('load-text'),ls=document.getElementById('load-sub');
  if(bar)bar.style.width='0%';
  const total=2500;
  const start=performance.now();
  // Cancel any in-flight loader before starting a new one
  if(_genRecsRaf){cancelAnimationFrame(_genRecsRaf);_genRecsRaf=null;}
  function step(now){
    // Bail if the loader UI was torn down (modal closed / view swapped)
    if(!bar||!lo||!lo.classList.contains('vis')){_genRecsRaf=null;return;}
    const elapsed=now-start;
    const pct=Math.min((elapsed/total)*100,100);
    bar.style.width=pct+'%';
    for(let i=LOAD_STEPS.length-1;i>=0;i--){if(pct>=LOAD_STEPS[i].at){if(lt)lt.textContent=LOAD_STEPS[i].text;if(ls)ls.textContent=LOAD_STEPS[i].sub;break;}}
    if(elapsed>=total){_genRecsRaf=null;lo.classList.remove('vis');if(btn)btn.disabled=false;_showRecs();applyWizPlanStyleLimit();return;}
    _genRecsRaf=requestAnimationFrame(step);
  }
  _genRecsRaf=requestAnimationFrame(step);
}
function _showRecs(){
  const age=parseInt(document.getElementById('asl').value);
  const mi=getMedInteractions();
  let recs=getRecs(age,sex).filter(r=>!mi.avoid.has(r.n)&&!hiddenSupps.has(r.n));
  applyMedExtras(recs,mi);
  // Add condition-based and goal-based supplements
  const condSupps=getCondSupps();
  const goalSupps=getGoalSupps();
  goalSupps.forEach(n=>{if(!mi.avoid.has(n)&&!hiddenSupps.has(n)&&!recs.find(r=>r.n===n)){const s=_suppByName.get(n);if(s){const matchedGoals=[...selectedGoals].filter(k=>GOALS[k]&&GOALS[k].supps.includes(n)).map(k=>GOALS[k].label);const goalStr=matchedGoals.length?matchedGoals.join(' & '):'your selected goals';recs.push({n:s.n,p:'consider',tier:s.t,tf:false,e:s.e,s:s.s,why:`Matches your "${goalStr}" goal.`,dose:s.dose,_goalExtra:true});}}});
  condSupps.forEach(n=>{if(!mi.avoid.has(n)&&!hiddenSupps.has(n)&&!recs.find(r=>r.n===n)){const s=_suppByName.get(n);if(s){const matchedConds=[...selectedConds].filter(k=>CONDITIONS[k]&&CONDITIONS[k].supps.includes(n)).map(k=>CONDITIONS[k].label);const condStr=matchedConds.length?matchedConds.join(' & '):'your selected conditions';recs.push({n:s.n,p:'consider',tier:s.t,tf:false,e:s.e,s:s.s,why:`Recommended for ${condStr}.`,dose:s.dose,_condExtra:true});}}});

  // Plan B2/B5/B6 — apply condition-aware caution/avoid, drug-pair severity,
  // and confidence labeling. Mutates recs[] in place; returns blocked items.
  const _profileBlocked = profileAugmentationPass(recs);
  if(typeof window !== 'undefined') window._profileBlocked = _profileBlocked;

  // Blood work integration — boost supplements matching deficiencies, and credit each
  // recommendation back to the specific biomarker(s) that triggered it.
  // Direction-aware: each biomarker's supps move the marker in one direction (raise or
  // lower). We only push raisers when the value is BELOW optimal, and lowerers when the
  // value is ABOVE optimal — so an elevated B12 doesn't pull in more methylcobalamin and
  // a high-normal testosterone doesn't pull in more D3/Zinc/Ashwagandha.
  const bwResults=Object.keys(bloodWork).length>0?analyzeBloodWork():[];
  if(bwResults.length>0){
    const _bwCause=(r,sr)=>{
      const bm=r.bio.name||r.key;
      const v=r.val;
      const u=r.bio.unit||'';
      const status=r.statusLabel||r.status;
      const tail=sr&&sr.note?' '+sr.note+'.':'';
      return `${bm} = ${v} ${u} (${status}).${tail}`.replace(/\s+/g,' ').trim();
    };
    // Direction defaults: highOnly markers (CRP, HbA1c, ApoB, LDL, TG, etc.) → 'lower';
    // higherBetter markers (HDL, eGFR) → 'raise'; everything else → 'raise' (deficiency
    // pattern). Explicit `direction` on the biomarker overrides this default.
    const _bwDirection=(bio)=>{
      if(bio.direction)return bio.direction;
      if(bio.highOnly)return 'lower';
      if(bio.higherBetter)return 'raise';
      return 'raise';
    };
    bwResults.forEach(r=>{
      if(!r.needsAction)return;
      const dir=_bwDirection(r.bio);
      const optLow=r.bio.optLow!=null?r.bio.optLow:0;
      const optHigh=r.bio.optHigh!=null?r.bio.optHigh:Infinity;
      // Raisers only fire when the value is BELOW the optimal floor.
      // Lowerers only fire when the value is ABOVE the optimal ceiling.
      // Elevated raisers / deficient lowerers are silently skipped (still surfaced on
      // the deficiency card so the user sees them, just no supplement is pushed).
      if(dir==='raise' && r.val>=optLow)return;
      if(dir==='lower' && r.val<=optHigh)return;
      r.bio.supps.forEach(sr=>{
        const existing=recs.find(x=>x.n===sr.name);
        if(!existing&&!mi.avoid.has(sr.name)&&!hiddenSupps.has(sr.name)){
          const s=_suppByName.get(sr.name);
          if(s){
            const why='Triggered by '+_bwCause(r,sr);
            recs.push({n:s.n,p:r.status==='critical'?'essential':'recommended',tier:s.t,tf:false,e:s.e,s:s.s,why,dose:s.dose,_bwExtra:true,_bwTriggers:[{key:r.key,name:r.bio.name,val:r.val,unit:r.bio.unit,status:r.statusLabel}]});
          }
        }else if(existing){
          if(existing.p==='consider')existing.p='recommended';
          if(r.status==='critical'&&existing.p==='recommended')existing.p='essential';
          // Build/extend the trigger list and the why-line so multiple biomarkers driving
          // the same supplement are all surfaced (e.g. low B12 + high homocysteine both
          // recommending Vitamin B12).
          existing._bwTriggers=existing._bwTriggers||[];
          if(!existing._bwTriggers.some(t=>t.key===r.key)){
            existing._bwTriggers.push({key:r.key,name:r.bio.name,val:r.val,unit:r.bio.unit,status:r.statusLabel});
          }
          const cause=_bwCause(r,sr);
          if(!existing._bwExtra){
            // First bw evidence: append to whatever non-bw why already existed.
            existing.why=(existing.why||'').trim();
            existing.why=(existing.why?existing.why+' Also supported by '+cause:'Triggered by '+cause);
          }else{
            // Subsequent bw evidence: append the new biomarker.
            existing.why=(existing.why||'')+' Also supported by '+cause;
          }
          existing._bwExtra=true;
        }
      });
    });
    // Final-pass bw suppression — strip any rec whose supplement would push a marker
    // that's already out of range further OUT. Catches cross-path conflicts: e.g.
    // metformin (in selectedMeds) auto-adds Vitamin B12 to recs.extra, but the user's
    // actual B12 = 1006 pg/mL is already above the optimal ceiling. No matter which
    // path added it, a raiser-on-already-high (or lowerer-on-already-low) is wrong.
    const _suppressNames=new Set();
    bwResults.forEach(r=>{
      if(!r.bio||!r.bio.supps)return;
      const dir=_bwDirection(r.bio);
      const optLow=r.bio.optLow!=null?r.bio.optLow:0;
      const optHigh=r.bio.optHigh!=null?r.bio.optHigh:Infinity;
      // Raisers must not be recommended when the marker is at or above the optimal ceiling.
      if(dir==='raise' && r.val>optHigh){
        r.bio.supps.forEach(sr=>_suppressNames.add(sr.name));
      }
      // Lowerers must not be recommended when the marker is at or below the optimal floor.
      if(dir==='lower' && r.val<optLow){
        r.bio.supps.forEach(sr=>_suppressNames.add(sr.name));
      }
    });
    if(_suppressNames.size){
      const before=recs.length;
      recs=recs.filter(rec=>{
        if(!_suppressNames.has(rec.n))return true;
        // Annotate so the deficiency card UI can explain the absence if needed.
        return false;
      });
      if(recs.length!==before){

      }
    }
    renderBwResults(bwResults);
    const bwResEl=document.getElementById('bw-results');if(bwResEl)bwResEl.style.display='block';
  }else{
    const bwResEl=document.getElementById('bw-results');if(bwResEl)bwResEl.style.display='none';
  }

  const sexLabel=profileSexLabel('noun');
  const resHd=document.getElementById('res-hd');if(resHd)resHd.textContent='Your recommendations';
  const resSh=document.getElementById('res-sh');if(resSh)resSh.textContent=`${age}-year-old ${sexLabel} \u00B7 Last updated today`;

  // Banner chips — use the same score≥60 filter as renderSuppCards so counts match visible cards
  const _bannerSF=(r)=>{const s=_suppByName.get(r.n);return s?calcScore(s)>=60:true;};
  const essCount=recs.filter(x=>x.p==='essential').length; // essentials are never score-filtered
  const recCount=recs.filter(x=>x.p==='recommended').filter(_bannerSF).length;
  const conCount=recs.filter(x=>x.p==='consider').filter(_bannerSF).length;
  const resChips=document.getElementById('res-chips');
  /* Round-5 hero: count cards removed. The hero subtitle now communicates the same
     essentials as a single readable sentence in res-sh below. Keep res-chips empty
     for back-compat (any code reading it still works; nothing renders). */
  if(resChips) resChips.innerHTML = '';
  if(resHd) resHd.textContent = 'Your plan';
  /* Round-5 fix: extracted into _updateHeroSubtitle so add/remove paths can
     refresh the count without re-running the whole _showRecs scoring pipeline.
     Count = essentials + score-filtered recommended/consider + user-added
     supplements not already in recs (matches what's visibly rendered). */
  if(typeof _updateHeroSubtitle === 'function'){
    _updateHeroSubtitle({ recs: recs, age: age, sexLabel: sexLabel, essCount: essCount, recCount: recCount, conCount: conCount });
  }

  renderMedAlerts(mi);
  renderSuppStackAlerts(recs);

  // Round-4 fix: apply Step 1 follow-up boost/demote rules
  // (e.g. Sleep "Falling asleep" → boost L-Theanine; "Daytime fatigue" → demote Melatonin).
  if (typeof applyFollowupAdjustments === 'function') applyFollowupAdjustments(recs);

  // Safety net (2026-05-29): the blood-work and goal-follow-up paths above add
  // supplements AFTER profileAugmentationPass ran, bypassing its hard-avoid
  // filters. Re-apply those filters now so a contraindicated late-add (e.g.
  // pregnant + "Cholesterol" → Berberine, or a serotonergic stack) can't survive.
  if (typeof _enforceHardBlocks === 'function') _enforceHardBlocks(recs, _profileBlocked);

  // Plan B5 — Render blocked/removed items mini-section so users see WHY a supp
  // didn't make it into their recommendations (transparency > silent filtering).
  // Rendered AFTER the safety net so any late-add removals are listed too.
  renderBlockedItems(_profileBlocked || []);

  // Store recs globally for plan modal access
  _lastRecs=recs;
  _lastMi=mi;
  _lastBwResults=bwResults;

  // Render selectable supplement cards — fresh plan, so restart selection defaults
  _selInitialized=false;
  renderSuppCards(recs,mi,bwResults);

  const _vInput=document.getElementById('v-input');if(_vInput)_vInput.style.display='none';
  const _vRes=document.getElementById('v-res');if(_vRes)_vRes.style.display='block';
  saveProfile();
  // Pre-fill email field if provided (user must click Send manually)
  const profEmail=document.getElementById('prof-email')?.value?.trim();
  if(profEmail&&profEmail.includes('@')){
    const _re=document.getElementById('report-email');if(_re)_re.value=profEmail;
    const _erb=document.getElementById('email-report-box');if(_erb)_erb.style.display='flex';
  }
}

/* ══ Selectable supplement cards ══ */
let selectedSupps=new Set();
let _selInitialized=false; // set false before the first render of a fresh plan; kept true on incremental re-renders
// Module-level state shared between _showRecs, openPlanModal, sendPlanEmail etc.
let _lastRecs=[],_lastMi={avoid:new Set(),caution:{},extra:[],notes:[]},_lastBwResults=[];

/* ══ User-added supplements (persisted to localStorage) ══ */
let userAddedSupps=[];
try{const _ua=lsGet('ss-user-added');if(_ua){const parsed=JSON.parse(_ua);if(Array.isArray(parsed))userAddedSupps=parsed.filter(n=>_suppByName.has(n));}}catch(e){userAddedSupps=[];}
function saveUserAdded(){lsSet('ss-user-added',JSON.stringify(userAddedSupps));}

/* ══ Hidden supplements — user dismissed via the card X button (persisted) ══
   These are items the user never wants to see again on their plan. Filtered out of
   the recs list at render time so they stop showing up even when the recommendation
   engine would otherwise surface them. Separate from the checkbox (which only toggles
   whether the item is included in the exported plan/PDF). */
let hiddenSupps=new Set();
try{const _hs=lsGet('ss-hidden-supps');if(_hs){const parsed=JSON.parse(_hs);if(Array.isArray(parsed))hiddenSupps=new Set(parsed);}}catch(e){hiddenSupps=new Set();}
function saveHiddenSupps(){lsSet('ss-hidden-supps',JSON.stringify([...hiddenSupps]));}
function hideSupp(name,ev){
  if(ev){ev.stopPropagation();ev.preventDefault();}
  if(!name)return;
  // If it was user-added, drop it from that list so it doesn't get re-surfaced as "added by you".
  userAddedSupps=userAddedSupps.filter(n=>n!==name);
  saveUserAdded();
  selectedSupps.delete(name);
  hiddenSupps.add(name);
  saveHiddenSupps();
  // Prune the hidden name from the cached recs list rather than re-running _showRecs().
  // Re-running _showRecs() would reset _selInitialized and wipe every user-made check/uncheck
  // choice on the other cards — the hide action must not disturb selection state anywhere else.
  _lastRecs=(_lastRecs||[]).filter(r=>r.n!==name);
  renderSuppCards(_lastRecs,_lastMi,_lastBwResults);
  updateSelCount();
}
function unhideAllSupps(){hiddenSupps=new Set();saveHiddenSupps();if(typeof _showRecs==='function')_showRecs();}

function filterSuppSearch(q){
  const dd=document.getElementById('add-supp-dropdown');
  if(!dd)return;
  q=(q||'').trim().toLowerCase();
  /* Per user feedback: search must NOT show items already in the
     user's plan ('Already on list' tag was confusing). Build the
     exclusion set once per call. */
  const excluded=new Set([
    ...((_lastRecs||[]).map(r=>r.n)),
    ...(userAddedSupps||[])
  ]);
  // Empty query (focus with no text) → show up to 8 highest-scoring
  // supplements not already on the user's plan.
  if(!q){
    const popular=S.filter(s=>!excluded.has(s.n))
                  .sort((a,b)=>calcScore(b)-calcScore(a))
                  .slice(0,8);
    if(!popular.length){
      dd.innerHTML='<div class="ac-empty">All supplements are already in your plan.</div>';
      dd.style.display='block';
      return;
    }
    const recNames=new Set((_lastRecs||[]).map(r=>r.n));
    const addedNames=new Set(userAddedSupps||[]);
    dd.innerHTML='<div class="ac-hdr">Popular supplements</div>'+popular.map((s,i)=>{
      const sc=calcScore(s);
      const scBg=sc>=72?'#0D9488':sc>=60?'#4B7BE5':sc>=40?'#CA8A04':'#B91C1C';
      const tierLabel=s.t==='t1'?'Tier 1':s.t==='t2'?'Tier 2':s.t==='t3'?'Tier 3':'Tier 4';
      const already=recNames.has(s.n)||addedNames.has(s.n);
      const catHtml=s.tag?'<span style="color:#888">'+escHtml(s.tag)+'</span>':'';
      return`<div class="ac-row${i===0?' on':''}" data-supp="${escAttr(s.n)}" onmousedown="event.preventDefault();addSuppFromSearch(this.getAttribute('data-supp'))"><div class="ac-score" style="background:${scBg}">${sc}</div><div class="ac-info"><div class="ac-name">${escHtml(s.n)}</div><div class="ac-meta"><span class="ac-tag eff">Efficacy ${s.e}/5</span><span class="ac-tag safe">Safety ${s.s}/5</span><span class="ac-tag tier">${tierLabel}</span>${catHtml}</div></div>${already?'<span class="ac-tag already">Already on list</span>':''}</div>`;
    }).join('');
    dd.style.display='block';
    return;
  }
  // Fuzzy-ish match on name or tag (category) across the full 734-supp
  // database. Prefer name matches first. Exclude anything already in
  // the user's plan so the dropdown only offers add-able items.
  const scored=[];
  for(const s of S){
    if(excluded.has(s.n))continue;
    const nm=s.n.toLowerCase();
    const tg=(s.tag||'').toLowerCase();
    const nmIdx=nm.indexOf(q);
    const tgIdx=tg.indexOf(q);
    if(nmIdx>=0)scored.push({s,rank:nmIdx===0?0:1+nmIdx});
    else if(tgIdx>=0)scored.push({s,rank:100+tgIdx});
  }
  scored.sort((a,b)=>a.rank-b.rank);
  // Bumped 8 → 12 — user wants easier access to the full database.
  const matches=scored.slice(0,12).map(x=>x.s);
  if(!matches.length){dd.innerHTML='<div class="ac-empty">No supplements match \u201C'+escHtml(q)+'\u201D</div>';dd.style.display='block';return;}
  const recNames=new Set((_lastRecs||[]).map(r=>r.n));
  const addedNames=new Set(userAddedSupps||[]);
  const header='<div class="ac-hdr">Search results</div>';
  dd.innerHTML=header+matches.map((s,i)=>{
    const sc=calcScore(s);
    const scBg=sc>=72?'#0D9488':sc>=60?'#4B7BE5':sc>=40?'#CA8A04':'#B91C1C';
    const tierLabel=s.t==='t1'?'Tier 1':s.t==='t2'?'Tier 2':s.t==='t3'?'Tier 3':'Tier 4';
    const already=recNames.has(s.n)||addedNames.has(s.n);
    const catHtml=s.tag?'<span style="color:#888">'+escHtml(s.tag)+'</span>':'';
    return`<div class="ac-row${i===0?' on':''}" data-supp="${escAttr(s.n)}" onmousedown="event.preventDefault();addSuppFromSearch(this.getAttribute('data-supp'))"><div class="ac-score" style="background:${scBg}">${sc}</div><div class="ac-info"><div class="ac-name">${escHtml(s.n)}</div><div class="ac-meta"><span class="ac-tag eff">Efficacy ${s.e}/5</span><span class="ac-tag safe">Safety ${s.s}/5</span><span class="ac-tag tier">${tierLabel}</span>${catHtml}</div></div>${already?'<span class="ac-tag already">Already on list</span>':''}</div>`;
  }).join('');
  dd.style.display='block';
}

function hideSuppDropdown(){const dd=document.getElementById('add-supp-dropdown');if(dd){dd.style.display='none';dd.innerHTML='';}}

function _flashCard(name,color){
  const escaped=String(name).replace(/"/g,'\\"').replace(/&/g,'&amp;');
  const card=document.querySelector('.rn-card[data-supp="'+escaped+'"]')||document.querySelector('.supp-card[data-supp="'+escaped+'"]');
  if(!card)return;
  card.scrollIntoView({behavior:'smooth',block:'center'});
  card.style.transition='box-shadow .25s';
  card.style.boxShadow='0 0 0 3px '+color;
  setTimeout(()=>{card.style.boxShadow='';},1500);
  return card;
}

/* Round-5 fix: hero subtitle stayed stale after add/remove because _showRecs
   wasn't re-run. This recomputes from current state (selectedGoals, _lastRecs,
   userAddedSupps) and updates res-sh in place. Call after any plan change. */
function _updateHeroSubtitle(opts){
  const resSh = document.getElementById('res-sh');
  if(!resSh) return;
  const recsRaw = (opts && opts.recs) || (typeof _lastRecs !== 'undefined' ? _lastRecs : []);
  if(!recsRaw) return;
  /* Round-5 fix: drop items the user X-removed (in hiddenSupps) from the count
     so the hero matches what's actually on screen after a removal. */
  const recs = (typeof hiddenSupps !== 'undefined' && hiddenSupps && hiddenSupps.size)
    ? recsRaw.filter(function(r){ return !hiddenSupps.has(r.n); })
    : recsRaw;
  const age = (opts && opts.age) || parseInt(document.getElementById('asl')?.value, 10) || 0;
  const sexLabel = (opts && opts.sexLabel) || profileSexLabel('noun');
  const _bSF = function(r){ const s = _suppByName.get(r.n); return s ? calcScore(s) >= 60 : true; };
  /* When opts has counts, trust them (set by _showRecs from the same recs).
     Otherwise recompute against the hidden-filtered recs array. */
  const ess = (opts && typeof opts.essCount === 'number') ? opts.essCount : recs.filter(function(r){ return r.p === 'essential'; }).length;
  const rec = (opts && typeof opts.recCount === 'number') ? opts.recCount : recs.filter(function(r){ return r.p === 'recommended'; }).filter(_bSF).length;
  const con = (opts && typeof opts.conCount === 'number') ? opts.conCount : recs.filter(function(r){ return r.p === 'consider'; }).filter(_bSF).length;
  const userAddedExtras = (typeof userAddedSupps !== 'undefined' && Array.isArray(userAddedSupps))
    ? userAddedSupps.filter(function(n){ return _suppByName.has(n) && !recs.find(function(r){ return r.n === n; }); }).length
    : 0;
  const total = ess + rec + con + userAddedExtras;
  const goalLabels = (typeof selectedGoals !== 'undefined')
    ? [...selectedGoals].map(function(k){ return GOALS[k] ? GOALS[k].label : ''; }).filter(Boolean)
    : [];
  const goalStr = goalLabels.length ? (goalLabels.slice(0,2).join(', ') + ' goals') : '';
  const _b = '·';
  const parts = [
    total + ' supplement' + (total === 1 ? '' : 's') + ' ranked',
    'for a ' + age + '-year-old ' + sexLabel
  ];
  if(goalStr) parts.push(goalStr);
  resSh.textContent = parts.join(' ' + _b + ' ');
}
function addSuppFromSearch(name){
  const inp=document.getElementById('add-supp-search');
  // If the user had previously hidden this item, adding it via search signals they want it back.
  const wasHidden=hiddenSupps.has(name);
  if(wasHidden){hiddenSupps.delete(name);saveHiddenSupps();}
  const alreadyInRecs=_lastRecs.some(r=>r.n===name);
  const alreadyAdded=userAddedSupps.includes(name);
  if(wasHidden&&!alreadyInRecs&&!alreadyAdded){
    // Re-running _showRecs will re-surface engine recommendations; for non-engine picks fall through to the
    // userAddedSupps path so the supplement appears even if it isn't in the engine's list.
    // _showRecs() resets _selInitialized=false and rebuilds selectedSupps from defaults — that would
    // wipe every check/uncheck the user has made on the other cards. Snapshot and restore so only
    // the newly-unhidden item changes selection state.
    const _savedSel=new Set(selectedSupps);
    if(typeof _showRecs==='function')_showRecs();
    selectedSupps=_savedSel;
    _selInitialized=true;
    if(!_lastRecs.some(r=>r.n===name)&&_suppByName.has(name)){
      userAddedSupps.push(name);
      saveUserAdded();
    }
    selectedSupps.add(name);
    renderSuppCards(_lastRecs,_lastMi,_lastBwResults);
    setTimeout(()=>_flashCard(name,'rgba(75,123,229,.45)'),30);
  }else if(alreadyInRecs||alreadyAdded){
    selectedSupps.add(name);
    // Re-render so the card reflects its selected state
    renderSuppCards(_lastRecs,_lastMi,_lastBwResults);
    setTimeout(()=>_flashCard(name,'rgba(21,90,80,.35)'),30);
  }else if(_suppByName.has(name)){
    userAddedSupps.push(name);
    saveUserAdded();
    selectedSupps.add(name);
    renderSuppCards(_lastRecs,_lastMi,_lastBwResults);
    setTimeout(()=>_flashCard(name,'rgba(75,123,229,.45)'),30);
  }
  if(inp)inp.value='';
  hideSuppDropdown();
  /* Round-5 fix: keep the hero subtitle in sync after the user adds a supplement. */
  if(typeof _updateHeroSubtitle === 'function') _updateHeroSubtitle();
}

function removeUserSupp(name,ev){
  if(ev){ev.stopPropagation();ev.preventDefault();}
  userAddedSupps=userAddedSupps.filter(n=>n!==name);
  saveUserAdded();
  selectedSupps.delete(name);
  renderSuppCards(_lastRecs,_lastMi,_lastBwResults);
  updateSelCount();
  /* Round-5 fix: keep the hero subtitle in sync after removal. */
  if(typeof _updateHeroSubtitle === 'function') _updateHeroSubtitle();
}

// Returns _lastRecs combined with synthetic recs for user-added supplements,
// so the plan modal, email report, and PDF all include items the user added.
function _allRecs(){
  const recNamesSet=new Set(_lastRecs.map(r=>r.n));
  const addedRecs=userAddedSupps.filter(n=>!recNamesSet.has(n)&&_suppByName.has(n)).map(n=>{
    const sup=_suppByName.get(n);
    return{n:sup.n,p:'added',tier:sup.t,tf:false,e:sup.e,s:sup.s,why:'Added by you from the supplement database.',dose:sup.dose,_userAdded:true};
  });
  return addedRecs.concat(_lastRecs);
}

/* Round-4 fix: form-collision detection. If the user has manually added a
   specific form (e.g. "Magnesium glycinate") and the engine recommends the
   parent class (e.g. "Magnesium"), suppress the parent so the user doesn't
   get two cards for the same nutrient. Returns a Set of parent names to hide.
   Built from FORM_PREFERENCES (parent → children) inverted to (child → parent). */
let _parentByForm = null;
function _buildParentByForm() {
  if (_parentByForm) return _parentByForm;
  _parentByForm = new Map();
  if (typeof FORM_PREFERENCES === 'undefined') return _parentByForm;
  Object.keys(FORM_PREFERENCES).forEach(function(parent){
    const variants = FORM_PREFERENCES[parent] || [];
    variants.forEach(function(v){
      if (v && v.form && v.form !== parent) _parentByForm.set(v.form, parent);
    });
  });
  /* Hardcoded multi-vitamin → standalone collisions. A multi already containing
     the standalone is a duplicate (D3 + multi, etc.). These are best-guess
     matches; expand as needed. */
  return _parentByForm;
}
function _suppressedByUserForms(userAdded) {
  const map = _buildParentByForm();
  const suppress = new Set();
  (userAdded || []).forEach(function(n){
    const parent = map.get(n);
    if (parent) suppress.add(parent);
    /* Multivitamin → suppress the standalones it typically contains. */
    if (/^multivitamin/i.test(n)) {
      ['Vitamin D3','Vitamin B12','Folate (5-MTHF)','Iron','Zinc','Vitamin C (moderate dose)'].forEach(function(s){ suppress.add(s); });
    }
  });
  return suppress;
}

function handleSearchKeydown(e){
  const dd=document.getElementById('add-supp-dropdown');
  if(!dd||dd.style.display==='none'){if(e.key==='Escape'){const inp=document.getElementById('add-supp-search');if(inp)inp.blur();}return;}
  const rows=dd.querySelectorAll('.ac-row');
  if(!rows.length){if(e.key==='Escape')hideSuppDropdown();return;}
  let idx=Array.from(rows).findIndex(r=>r.classList.contains('on'));
  if(idx<0)idx=0;
  if(e.key==='ArrowDown'){e.preventDefault();if(idx<rows.length-1)idx++;rows.forEach(r=>r.classList.remove('on'));rows[idx].classList.add('on');rows[idx].scrollIntoView({block:'nearest'});}
  else if(e.key==='ArrowUp'){e.preventDefault();if(idx>0)idx--;rows.forEach(r=>r.classList.remove('on'));rows[idx].classList.add('on');rows[idx].scrollIntoView({block:'nearest'});}
  else if(e.key==='Enter'){e.preventDefault();const name=rows[idx]&&rows[idx].getAttribute('data-supp');if(name)addSuppFromSearch(name);}
  else if(e.key==='Escape'){hideSuppDropdown();const inp=document.getElementById('add-supp-search');if(inp)inp.blur();}
}

function renderSuppCards(recs,mi,bwResults){
  const container=document.getElementById('supp-cards-container');
  if(!container)return;

  /* Round-4 fix: suppress engine parent recs when the user has manually added a
     child form (Mg glycinate user-added → suppress the engine's "Magnesium"
     parent). Mutates the local recs array; doesn't change _lastRecs. */
  const _suppressParents = _suppressedByUserForms(userAddedSupps);
  if (_suppressParents.size) {
    recs = recs.filter(function(r){ return !_suppressParents.has(r.n); });
  }

  // Filter to score >= 60 only (essential tier exempt from score cutoff — clinically warranted regardless)
  const _scoreFilter=(r)=>{const s=_suppByName.get(r.n);return s?calcScore(s)>=60:true;};
  const essItems=recs.filter(x=>x.p==='essential');
  const recItems=recs.filter(x=>x.p==='recommended').filter(_scoreFilter);
  const conItems=recs.filter(x=>x.p==='consider').filter(_scoreFilter);

  // Sort "Worth considering" from highest to lowest composite score
  const _scoreOf=n=>{const sup=_suppByName.get(n);return sup?calcScore(sup):0;};
  conItems.sort((a,b)=>_scoreOf(b.n)-_scoreOf(a.n));

  // User-added supplements — dedupe against anything already in recs
  const recNamesSet=new Set(recs.map(r=>r.n));
  const userAddedRecs=userAddedSupps.filter(n=>!recNamesSet.has(n)&&_suppByName.has(n)).map(n=>{
    const sup=_suppByName.get(n);
    return{n:sup.n,p:'added',tier:sup.t,tf:false,e:sup.e,s:sup.s,why:'Added by you from the supplement database.',dose:sup.dose,_userAdded:true};
  });

  /* Round-7: pre-select EVERY visible card (essentials + recommended + consider
     + user-added) so the bottom-bar count matches the hero count and the PDF
     contains the full list. Previously consider-tier was unchecked by default,
     producing the "20 ranked / 10 selected" mismatch the user flagged. */
  if(!_selInitialized){
    selectedSupps=new Set();
    essItems.forEach(r=>selectedSupps.add(r.n));
    recItems.forEach(r=>selectedSupps.add(r.n));
    conItems.forEach(r=>selectedSupps.add(r.n));
    userAddedRecs.forEach(r=>selectedSupps.add(r.n));
    _selInitialized=true;
  }else{
    // Still auto-select newly added user supplements (otherwise they'd render unchecked)
    userAddedRecs.forEach(r=>selectedSupps.add(r.n));
  }

  function scoreFor(r){const sup=_suppByName.get(r.n);return sup?calcScore(sup):0;}

  function bwBadgeFor(r){
    if(!bwResults||!bwResults.length)return'';
    let badges='';
    bwResults.forEach(bw=>{
      if(!bw.needsAction)return;
      bw.bio.supps.forEach(sr=>{
        if(sr.name===r.n){
          const label=bw.status==='critical'?'Deficient':bw.status==='low'?'Below optimal':'Elevated';
          badges+=`<span class="supp-card-bw">\uD83E\uDE78 ${bw.bio.name.split(',')[0].split('(')[0].trim()}: ${label}</span>`;
        }
      });
    });
    return badges;
  }

  // Names in the current stack (essential + recommended + consider + user-added). Used to flag cross-conflicts on each card.
  // We include consider-tier items so interactions surface across the entire Recommended Supplements List, not just the top two tiers.
  const _stackNames=recs.map(x=>x.n).concat(userAddedRecs.map(x=>x.n));
  // ── Positive pairings within the user's stack ──
  // For every item in the stack, find a partner that is ALSO in the stack. Prefer a partner
  // that shares the same timing slot (Morning/Daytime/Night) — that's the "take them
  // together" case. Fall back to any cross-timing partner so the pairing is still surfaced
  // (e.g. Vitamin D3 in Morning pairs with Vitamin K2 in Daytime). Mirrors PDF logic.
  const _pairSet=new Set(_stackNames);
  const _recByName=new Map();recs.concat(userAddedRecs).forEach(rr=>{if(!_recByName.has(rr.n))_recByName.set(rr.n,rr);});
  const _timingOf=(n)=>{const rr=_recByName.get(n);if(!rr)return 'Daytime';const t=getTimingLabel(rr);return t?t.time:'Daytime';};
  const _stackPairMap=new Map();
  _stackNames.forEach(n=>{
    if(typeof getPairPartners!=='function')return;
    const partners=getPairPartners(n).filter(p=>_pairSet.has(p));
    if(!partners.length)return;
    const tn=_timingOf(n);
    const sameSlot=partners.find(p=>_timingOf(p)===tn);
    _stackPairMap.set(n,sameSlot||partners[0]);
  });
  function cardHtml(r,tier){
    const sc=scoreFor(r);
    const sup=_suppByName.get(r.n);
    const scCls=sc>=72?'s-high':sc>=60?'s-mid':sc>=40?'s-low':'s-bad';
    const safeId='rnc-'+r.n.toLowerCase().replace(/[^a-z0-9]/g,'-').replace(/-+/g,'-').replace(/^-|-$/g,'');
    // Category chips (first 3 tags)
    const chips=sup&&sup.tag?sup.tag.split(' · ').slice(0,3).map(t=>`<span class="rn-chip">${escHtml(t.trim())}</span>`).join(''):'';
    // Summary text
    const desc=sup?sup.desc||'':'';
    /* Round-8: sentence-safe truncation. BUGFIX (audit): replaced the
       lookbehind regex (?<=[.!?])\s+ with a sentinel-replace approach because
       lookbehind is not supported on Safari ≤15 and would throw at parse time. */
    function _truncSentences(s, minSent, maxSent, softCharCap){
      if(!s) return '';
      const trimmed = String(s).trim();
      if(!trimmed) return '';
      const SENT = '';
      const marked = trimmed.replace(/([.!?])(\s+)/g, '$1' + SENT);
      const parts = marked.split(SENT);
      if(parts.length <= minSent) return trimmed;
      let taken = parts.slice(0, minSent).join(' ');
      for(let i = minSent; i < parts.length && i < maxSent; i++){
        const next = (taken + ' ' + parts[i]).trim();
        if(next.length > softCharCap) break;
        taken = next;
      }
      return taken;
    }
    const summaryHtml=desc?`<div class="rn-summary">${escHtml(_truncSentences(desc, 2, 4, 320))}</div>`:'';
    /* Round-4 fix: limit each card to one of each pair type (positive, caution,
       apart-from). Two-of-each was too dense and obscured the most important
       relationship for the user. */
    const positivePairs=(typeof getPairPartners==='function'?getPairPartners(r.n):[]).filter(p=>_pairSet.has(p)).slice(0,1);
    const negativePairs=(typeof getSuppCautionsIn==='function')?getSuppCautionsIn(r.n,_stackNames).slice(0,1):[];
    const apartFromPairs = (typeof getApartFromConflicts === 'function')
      ? getApartFromConflicts(r.n, _stackNames).slice(0,1)
      : [];
    function pmBars(strength,neg){let s='';for(let i=1;i<=5;i++)s+=`<div class="rn-pm-bar${i<=strength?(neg?' on-warn':' on'):''}"></div>`;return`<div class="rn-pm">${s}</div>`;}
    let pairsHtml='';
    if(positivePairs.length||negativePairs.length||apartFromPairs.length){
      const rows=[];
      positivePairs.forEach(partner=>{
        const details=(typeof getPairDetails==='function')?getPairDetails(r.n,partner):null;
        const reason=details?details.reason:'Complementary combination';
        const strength=details?details.strength:3;
        rows.push(`<div class="rn-pair-row"><div class="rn-pair-main"><span class="rn-pair-name">${escHtml(partner)}</span><span class="rn-pair-reason">${escHtml(reason)}</span></div>${pmBars(strength,false)}<span class="rn-pair-state inplan">In your plan</span></div>`);
      });
      negativePairs.forEach(c=>{
        /* Round-4 fix: "Space apart" was misleading for caution-class pairs
           (bleeding, sedation, serotonergic stacking). Use timing-vs-physiological
           heuristic: only label as "Space apart" if the reason mentions absorption,
           uptake, chelation, or DMT-1 competition — otherwise "Use with caution". */
        const sev = (c.severity === 'avoid')
          ? 'Do not combine'
          : (/absorpt|uptake|chelat|DMT|transporter|empty stomach|hours apart|2 ?h|space/i.test(c.reason || '')
              ? 'Space apart'
              : 'Use with caution');
        rows.push(`<div class="rn-pair-row neg"><div class="rn-pair-main"><span class="rn-pair-name">${escHtml(c.with)}</span><span class="rn-pair-reason">${escHtml(c.reason)}</span></div>${pmBars(3,true)}<span class="rn-pair-state neg-state">${sev}</span></div>`);
      });
      /* Apart-from rows: distinct from "do not combine" — these CAN be combined,
         just not in the same dose. Spacing is informational, not an avoid. */
      apartFromPairs.forEach(function(c){
        const reason = c.reason || 'absorption competes';
        rows.push('<div class="rn-pair-row apart"><div class="rn-pair-main"><span class="rn-pair-name">' + escHtml(c.with) + '</span><span class="rn-pair-reason">' + escHtml(reason) + '</span></div>' + pmBars(2,true) + '<span class="rn-pair-state apart-state">Take 2h apart</span></div>');
      });
      pairsHtml=`<div class="rn-pairs"><div class="rn-pairs-label">Pairs with</div>${rows.join('')}</div>`;
    }
    // Drug interaction warning
    const cList=mi.caution[r.n]||[];
    const drugWarnHtml=cList.length?`<div class="rn-drug-warn">⚡ Caution with: ${cList.map(escHtml).join(', ')} — consult your prescriber.</div>`:'';
    // Expanded content
    const tips=sup&&sup.tips?sup.tips:'';
    const doseText=r.dose||'';
    const timing=getTimingLabel(r);
    const timingNote=timing?` · ${timing.time}`:'';
    const whyLabel=r._userAdded?'You added this':'Why recommended for you';
    /* Round-5: when the summary was truncated with "…", surface the full description
       in the expanded view as a "Full description" section. For user-added supps
       (whose r.why is just the boilerplate "Added by you …"), the full description
       replaces the boilerplate so the expanded view earns its scroll. */
    const descTruncated = !!(desc && desc.length > 180);
    const fullDescSec = descTruncated
      ? `<div class="rn-body-sec"><div class="rn-body-label">About this supplement</div><div class="rn-body-text">${escHtml(desc)}</div></div>`
      : '';
    const whySec = (r._userAdded && descTruncated)
      ? '' /* skip the "Added by you" boilerplate when we already show the full desc */
      : `<div class="rn-body-sec"><div class="rn-body-label">${whyLabel}</div><div class="rn-body-text">${escHtml(r.why||'')}</div></div>`;
    const expandedSecs=[
      fullDescSec,
      whySec,
      doseText?`<div class="rn-body-sec"><div class="rn-body-label">How to take it</div><div class="rn-body-text">${escHtml(doseText)}${timingNote?`<br><span style="font-size:12px;color:var(--color-text-tertiary)">${escHtml(timingNote)}</span>`:''}</div></div>`:'',
      tips?`<div class="rn-body-sec"><div class="rn-body-label">Timing &amp; tips</div><div class="rn-body-text">${escHtml(tips)}</div></div>`:'',
    ].filter(Boolean).join('');
    const hasArts=typeof ARTICLE_MAP!=='undefined'&&ARTICLE_MAP[r.n]&&ARTICLE_MAP[r.n].length;
    const _nm2=r.n.replace(/\\/g,'\\\\').replace(/'/g,"\\'");
    const artsBtnHtml=hasArts?`<button class="rn-cta" onclick="rnOpenArticles('${_nm2}',event)">Research articles</button>`:'';
        const _nm=r.n.replace(/\\/g,'\\\\').replace(/'/g,"\\'");
    /* ─── Round-6: Direction B layout ───────────────────────────────────────
       Two-column face: Take (dose + timing) on the left, Why for you
       (chips + truncated summary) on the right. Tier-pill next to the name,
       fit number aligned right, single pair row at bottom of face, primary
       Full-Supplement-Card button visible without expanding.
       The "See more" expand path stays for longer copy (full description,
       timing tips, drug-warning details).
       ────────────────────────────────────────────────────────────────────── */
    /* Tier pill: human-readable priority. */
    const _prioMap = {
      essential: { label:'Essential', cls:'b-prio-ess' },
      recommended: { label:'Recommended', cls:'b-prio-rec' },
      consider: { label:'Consider', cls:'b-prio-con' },
      added: { label:'Added by you', cls:'b-prio-add' }
    };
    const _prio = r._userAdded ? _prioMap.added : (_prioMap[r.p] || _prioMap.consider);
    const tierPillHtml = `<span class="b-tier-pill ${_prio.cls}">${escHtml(_prio.label)}</span>`;
    /* Round-7: TAKE block removed. Dose info is one click away in the Full
       Supplement Card; the rec card now reads as "what + why" only. */
    const takeBlockHtml = '';
    /* Why for you — chips from r._whyChips if available, else parse from r.why
       sentence; a short summary follows. */
    function _buildWhyChips(rec){
      if(rec._whyChips && rec._whyChips.length) return rec._whyChips.slice(0,3);
      const out = [];
      if(rec._userAdded) return [];
      /* Lightweight inference: which goal/condition matched? */
      if(rec._goalExtra && typeof selectedGoals !== 'undefined' && GOALS){
        const labels = [...selectedGoals]
          .map(k => GOALS[k] && GOALS[k].label)
          .filter(Boolean).slice(0,2);
        labels.forEach(l => out.push(l + ' goal'));
      }
      if(rec._condExtra && typeof selectedConds !== 'undefined' && CONDITIONS){
        [...selectedConds].slice(0,1).forEach(k => {
          if(CONDITIONS[k]) out.push(CONDITIONS[k].label);
        });
      }
      if(rec._bwTriggers && rec._bwTriggers.length){
        rec._bwTriggers.slice(0, 1).forEach(t => out.push(t.name + ' ' + (t.val||'')));
      }
      /* Round-11: surface the diet-boost annotation (keto/mediterranean) so the
         diet context is credited on the card — previously _dietBoost was set by
         profileAugmentationPass but never rendered. */
      if(rec._dietBoost && rec._dietBoost.length){
        const _diets = (typeof DIET_OPTIONS !== 'undefined') ? DIET_OPTIONS : [];
        rec._dietBoost.slice(0,1).forEach(function(dk){
          const opt = _diets.find(function(o){ return o.key === dk; });
          out.push('Fits your ' + (opt ? opt.label : dk) + ' diet');
        });
      }
      return out.slice(0,3);
    }
    const _whyChips = _buildWhyChips(r);
    const whyChipsHtml = _whyChips.length
      ? `<div class="b-why-list">${_whyChips.map(c => `<span class="b-why-chip">${escHtml(c)}</span>`).join('')}</div>`
      : '';
    const whyBlockHtml = `<div class="b-why">
        <div class="b-block-l">Why for you</div>
        ${whyChipsHtml}
        ${summaryHtml ? summaryHtml.replace('class="rn-summary"','class="b-summary"') : ''}
      </div>`;
    /* Pair row at the bottom of the face — one of: positive (in plan), caution,
       apart-from. Same severity heuristic as before. */
    let bottomPairHtml = '';
    if(positivePairs.length){
      const p = positivePairs[0];
      const det = (typeof getPairDetails==='function') ? getPairDetails(r.n, p) : null;
      const reason = det ? det.reason : 'Complementary combination';
      bottomPairHtml = `<div class="b-pair">
        <svg class="b-pair-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M8.5 12L15.5 6.5M8.5 12l7 5.5"/></svg>
        <span class="b-pair-text"><span class="b-pair-name">${escHtml(p)}</span> — ${escHtml(reason)}</span>
        <span class="b-pair-state in">In your plan</span>
      </div>`;
    } else if(negativePairs.length){
      const c = negativePairs[0];
      const sev = (c.severity === 'avoid')
        ? 'Do not combine'
        : (/absorpt|uptake|chelat|DMT|transporter|empty stomach|hours apart|2 ?h|space/i.test(c.reason || '')
            ? 'Space apart'
            : 'Use with caution');
      bottomPairHtml = `<div class="b-pair warn">
        <svg class="b-pair-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><circle cx="12" cy="12" r="10"/><line x1="12" y1="7" x2="12" y2="13"/><circle cx="12" cy="17" r=".7" fill="currentColor"/></svg>
        <span class="b-pair-text"><span class="b-pair-name">${escHtml(c.with)}</span> — ${escHtml(c.reason)}</span>
        <span class="b-pair-state warn">${escHtml(sev)}</span>
      </div>`;
    } else if(apartFromPairs.length){
      const c = apartFromPairs[0];
      bottomPairHtml = `<div class="b-pair apart">
        <svg class="b-pair-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 14"/></svg>
        <span class="b-pair-text"><span class="b-pair-name">${escHtml(c.with)}</span> — ${escHtml(c.reason || 'absorption competes')}</span>
        <span class="b-pair-state apart">Take 2h apart</span>
      </div>`;
    }
    /* Round-6: pairs-with SUGGESTION — a complementary partner that is NOT yet
       in the user's stack. Renders below the bottom pair with an "Add" button.
       getPairSuggestion returns at most 1 to keep the card compact. */
    let suggestPairHtml = '';
    if(typeof getPairSuggestion === 'function'){
      const sug = getPairSuggestion(r.n, _stackNames);
      if(sug && sug.partner){
        const sugNm = sug.partner.replace(/\\/g,'\\\\').replace(/'/g,"\\'");
        suggestPairHtml = `<div class="b-pair suggest">
          <svg class="b-pair-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
          <span class="b-pair-text"><span class="b-pair-name">${escHtml(sug.partner)}</span> — ${escHtml(sug.reason || 'Complementary combination')}</span>
          <button type="button" class="b-pair-add" onclick="rnAddPair('${sugNm}',event)" aria-label="Add ${escAttr(sug.partner)} to your plan">+ Add</button>
        </div>`;
      }
    }
    /* Action row — primary "View Supplement Card" + optional Research articles. */
    const actionsHtml = `<div class="b-actions">
        <button class="b-cta primary" onclick="rnOpenFullSupp('${_nm}',event)">View Supplement Card</button>
        ${hasArts ? `<button class="b-cta" onclick="rnOpenArticles('${_nm2}',event)">Research articles</button>` : ''}
      </div>`;
    /* Round-7: with TAKE removed, the Why block becomes full-width; the
       See more expand button is dropped because the same info lives on the
       Full Supplement Card. The drug-warning still surfaces inline above the
       Why block when there's a relevant interaction. */
    return `<div class="rn-card b-card ${scCls}" id="${safeId}" data-supp="${escAttr(r.n)}">
      <div class="rn-face">
        <div class="b-row1">
          <div class="b-name-block">
            <div class="b-name-row">
              <span class="b-name">${escHtml(r.n)}</span>
              ${tierPillHtml}
            </div>
            ${chips ? `<div class="b-tags">${chips.replace(/class="rn-chip"/g, 'class="b-chip"')}</div>` : ''}
          </div>
          <div class="b-actions-top">
            <!-- Round-8: FIT score block removed — info lives on the Full Supplement Card. -->
            <button class="rn-remove" onclick="rnRemove('${safeId}',event)" title="Remove ${escAttr(r.n)}">×</button>
          </div>
        </div>
        ${drugWarnHtml}
        ${whyBlockHtml}
        ${bottomPairHtml}
        ${suggestPairHtml}
        ${actionsHtml}
      </div>
    </div>`;
  }

  let html='';

  // Added by you (user-added) — always first
  if(userAddedRecs.length){
    html+=`<div class="rn-tier-hdr">ADDED BY YOU</div>`;
    html+=userAddedRecs.map(r=>cardHtml(r,'added')).join('');
  }

  // Essential
  if(essItems.length){
    html+=`<div class="rn-tier-hdr">ESSENTIAL — Take daily</div>`;
    html+=essItems.map(r=>cardHtml(r,'essential')).join('');
  }

  // Recommended
  if(recItems.length){
    html+=`<div class="rn-tier-hdr">RECOMMENDED — Strong evidence</div>`;
    html+=recItems.map(r=>cardHtml(r,'recommended')).join('');
  }

  // Consider
  if(conItems.length){
    html+=`<div class="rn-tier-hdr">WORTH CONSIDERING</div>`;
    html+=conItems.map(r=>cardHtml(r,'consider')).join('');
  }

  container.innerHTML=html;

  // Preserve selection bar
  updateSelCount();
  const _selBar=document.getElementById('sel-bar');if(_selBar)_selBar.style.display='block';
}


// ── Plan search: live-filter .rn-card elements by name/tag/desc ──
function filterPlanCards(q){
  q=(q||'').toLowerCase().trim();
  const cards=document.querySelectorAll('#supp-cards-container .rn-card');
  cards.forEach(card=>{
    const name=(card.dataset.supp||'').toLowerCase();
    const match=!q||name.includes(q);
    card.style.display=match?'':'none';
  });
  // Hide tier headers with no visible cards below them
  const hdrs=document.querySelectorAll('#supp-cards-container .rn-tier-hdr');
  hdrs.forEach(hdr=>{
    let sibling=hdr.nextElementSibling;let hasVisible=false;
    while(sibling&&sibling.classList.contains('rn-card')){
      if(sibling.style.display!=='none')hasVisible=true;
      sibling=sibling.nextElementSibling;
    }
    hdr.style.display=hasVisible?'':'none';
  });
}

// ── A5 Recommendation card runtime helpers ──
function rnTog(id){
  const card=document.getElementById(id);if(!card)return;
  const body=card.querySelector('.rn-body');
  const expandBtn=card.querySelector('.rn-expand');
  if(!body)return;
  const isOpen=body.style.display!=='none';
  body.style.display=isOpen?'none':'block';
  /* Round-5: drive .is-open class so .rn-chev rotates via CSS instead of swapping
     glyphs. Cleaner animation, single character used. */
  card.classList.toggle('is-open', !isOpen);
  if(expandBtn){
    const lbl=expandBtn.querySelector('.rn-expand-label');
    if(lbl)lbl.textContent=isOpen?'See more':'See less';
  }
}
let _rnUndoTimer=null;
function rnRemove(id,ev){if(ev)ev.stopPropagation();const card=document.getElementById(id);if(!card)return;const suppName=card.dataset.supp;card.style.display='none';if(typeof selectedSupps!=='undefined')selectedSupps.delete(suppName);if(typeof updateSelCount==='function')updateSelCount();/* Round-5 fix: refresh hero count after the card hides. */if(typeof _updateHeroSubtitle==='function')_updateHeroSubtitle();const toast=document.getElementById('rn-undo-toast');if(toast){toast.querySelector('.rn-toast-msg').textContent=suppName+' removed';toast.dataset.suppId=id;toast.dataset.suppName=suppName;card._rnCommit=false;toast.classList.add('visible');clearTimeout(_rnUndoTimer);_rnUndoTimer=setTimeout(()=>{toast.classList.remove('visible');if(card._rnCommit)return;card._rnCommit=true;if(typeof hideSupp==='function')hideSupp(suppName);if(typeof _updateHeroSubtitle==='function')_updateHeroSubtitle();},4500);}else{if(typeof hideSupp==='function')hideSupp(suppName);if(typeof _updateHeroSubtitle==='function')_updateHeroSubtitle();}}
function rnUndoRemove(){const toast=document.getElementById('rn-undo-toast');if(!toast)return;clearTimeout(_rnUndoTimer);const id=toast.dataset.suppId;const suppName=toast.dataset.suppName;const card=document.getElementById(id);if(card){card.style.display='';card._rnCommit=true;if(typeof selectedSupps!=='undefined')selectedSupps.add(suppName);if(typeof updateSelCount==='function')updateSelCount();}toast.classList.remove('visible');/* Round-5 fix: undoing a remove also restores the count. */if(typeof _updateHeroSubtitle==='function')_updateHeroSubtitle();}
function rnOpenArticles(name,ev){if(ev&&ev.stopPropagation)ev.stopPropagation();if(typeof ARTICLE_MAP!=='undefined'&&ARTICLE_MAP[name]&&ARTICLE_MAP[name].length){if(typeof goArticle==='function')goArticle(ARTICLE_MAP[name][0].id);}else{if(typeof rnOpenFullSupp==='function')rnOpenFullSupp(name);}}

/* Round-5 fix: "Full Supplement Card" button on a recommendation card should
   open the same iframe-based supplement page as the Index does — not the
   stripped-down inline modal. window.SSModal.open(slug) is exposed by
   supplement-modal.js and loads supplement.html?slug=<slug>&modal=1. */
function rnOpenFullSupp(name, ev){
  if(ev && ev.stopPropagation) ev.stopPropagation();
  if(!name) return;
  var slug = (typeof _slcSlug === 'function')
    ? _slcSlug(name)
    : String(name).toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
  if(window.SSModal && typeof window.SSModal.open === 'function'){
    window.SSModal.open(slug);
    return;
  }
  /* Fallback: navigate to the supplement page directly. */
  if(slug) location.href = ssSuppHref(slug);
  else if(typeof openSuppModal === 'function') openSuppModal(name);
}

function _getFoodInfo(name){
  const sup=_suppByName.get(name);
  if(!sup||!sup.tips)return{withFood:true};
  const t=sup.tips.toLowerCase();
  if(t.includes('take on an empty stomach')||t.includes('take on empty stomach'))return{withFood:false};
  if(t.includes('any time')||t.includes('with or without'))return{either:true};
  if(t.includes('empty stomach')&&!t.includes('not')&&!t.includes('avoid'))return{withFood:false};
  return{withFood:true};
}

function toggleSuppCard(el){
  const name=el.dataset.supp;
  if(selectedSupps.has(name)){selectedSupps.delete(name);el.classList.remove('sc-selected');}
  else{selectedSupps.add(name);el.classList.add('sc-selected');}
  updateSelCount();
}

function updateSelCount(){
  const n=selectedSupps.size;
  const cnt=document.getElementById('sel-count');
  if(cnt)cnt.textContent=n;
}


/* Plan-overlay modal removed in Round-6 (the #plan-overlay element no longer exists;
   the live export path is the #dl-prompt download modal). openPlanModal / closePlanModal /
   togglePlanEmail / sendPlanEmail / the modal focus-trap were unreachable dead code and
   were removed 2026-05-29. PDF export lives in downloadPDF() + pdf-export.js. */
// Close plan on Escape
/* NOTE: global keydown handlers are consolidated at the bottom of this file. */

function escHtml(s){const d=document.createElement('div');d.textContent=s;return d.innerHTML;}
function hl(t,q){if(!q)return t;const eq=q.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');return t.replace(new RegExp(`(${eq})`,'gi'),'<mark>$1</mark>');}
/* Generic-search (#gs-inp) listener cluster removed — markup gone since
   the index hero redesign. Site-wide search lives in nav-search.js. */
let af='az';
function match(s,q){if(!q)return true;const l=q.toLowerCase();return[s.n,s.tag,s.desc,s.dose].some(x=>x&&x.toLowerCase().includes(l));}
function toggleCard(btn){const inner=btn.closest('.sc-inner');const wrap=inner.querySelector('.sc-expand');const chv=btn.querySelector('.sc-toggle-chv');const isOpen=wrap.classList.toggle('open');chv.classList.toggle('open');btn.querySelector('span:first-child').textContent=isOpen?'Less':'More';const preview=inner.querySelector('.sc-desc-preview');if(preview)preview.style.display=isOpen?'none':'';const chip=inner.querySelector('.art-chip');if(chip)chip.style.display=isOpen?'none':'';}
// Build reverse interaction map: supplement name -> [{med, type}]
const INTERACT_MAP={};Object.entries(MEDS).forEach(([k,m])=>{m.avoid.forEach(n=>{if(!INTERACT_MAP[n])INTERACT_MAP[n]=[];INTERACT_MAP[n].push({med:m.label,type:'avoid'});});m.caution.forEach(n=>{if(!INTERACT_MAP[n])INTERACT_MAP[n]=[];INTERACT_MAP[n].push({med:m.label,type:'caution'});});});
// ── Supplement-to-supplement interactions ──
// pairs: positive synergies — paired items are placed adjacent in the Section 01 table
// cautions: negative combinations — shown as a red inline note on the row
// groups: mechanism-based clusters that auto-expand to every pairwise combination.
// Every pair inside a group inherits the group's `reason` and `severity`.
const SUPP_INTERACTIONS={
  pairs:[
    // Order within each anchor matters: the first selected partner is surfaced on the
    // anchor's row when there is no adjacent same-timing pair. Put the highest-priority
    // pairing (bone/cardio for D3+K2) first.
    ['Vitamin D3','Vitamin K2 (MK-7)'],
    ['Vitamin D3','Magnesium glycinate'],
    ['Vitamin D3','Magnesium'],
    ['Iron','Vitamin C (moderate dose)'],
    ['Ferrous bisglycinate (gentle iron)','Vitamin C (moderate dose)'],
    ['CoQ10 (Ubiquinol)','Omega-3 (EPA/DHA)'],
    ['Magnesium L-threonate','Glycine'],
    ['Magnesium glycinate','Glycine'],
    ['Magnesium','Glycine'],
    ['Glycine','L-Theanine'],
    ['Glycine','NAC (N-Acetyl Cysteine)'],
    ['Folate (5-MTHF)','Vitamin B12'],
    ['Curcumin (bioavailable form)','Black pepper extract (piperine)'],
    ['Curcumin (bioavailable form)','Boswellia serrata'],
    ['Rhodiola rosea','Tyrosine (L-tyrosine)'],
    ['5-HTP','Vitamin B6 (P5P)'],
    ['Zinc','Copper (as glycinate)'],
    ['Ashwagandha (KSM-66)','L-Theanine'],
    ['Omega-3 (EPA/DHA)','Vitamin E (mixed tocopherols)'],
    ['Calcium','Vitamin D3'],
    ['Calcium','Vitamin K2 (MK-7)'],
    ['Magnesium','Vitamin B6 (P5P)'],
    ['Collagen peptides','Vitamin C (moderate dose)'],
    ['Probiotics','Fibre (general dietary)'],
    ['Probiotics','Psyllium husk (Plantago ovata)'],
    ['Lactobacillus rhamnosus GG','Fibre (general dietary)'],
    ['Myo-inositol','D-Chiro Inositol'],
    ['Inositol myo-form (PCOS/metabolic)','D-Chiro Inositol'],
    ['Lutein (standalone)','Zeaxanthin (standalone)'],
    ['L-Carnitine','CoQ10 (Ubiquinol)'],
    ['Whey protein','L-Leucine (standalone)'],
    ['Protein supplementation (clinical sarcopenia)','L-Leucine (standalone)'],
    ['Nicotinamide riboside (NR)','Pterostilbene'],
    ['Elderberry (Sambucus nigra)','Zinc'],
    ['Tart cherry (Montmorency)','Magnesium glycinate'],
    ['Aniracetam','Alpha-GPC'],
    ['Oxiracetam','Alpha-GPC'],
    ['Piracetam','Alpha-GPC'],
    // ── 2026-05-04 Plan A4 cofactor expansion ──
    ['Magnesium','Vitamin D3'],                                        // Mg required for D3 activation
    ['Magnesium glycinate','Vitamin D3'],
    ['Selenium','Iodine'],                                              // Thyroid hormone synthesis
    ['Riboflavin (Vitamin B2)','Magnesium'],                            // Migraine prophylaxis triad
    ['Riboflavin (Vitamin B2)','CoQ10 (Ubiquinol)'],                    // Migraine prophylaxis triad
    ['Magnesium','CoQ10 (Ubiquinol)'],                                  // Migraine + cardiac
    ['Acetyl-L-Carnitine (ALCAR)','Alpha-Lipoic Acid (ALA)'],           // Mitochondrial stack
    ['Alpha-Lipoic Acid (ALA)','CoQ10 (Ubiquinol)'],                    // Mitochondrial cycling
    ['Vitamin B6 (P5P)','Vitamin B12'],                                 // Methylation cycle
    ['Folate (5-MTHF)','Vitamin B6 (P5P)'],                             // Methylation cycle
    ['Choline','Vitamin B12'],                                          // Methylation triad
    ['NAC (N-Acetyl Cysteine)','Vitamin C (moderate dose)'],            // Glutathione recycling
    ['Whey protein','Creatine monohydrate'],                            // Muscle protein synthesis
    ['Citrulline (L-citrulline, pure form)','Pycnogenol (pine bark, branded)'], // ED stack (Stanislavov)
    ['Saw palmetto (Serenoa repens)','Beta-sitosterol'],                // BPH stack
    ['Saw palmetto (Serenoa repens)','Pumpkin seed oil'],               // BPH stack
    ['Berberine','Cinnamon extract (Ceylon)'],                          // Glucose stack
    ['L-Theanine','Caffeine (standardised)'],                           // Cognitive stack (1:2 caffeine:theanine)
    ['Vitamin K2 (MK-7)','Magnesium']                                   // Bone matrix mineralization
  ],
  // Explicit, named caution pairs — for interactions that don't cleanly fit a group.
  cautions:[
    ['Ashwagandha (KSM-66)','Apigenin','may increase sedation','caution'],
    ['Ashwagandha (KSM-66)','Raw thyroid glandulars','can raise T4 — stacks on thyroid load','caution'],
    ['Ashwagandha (KSM-66)','Thyroid glandular supplements (desiccated)','can raise T4 — stacks on thyroid load','caution'],
    ['Iron','Calcium','absorption interference — space by ≥2 h','caution'],
    ['Iron','Zinc','compete for intestinal absorption','caution'],
    ['Iron','Green tea extract (EGCG)','EGCG chelates iron — take ≥2 h apart','caution'],
    ['Iron','Magnesium','reduces iron absorption — space by ≥2 h','caution'],
    ['Calcium','Magnesium','compete for absorption at high single doses','caution'],
    ['Calcium','Zinc','compete for absorption','caution'],
    ['Zinc','Copper (as glycinate)','long-term zinc depletes copper','caution'],
    ['Zinc','Manganese','compete for absorption','caution'],
    ['Green tea extract (EGCG)','Iron','EGCG chelates iron — take apart','caution'],
    ['Niacin (Vitamin B3)','Niacinamide (nicotinamide)','redundant — pick one form','caution'],
    ['Niacin (Vitamin B3)','Nicotinic acid (Niacin, flush form)','same vitamin in two forms — do not stack','caution'],
    ['Folic acid (synthetic)','Folate (5-MTHF)','redundant — pick one folate form','caution'],
    ['Beta-carotene (standalone supplement)','Vitamin A (retinol, low-dose)','combined can exceed safe vitamin A load','caution'],
    ['DHEA (Dehydroepiandrosterone)','7-Keto DHEA','overlapping precursor load — pick one','caution'],
    ['DHEA (Dehydroepiandrosterone)','Pregnenolone','stacks hormonal precursors','caution'],
    ['DHEA (Dehydroepiandrosterone)','Androstenedione (prohormone)','severe androgenic load — do not stack','avoid'],
    ['Androstenedione (prohormone)','Methyl-1-testosterone (oral steroid)','prohormone stacking — hepatic and cardiac risk','avoid'],
    ['Tribulus terrestris','DHEA (Dehydroepiandrosterone)','compounds androgenic signalling','caution'],
    ['Tongkat ali (Eurycoma longifolia, standardised)','Fadogia agrestis','popular "T-stack" with no safety data together','caution'],
    ['Indole-3-Carbinol (I3C)','DIM (Diindolylmethane)','I3C converts to DIM in the gut — redundant','caution'],
    ['Indole-3-Carbinol (I3C)','Diindolylmethane (DIM)','I3C converts to DIM in the gut — redundant','caution'],
    ['Soy isoflavones','Red clover (Trifolium pratense)','additive phytoestrogen load','caution'],
    ['Soy isoflavones','Pueraria mirifica (Kwao Krua)','additive phytoestrogen load','caution'],
    ['Red clover (Trifolium pratense)','Pueraria mirifica (Kwao Krua)','additive phytoestrogen load','caution'],
    ['Black cohosh (Cimicifuga racemosa)','Dong quai (Angelica sinensis)','overlapping hormonal modulation','caution'],
    ['Melatonin','Valerian root','additive sedation','caution'],
    ['Melatonin','Melatonin (high-dose, nightly)','same molecule — do not double-dose','avoid'],
    ['Melatonin','Melatonin extended-release','same molecule — do not double-dose','avoid'],
    ['Melatonin','Melatonin gummies (high dose 5–10 mg)','same molecule — do not double-dose','avoid'],
    ['Iodine','Kelp (iodine-rich)','iodine stacking — thyroid risk','avoid'],
    ['Iodine','Bladderwrack (Fucus vesiculosus)','iodine stacking — thyroid risk','avoid'],
    ['Iodine','Sea moss (Irish moss)','iodine stacking — thyroid risk','avoid'],
    ['Kelp (iodine-rich)','Bladderwrack (Fucus vesiculosus)','iodine stacking — thyroid risk','avoid'],
    ['Kelp (iodine-rich)','Sea moss (Irish moss)','iodine stacking — thyroid risk','avoid'],
    ['Bladderwrack (Fucus vesiculosus)','Sea moss (Irish moss)','iodine stacking — thyroid risk','avoid'],
    ['Licorice root (high-dose/chronic)','Diuretic supplements (herbal water pills)','potassium loss compounded — cardiac risk','avoid'],
    ['Licorice root (high-dose/chronic)','Potassium citrate','licorice wastes potassium while supplement loads it — monitor','caution'],
    ['Red yeast rice','Niacin (Vitamin B3)','both stress liver lipid pathways','caution'],
    ['Red yeast rice','CoQ10 (Ubiquinol)','needed because red yeast rice depletes CoQ10 — pair, don\'t avoid','caution'],
    ['Magnesium','Magnesium glycinate','redundant — pick one magnesium form','caution'],
    ['Magnesium','Magnesium L-threonate','redundant — pick one magnesium form','caution'],
    ['Magnesium','Magnesium citrate','redundant — pick one magnesium form','caution'],
    ['Magnesium','Magnesium malate','redundant — pick one magnesium form','caution'],
    ['Magnesium','Magnesium taurate','redundant — pick one magnesium form','caution'],
    ['Magnesium','Magnesium orotate','redundant — pick one magnesium form','caution'],
    ['CoQ10 (Ubiquinol)','CoQ10 (ubiquinone, classic form)','redundant — pick one CoQ10 form','caution'],
    ['Omega-3 (EPA/DHA)','Flaxseed oil (ALA omega-3)','redundant omega-3 — prioritise EPA/DHA','caution'],
    ['Omega-3 (EPA/DHA)','Krill oil','overlapping EPA/DHA load','caution'],
    ['Omega-3 (EPA/DHA)','Cod liver oil','overlapping EPA/DHA + vitamin A load','caution'],
    ['Krill oil','Cod liver oil','overlapping omega-3 dose','caution'],
    ['Algal DHA (vegan omega-3)','Omega-3 (EPA/DHA)','overlapping DHA — pick one source','caution'],
    ['Creatine monohydrate','Creatine HCl','same compound, different salt — pick one','caution'],
    ['Whey protein','Casein protein','fine together, but watch total protein load in kidney disease','caution'],
    ['Alpha-Lipoic Acid (ALA)','Biotin (high-dose)','ALA competes with biotin transport — space apart','caution'],
    // ── 2026-04-25 negative-interaction expansion (ss-interactions task) ──
    // Duplicate / overlapping forms — pick one to avoid double-dosing.
    ['Vitamin B12','Methylcobalamin (high-dose neurological)','same vitamin in two forms — pick one','caution'],
    ['Vitamin B12','Hydroxocobalamin','same vitamin in two forms — pick one','caution'],
    ['Vitamin B12','Adenosylcobalamin (dibencozide)','same vitamin in two forms — pick one','caution'],
    ['Vitamin B12','Methyl B12 + Methylfolate combo','overlapping B12 dose — do not double-dose','caution'],
    ['Methylcobalamin (high-dose neurological)','Hydroxocobalamin','duplicate B12 form — pick one','caution'],
    ['Methylcobalamin (high-dose neurological)','Adenosylcobalamin (dibencozide)','duplicate B12 form — pick one','caution'],
    ['Hydroxocobalamin','Adenosylcobalamin (dibencozide)','duplicate B12 form — pick one','caution'],
    ['Folate (5-MTHF)','Methyl B12 + Methylfolate combo','overlapping folate dose — do not double-dose','caution'],
    ['Folate (5-MTHF)','Folinic acid (5-formyl-THF)','redundant folate forms — pick one','caution'],
    ['Folic acid (synthetic)','Folinic acid (5-formyl-THF)','redundant folate forms — pick one','caution'],
    ['Vitamin B6 (P5P)','Pyridoxal 5-phosphate (P5P)','same vitamin form — pick one','caution'],
    ['Vitamin B1 (Thiamine)','Benfotiamine','overlapping thiamine forms — typically pick one','caution'],
    ['Vitamin B1 (Thiamine)','TTFD / Allithiamine (fat-soluble B1)','overlapping thiamine forms — pick one','caution'],
    ['Benfotiamine','TTFD / Allithiamine (fat-soluble B1)','overlapping thiamine forms — pick one','caution'],
    ['Vitamin B2 (Riboflavin low-dose)','Riboflavin (Vitamin B2)','same vitamin form — pick one','caution'],
    ['Pantothenic acid (Vitamin B5)','Calcium pantothenate (Vitamin B5)','same vitamin form — pick one','caution'],
    ['Pantothenic acid (Vitamin B5)','Pantethine','overlapping B5 forms — pick one','caution'],
    ['Calcium pantothenate (Vitamin B5)','Pantethine','overlapping B5 forms — pick one','caution'],
    ['Niacin (Vitamin B3)','Inositol hexanicotinate','overlapping niacin forms — pick one','caution'],
    ['Niacinamide (nicotinamide)','Inositol hexanicotinate','overlapping niacin forms — pick one','caution'],
    ['Biotin (high-dose)','Biotin (low-dose, deficiency)','same vitamin in two forms — pick one','caution'],
    ['B-complex (balanced)','Activated B complex (methylated)','duplicate B-complex products — pick one','caution'],
    ['B-complex (balanced)','Vitamin B12','if B-complex already includes B12, watch total dose','caution'],
    ['B-complex (balanced)','Folate (5-MTHF)','if B-complex already includes folate, watch total dose','caution'],
    ['B-complex (balanced)','Vitamin B6 (P5P)','if B-complex already includes B6, do not exceed 100 mg/day total','caution'],
    ['Activated B complex (methylated)','Vitamin B12','duplicate B12 — already in B-complex','caution'],
    ['Activated B complex (methylated)','Folate (5-MTHF)','duplicate folate — already in B-complex','caution'],
    ['Multivitamins (healthy adults)','B-complex (balanced)','overlapping B vitamins — watch total dose','caution'],
    ['Multivitamins (healthy adults)','Iron','many multivitamins already contain iron — do not stack without testing ferritin','caution'],
    ['Multivitamins (healthy adults)','Vitamin A (retinol, low-dose)','duplicate vitamin A — risk of exceeding 10,000 IU/day','caution'],
    ['Multivitamins (healthy adults)','Beta-carotene (standalone supplement)','overlapping vitamin A activity — risk of exceeding upper limit','caution'],
    // Zinc family (multiple zinc salts)
    ['Zinc','Zinc bisglycinate','redundant — pick one zinc form','caution'],
    ['Zinc','Zinc gluconate','redundant — pick one zinc form','caution'],
    ['Zinc','Zinc picolinate','redundant — pick one zinc form','caution'],
    ['Zinc','Zinc carnosine','redundant — pick one zinc form','caution'],
    ['Zinc bisglycinate','Zinc gluconate','redundant — pick one zinc form','caution'],
    ['Zinc bisglycinate','Zinc picolinate','redundant — pick one zinc form','caution'],
    ['Zinc bisglycinate','Zinc carnosine','redundant — pick one zinc form','caution'],
    ['Zinc gluconate','Zinc picolinate','redundant — pick one zinc form','caution'],
    ['Zinc gluconate','Zinc carnosine','redundant — pick one zinc form','caution'],
    ['Zinc picolinate','Zinc carnosine','redundant — pick one zinc form','caution'],
    ['Zinc bisglycinate','Copper (as glycinate)','long-term zinc depletes copper','caution'],
    ['Zinc gluconate','Copper (as glycinate)','long-term zinc depletes copper','caution'],
    ['Zinc picolinate','Copper (as glycinate)','long-term zinc depletes copper','caution'],
    ['Zinc carnosine','Copper (as glycinate)','long-term zinc depletes copper','caution'],
    // Calcium forms
    ['Calcium','Calcium carbonate/citrate (bone health)','same mineral in two forms — pick one','caution'],
    ['Calcium','Calcium hydroxyapatite (MCHC)','overlapping calcium load — watch total intake','caution'],
    ['Calcium','Coral calcium','overlapping calcium load — watch total intake','caution'],
    ['Calcium','Calcium D-glucarate','overlapping calcium load — watch total intake','caution'],
    ['Calcium','Calcium fructoborate','overlapping calcium load — watch total intake','caution'],
    ['Calcium','Calcium alpha-ketoglutarate (Ca-AKG)','overlapping calcium load — watch total intake','caution'],
    ['Calcium','Calcium pantothenate (Vitamin B5)','adds to total calcium load — watch total intake','caution'],
    ['Calcium','Calcium AEP (2-aminoethylphosphoric acid)','overlapping calcium load — watch total intake','caution'],
    ['Calcium hydroxyapatite (MCHC)','Coral calcium','overlapping calcium load — pick one','caution'],
    ['Calcium hydroxyapatite (MCHC)','Calcium carbonate/citrate (bone health)','overlapping calcium load — pick one','caution'],
    // Choline source overlap (racetam users typically pick one)
    ['Alpha-GPC','Citicoline (CDP-Choline)','overlapping choline source — typically pick one','caution'],
    ['Alpha-GPC','Choline','overlapping choline source — pick one','caution'],
    ['Alpha-GPC','Choline bitartrate','overlapping choline source — pick one','caution'],
    ['Alpha-GPC','Glycerophosphocholine (GPC)','same compound, different label — pick one','avoid'],
    ['Alpha-GPC','Phosphatidylcholine','overlapping choline source — typically pick one','caution'],
    ['Citicoline (CDP-Choline)','Choline','overlapping choline source — pick one','caution'],
    ['Citicoline (CDP-Choline)','Choline bitartrate','overlapping choline source — pick one','caution'],
    ['Choline','Choline bitartrate','same compound — pick one','avoid'],
    ['Choline','Phosphatidylcholine','overlapping choline source — typically pick one','caution'],
    // Estrogen-pathway overlap
    ['DIM (Diindolylmethane)','Diindolylmethane (DIM)','same compound — pick one','avoid'],
    ['DIM (Diindolylmethane)','Calcium D-glucarate','overlapping estrogen-clearance support — typically used together but watch total load','caution'],
    ['Vitex / Chasteberry (Vitex agnus-castus)','Soy isoflavones','overlapping hormonal modulation — discuss with clinician','caution'],
    ['Vitex / Chasteberry (Vitex agnus-castus)','Black cohosh (Cimicifuga racemosa)','overlapping hormonal modulation','caution'],
    ['Vitex / Chasteberry (Vitex agnus-castus)','Maca (Lepidium meyenii)','overlapping hormonal modulation','caution'],
    ['Maca (Lepidium meyenii)','Soy isoflavones','overlapping phytoestrogen / endocrine effects','caution'],
    ['Black cohosh (Cimicifuga racemosa)','Black cohosh high-dose','duplicate herb — pick one','avoid'],
    ['Black cohosh high-dose','Red clover (Trifolium pratense)','overlapping menopausal phytoestrogen load','caution'],
    ['Wild yam (Dioscorea villosa)','DHEA (Dehydroepiandrosterone)','wild yam is marketed as a DHEA precursor — watch hormonal load','caution'],
    // Iodine extras
    ['Iodine','Tiratricol (TRIAC, thyroid hormone analogue)','additive thyroid hormone load — risk of thyrotoxicosis','avoid'],
    ['Iodine','Raw thyroid glandulars','additive thyroid hormone load — risk of thyrotoxicosis','avoid'],
    ['Iodine','Thyroid glandular supplements (desiccated)','additive thyroid hormone load — risk of thyrotoxicosis','avoid'],
    ['Sea moss (Irish moss)','Tiratricol (TRIAC, thyroid hormone analogue)','additive thyroid load','avoid'],
    ['Kelp (iodine-rich)','Tiratricol (TRIAC, thyroid hormone analogue)','additive thyroid load','avoid'],
    ['Bladderwrack (Fucus vesiculosus)','Tiratricol (TRIAC, thyroid hormone analogue)','additive thyroid load','avoid'],
    // Adaptogen stacking — already covered partially via dedicated pairs, but flag the bundled "stack" entry
    ['Adaptogen stack (Ashwagandha + Rhodiola)','Ashwagandha (KSM-66)','already contains ashwagandha — do not double-dose','avoid'],
    ['Adaptogen stack (Ashwagandha + Rhodiola)','Shoden ashwagandha (high-withanolide)','already contains ashwagandha — do not double-dose','avoid'],
    ['Adaptogen stack (Ashwagandha + Rhodiola)','Rhodiola rosea','already contains rhodiola — do not double-dose','avoid'],
    ['Adaptogen stack (Ashwagandha + Rhodiola)','Rhodiola crenulata','already contains rhodiola — do not double-dose','avoid'],
    ['Fenugreek + Ashwagandha stack','Ashwagandha (KSM-66)','already contains ashwagandha — do not double-dose','avoid'],
    ['Fenugreek + Ashwagandha stack','Fenugreek (Trigonella foenum-graecum)','already contains fenugreek — do not double-dose','avoid'],
    ['Fenugreek + Ashwagandha stack','Fenugreek seed extract (Testofen / standardised)','already contains fenugreek — do not double-dose','avoid'],
    ['Andrographis + Echinacea combo','Andrographis paniculata','already contains andrographis — do not double-dose','avoid'],
    ['Andrographis + Echinacea combo','Andrographis (maintenance dose)','already contains andrographis — do not double-dose','avoid'],
    ['Andrographis + Echinacea combo','Echinacea purpurea','already contains echinacea — do not double-dose','avoid'],
    ['Elderberry + Zinc combo','Elderberry (Sambucus nigra)','already contains elderberry — do not double-dose','avoid'],
    ['Elderberry + Zinc combo','Sambucol (elderberry extract, maintenance)','already contains elderberry — do not double-dose','avoid'],
    ['Elderberry + Zinc combo','Zinc','already contains zinc — watch total daily zinc','avoid'],
    ['HMB + Creatine stack','HMB (β-Hydroxy-β-methylbutyrate)','already contains HMB — do not double-dose','avoid'],
    ['HMB + Creatine stack','HMB free acid','already contains HMB — do not double-dose','avoid'],
    ['HMB + Creatine stack','Creatine monohydrate','already contains creatine — do not double-dose','avoid'],
    ['HMB (β-Hydroxy-β-methylbutyrate)','HMB free acid','same compound — pick one','avoid'],
    ['HMB (β-Hydroxy-β-methylbutyrate)','Beta-hydroxy-beta-methylbutyrate free acid (HMB-FA)','same compound — pick one','avoid'],
    ['Collagen + Vitamin C stack','Collagen peptides','already contains collagen — do not double-dose','avoid'],
    ['K2 + D3 combo','Vitamin D3','already contains vitamin D3 — watch total dose','avoid'],
    ['K2 + D3 combo','Vitamin D3 liquid drops','already contains vitamin D3 — watch total dose','avoid'],
    ['K2 + D3 combo','Vitamin K2 (MK-7)','already contains K2 — do not double-dose','avoid'],
    ['NR + Pterostilbene stack (basis-type)','Nicotinamide riboside (NR)','already contains NR — do not double-dose','avoid'],
    ['NR + Pterostilbene stack (basis-type)','Pterostilbene','already contains pterostilbene — do not double-dose','avoid'],
    ['Enzyme CoQ10 + PQQ stack','CoQ10 (Ubiquinol)','already contains CoQ10 — do not double-dose','avoid'],
    ['Enzyme CoQ10 + PQQ stack','CoQ10 (ubiquinone, classic form)','already contains CoQ10 — do not double-dose','avoid'],
    ['Enzyme CoQ10 + PQQ stack','PQQ (Pyrroloquinoline quinone)','already contains PQQ — do not double-dose','avoid'],
    ['Berberine + Ceylon cinnamon combo','Berberine','already contains berberine — do not double-dose','avoid'],
    ['Berberine + Ceylon cinnamon combo','Cinnamon extract (Ceylon)','already contains cinnamon — do not double-dose','avoid'],
    ['Quercetin phytosome + Bromelain','Quercetin','already contains quercetin — do not double-dose','avoid'],
    ['Quercetin phytosome + Bromelain','Bromelain','already contains bromelain — do not double-dose','avoid'],
    ['Pterostilbene + resveratrol combo','Pterostilbene','already contains pterostilbene — do not double-dose','avoid'],
    ['Pterostilbene + resveratrol combo','Resveratrol','already contains resveratrol — do not double-dose','avoid'],
    // Vitamin D forms
    ['Vitamin D3','Vitamin D3 liquid drops','same vitamin in two forms — pick one','caution'],
    ['Vitamin D3','Vitamin D2 (ergocalciferol)','overlapping vitamin D — pick one','caution'],
    ['Vitamin D3 liquid drops','Vitamin D2 (ergocalciferol)','overlapping vitamin D — pick one','caution'],
    // Vitamin K
    ['Vitamin K2 (MK-7)','Vitamin K1 (phylloquinone)','overlapping vitamin K — typically pick K2','caution'],
    ['Vitamin K1 (phylloquinone)','Warfarin','vitamin K antagonises warfarin — keep intake consistent and supervised','avoid'],
    // Vitamin C forms
    ['Vitamin C (megadose)','Vitamin C (liposomal)','overlapping vitamin C dose — watch GI tolerance','caution'],
    // Glucosamine / Chondroitin
    ['Glucosamine / Chondroitin','Glucosamine HCl (standalone)','already contains glucosamine — do not double-dose','avoid'],
    ['Glucosamine / Chondroitin','Chondroitin sulfate (standalone)','already contains chondroitin — do not double-dose','avoid'],
    ['Glucosamine / Chondroitin','N-Acetyl glucosamine','overlapping glucosamine source — typically pick one','caution'],
    ['Hyaluronic acid + Chondroitin stack','Hyaluronic acid (oral)','already contains hyaluronic acid — do not double-dose','avoid'],
    ['Hyaluronic acid + Chondroitin stack','Chondroitin sulfate (standalone)','already contains chondroitin — do not double-dose','avoid'],
    // L-Carnitine forms
    ['L-Carnitine','Acetyl-L-Carnitine (ALCAR)','overlapping carnitine source — typically pick one','caution'],
    ['L-Carnitine','Carnitine tartrate','overlapping carnitine source — typically pick one','caution'],
    ['Acetyl-L-Carnitine (ALCAR)','Carnitine tartrate','overlapping carnitine source — typically pick one','caution'],
    // Inositol forms
    ['Myo-inositol','Inositol myo-form (PCOS/metabolic)','same compound — pick one','avoid'],
    ['Myo-inositol','Inositol (high-dose, psychiatric)','overlapping inositol — watch total dose','caution'],
    // Beta-Alanine forms
    ['Beta-Alanine','Carnosyn beta-alanine (sustained release)','overlapping beta-alanine — pick one','caution'],
    ['Beta-Alanine','L-Carnosine','beta-alanine is the rate-limiting precursor of carnosine — watch overlap','caution'],
    // Boswellia forms
    ['Boswellia serrata','Boswellic acids AKBA (standardised)','overlapping boswellic acids — pick one','caution'],
    // Probiotic strain duplication
    ['Probiotics','Lactobacillus rhamnosus GG','already covered if multi-strain probiotic includes LGG — check label','caution'],
    ['Probiotics','VSL#3 / Visbiome (multi-strain)','overlapping multi-strain probiotic — pick one','caution'],
    ['VSL#3 / Visbiome (multi-strain)','Lactobacillus rhamnosus GG','VSL#3 is multi-strain — check overlap','caution'],
    // Mushroom blends
    ['Mushroom complex (multi-species)',"Lion's mane mushroom",'already contains lion’s mane — do not double-dose','caution'],
    ['Mushroom complex (multi-species)','Reishi (Ganoderma lucidum)','already contains reishi — do not double-dose','caution'],
    ['Mushroom complex (multi-species)','Cordyceps militaris','already contains cordyceps — do not double-dose','caution'],
    ['Mushroom complex (multi-species)','Chaga (Inonotus obliquus)','already contains chaga — do not double-dose','caution'],
    ['Mushroom complex (multi-species)','Turkey tail (Trametes versicolor)','already contains turkey tail — do not double-dose','caution'],
    ['Mushroom complex (multi-species)','Maitake mushroom (Grifola frondosa)','already contains maitake — do not double-dose','caution'],
    ['Mushroom complex (multi-species)','Shiitake extract (lentinan)','already contains shiitake — do not double-dose','caution'],
    // NAD+ precursor overlap
    ['NMN / NAD+ precursors','Nicotinamide riboside (NR)','overlapping NAD+ precursors — pick one','caution'],
    ['NMN / NAD+ precursors','NAD+ (direct oral supplement)','overlapping NAD+ load — pick one','caution'],
    ['Nicotinamide riboside (NR)','NAD+ (direct oral supplement)','overlapping NAD+ load — pick one','caution'],
    // GLA overlap with Borage already in bleed group; Evening primrose oil
    ['Evening primrose oil (EPO)','Borage oil (GLA)','overlapping GLA source — pick one','caution'],
    ['Evening primrose oil (EPO)','Gamma-linolenic acid (GLA)','same fatty acid — pick one','caution'],
    ['Borage oil (GLA)','Gamma-linolenic acid (GLA)','same fatty acid — pick one','caution'],
    // 5-HTP, L-Tryptophan, SAMe, Saffron — flagged in dangerous_pairings vs SSRIs etc. Add cross-pairs:
    ['5-HTP','Tryptophan (L-tryptophan)','both serotonin precursors — additive risk; do not stack','avoid'],
    ['5-HTP','S-Adenosylmethionine (SAMe)','both serotonergic — additive risk','avoid'],
    ['5-HTP','Saffron (Crocus sativus)','both serotonergic — additive risk at high doses','avoid'],
    ['5-HTP',"St. John's Wort",'both serotonergic — risk of serotonin syndrome','avoid'],
    ['Tryptophan (L-tryptophan)',"St. John's Wort",'both serotonergic — risk of serotonin syndrome','avoid'],
    ['Tryptophan (L-tryptophan)','S-Adenosylmethionine (SAMe)','both serotonergic — additive risk','avoid'],
    ['S-Adenosylmethionine (SAMe)',"St. John's Wort",'both serotonergic — risk of serotonin syndrome','avoid'],
    ['Saffron (Crocus sativus)',"St. John's Wort",'both serotonergic — risk of serotonin syndrome at high doses','avoid'],
    // Methylene blue extras
    ['Methylene blue (pharmaceutical grade)','5-HTP','MAOI-like activity stacks with 5-HTP — serotonin syndrome','avoid'],
    ['Methylene blue (pharmaceutical grade)','Tryptophan (L-tryptophan)','MAOI-like activity stacks with tryptophan — serotonin syndrome','avoid'],
    ['Methylene blue (pharmaceutical grade)',"St. John's Wort",'MAOI-like activity + St. John’s Wort — serotonin syndrome','avoid'],
    // Phosphatidylserine vs cholinergics — additive cholinergic
    ['Huperzine A','Alpha-GPC','additive cholinergic activation — start low','caution'],
    ['Huperzine A','Citicoline (CDP-Choline)','additive cholinergic activation — start low','caution'],
    ['Huperzine A','Phosphatidylcholine','additive cholinergic activation — start low','caution'],
    // Vinpocetine — anticoagulant flag
    ['Vinpocetine','Warfarin','vinpocetine has antiplatelet activity — bleeding risk','avoid'],
    // Apple cider vinegar enamel/potassium
    ['Apple cider vinegar (supplement)','Diuretic supplements (herbal water pills)','can compound potassium loss','caution'],
    // Dihydromyricetin — alcohol/sedative
    ['Dihydromyricetin (DHM)','Alcohol','DHM accelerates alcohol metabolism — false sense of sobriety','caution'],
    // Fucoxanthin — already a small entry; cross with thyroid (low evidence)
    ['Fucoxanthin','Iodine','contains trace iodine — watch total iodine','caution'],
    // L-Histidine + zinc/copper competition
    ['L-Histidine','Zinc','histidine chelates zinc and copper — space apart','caution'],
    ['L-Histidine','Copper (as glycinate)','histidine chelates zinc and copper — space apart','caution'],
    // Lithium orotate flags
    ['Lithium orotate (low-dose)','Iodine','low-dose lithium can suppress thyroid — pair with iodine cautiously','caution'],
    ['Lithium orotate (low-dose)','5-HTP','additive serotonergic activity','caution'],
    ['Lithium orotate (low-dose)',"St. John's Wort",'additive serotonergic activity','caution'],
    // Activated charcoal — binds drugs and supplements
    ['Activated charcoal (oral)','Multivitamins (healthy adults)','binds vitamins — space ≥2 h apart from any supplement or medication','caution'],
    ['Activated charcoal (oral)','Probiotics','binds probiotics — space ≥2 h apart','caution'],
    ['Activated charcoal (oral)','Iron','binds iron — space ≥2 h apart','caution'],
    ['Activated charcoal (oral)','Folate (5-MTHF)','binds folate — space ≥2 h apart','caution'],
    ['Activated charcoal (oral)','Vitamin B12','binds B12 — space ≥2 h apart','caution'],
    // Bentonite / diatomaceous / zeolite — also bind nutrients and may carry heavy metals (already in heavy_metal_risk; cross to common minerals)
    ['Bentonite clay (oral)','Iron','clay binds iron — space ≥2 h apart','caution'],
    ['Bentonite clay (oral)','Calcium','clay binds calcium — space ≥2 h apart','caution'],
    ['Bentonite clay (oral)','Multivitamins (healthy adults)','clay binds vitamins/minerals — space ≥2 h apart','caution'],
    ['Diatomaceous earth (food grade)','Iron','clay/silica binds iron — space ≥2 h apart','caution'],
    ['Zeolite (clinoptilolite)','Iron','zeolite binds iron — space ≥2 h apart','caution'],
    ['Zeolite (clinoptilolite)','Multivitamins (healthy adults)','zeolite binds minerals — space ≥2 h apart','caution'],
    // Detox / chelation umbrellas
    ['Detox supplements','Multivitamins (healthy adults)','many detox blends include binders that strip minerals — verify formula','caution'],
    // Saw palmetto + finasteride-type / antiplatelet
    ['Saw palmetto (Serenoa repens)','Pygeum africanum','overlapping prostate herbs — typically pick one','caution'],
    ['Saw palmetto (Serenoa repens)','Stinging nettle root (Urtica dioica)','commonly stacked but evidence for combo is weak','caution'],
    // Spirulina + Chlorella overlap (already in heavy metal group; flag duplicate algae intake)
    ['Spirulina','Chlorella','overlapping algae products — watch heavy-metal load','caution'],
    ['Spirulina','Blue-green algae (AFA)','overlapping algae products — watch heavy-metal load','caution'],
    // Wormwood — neurotoxic/seizure
    ['Wormwood high-dose (Artemisia absinthium)','Caffeine (standardised)','additive CNS stimulation; thujone may lower seizure threshold','caution'],
    // Glutamine — high doses + glutamate concerns
    ['Glutamine (standalone, healthy adults)','L-Glutamine (post-infectious IBS)','same amino acid — pick one','avoid'],
    // Coleus / forskolin + thyroid/BP
    ['Coleus forskohlii (Forskolin)','Tiratricol (TRIAC, thyroid hormone analogue)','additive thyroid stimulation','caution'],
    // Goldenseal contains berberine
    ['Goldenseal (Hydrastis canadensis)','Berberine','goldenseal contains berberine — do not double-dose','avoid'],
    ['Goldenseal (Hydrastis canadensis)','Berberine HCl (sustained release)','goldenseal contains berberine — do not double-dose','avoid'],
    // Taurine forms
    // Citrulline forms
    ['Citrulline (L-citrulline, pure form)','Citrulline malate','same amino acid in two forms — pick one','caution'],
    ['Citrulline (L-citrulline, pure form)','L-Arginine','overlapping nitric-oxide precursors — typically pick one','caution'],
    ['L-Arginine','Citrulline malate','overlapping nitric-oxide precursors — typically pick one','caution'],
    // Liver / Beef organ + iron + vitamin A
    ['Beef organ complex (desiccated)','Iron','organ powders are high in iron — watch total iron and ferritin','caution'],
    ['Beef organ complex (desiccated)','Vitamin A (retinol, low-dose)','organ powders are high in retinol — risk of exceeding upper limit','caution'],
    ['Cod liver oil','Vitamin A (retinol, low-dose)','cod liver oil contains retinol — risk of exceeding upper limit','caution'],
    ['Cod liver oil','Vitamin D3','cod liver oil contains vitamin D3 — watch total dose','caution'],
    ['Cod liver oil','Beta-carotene (standalone supplement)','overlapping vitamin A activity','caution'],
    ['Sea buckthorn oil (full spectrum)','Vitamin A (retinol, low-dose)','sea buckthorn is rich in carotenoids — overlapping vitamin A activity','caution'],
    ['Sea buckthorn oil (full spectrum)','Beta-carotene (standalone supplement)','overlapping carotenoid load','caution'],
    // BCAAs vs leucine
    ['BCAAs (standalone)','L-Leucine (standalone)','BCAAs already contain leucine — do not double-dose','caution'],
    ['BCAAs (standalone)','EAAs (Essential amino acids)','EAAs already contain BCAAs — pick one','avoid'],
    // Tributyrin / butyrate forms
    ['Tributyrin / Butyrate','Butyrate (calcium/magnesium)','overlapping butyrate sources — pick one','caution'],
    // Hidden adulterants
    ['Sibutramine (hidden in supplements)','SSRIs (unspecified)','sibutramine is itself an SNRI — serotonin syndrome with SSRIs','avoid'],
    ['Phenolphthalein (hidden laxative)','Senna leaf (Cassia senna)','additive laxative stimulation — watch electrolyte/dehydration risk','avoid'],
    // Senna / cascara overlap
    ['Senna leaf (Cassia senna)','Cascara sagrada','same class of stimulant laxative — pick one','avoid'],
    ['Senna leaf (Cassia senna)','Aloe vera (oral supplement)','additive stimulant-laxative effect; potassium loss','caution'],
    ['Cascara sagrada','Aloe vera (oral supplement)','additive stimulant-laxative effect; potassium loss','caution'],
    // Pennyroyal / sassafras (Tier 4) — clear avoid lookups
    ['Pennyroyal oil (Mentha pulegium)','Acetaminophen (paracetamol)','combined hepatic stress — fatal liver failure reported','avoid'],
    // Tongkat / Fadogia / Turkesterone (T-stack)
    ['Turkesterone / Ecdysteroids','Tongkat ali (Eurycoma longifolia, standardised)','common gym “T-stack” with no human data on safety together','caution'],
    ['Turkesterone / Ecdysteroids','Fadogia agrestis','common gym “T-stack” with no human data on safety together','caution'],
    // Glycine/NAC pair already in groups; flag GlyNAC product overlap
    ['NAC (N-Acetyl Cysteine)','GlyNAC (Glycine + NAC)','GlyNAC already contains NAC — do not double-dose','avoid'],
    ['Glycine','GlyNAC (Glycine + NAC)','GlyNAC already contains glycine — do not double-dose','avoid'],
    // Glutathione precursor overlap
    ['Glutathione (liposomal)','NAC (N-Acetyl Cysteine)','overlapping glutathione support — pick one','caution'],
    ['Glutathione (liposomal)','Glutathione precursors blend','overlapping glutathione support — pick one','caution'],
    ['Glutathione precursors blend','NAC (N-Acetyl Cysteine)','already contains NAC — do not double-dose','avoid'],
    ['Glutathione precursors blend','Glycine','already contains glycine — do not double-dose','avoid'],
    // SAMe + Methylation cofactor overlap (mild)
    ['S-Adenosylmethionine (SAMe)','Betaine (TMG)','overlapping methyl donors — pick one for primary support','caution'],
    ['S-Adenosylmethionine (SAMe)','Betaine TMG (trimethylglycine)','overlapping methyl donors — pick one for primary support','caution'],
    ['Betaine (TMG)','Betaine TMG (trimethylglycine)','same compound — pick one','avoid'],
    // Pomegranate / olive / hawthorn — hypotensive (handled by group); flag duplicates
    ['Olive leaf extract','Olive polyphenol complex (EVOO)','overlapping olive polyphenols — pick one','caution'],
    ['Olive leaf extract','Hydroxytyrosol (olive extract)','overlapping olive polyphenols — pick one','caution'],
    ['Olive leaf extract','Oleuropein (olive extract)','overlapping olive polyphenols — pick one','caution'],
    // Lion's mane forms
    ["Lion's mane mushroom",'Hericium erinaceus mycelium (Amyloban 3399)','same mushroom in two forms — pick one','caution'],
    // Ashwagandha forms
    ['Ashwagandha (KSM-66)','Shoden ashwagandha (high-withanolide)','same herb in two forms — pick one','avoid'],
    // Bilberry — flag w/ blood thinners by adding to bleed group below; also dose-overlap with eye stack
    // Kava forms
    // Sambucol vs Elderberry
    ['Elderberry (Sambucus nigra)','Sambucol (elderberry extract, maintenance)','same berry in two products — pick one','caution'],
    // Phenylpiracetam stacking
    ['Phenylpiracetam (Phenotropil)','Caffeine (standardised)','additive stimulant load — cardiac risk in sensitive users','caution'],
    ['Phenylpiracetam (Phenotropil)','Aniracetam','overlapping racetam class — choline depletion risk','caution'],
    ['Phenylpiracetam (Phenotropil)','Oxiracetam','overlapping racetam class — choline depletion risk','caution'],
    ['Phenylpiracetam (Phenotropil)','Piracetam','overlapping racetam class — choline depletion risk','caution'],
    // Methyl donors overlap watch (Choline + TMG + Folate methylated + B12 methylated)
    ['Betaine (TMG)','Methyl B12 + Methylfolate combo','large combined methyl-donor load — start low to avoid “overmethylation” in sensitive users','caution'],
    // ── 2026-05-04 Plan A4 timing-conflict expansion ──
    ['Caffeine (standardised)','Iron','tannins/polyphenols block iron absorption — separate by ≥1 h','caution'],
    ['Caffeine (standardised)','Zinc','tannins reduce zinc absorption — separate by ≥1 h','caution'],
    ['Caffeine (standardised)','Melatonin','caffeine half-life 5-7 h blunts melatonin onset — last caffeine 8 h before bed','caution'],
    ['Caffeine (standardised)','Magnesium glycinate','daytime stimulant + evening calming — separate timing','caution'],
    ['Caffeine (standardised)','Ashwagandha (KSM-66)','sympathetic activation cancels ashwagandha calming — separate by ≥4 h','caution'],
    ['Probiotics','Berberine','antimicrobial activity reduces probiotic viability — separate by ≥4 h','caution'],
    ['Probiotics','Oregano oil (Origanum vulgare)','antimicrobial activity reduces probiotic viability — separate by ≥4 h','caution'],
    ['Soy isoflavones','Iodine','soy inhibits thyroid peroxidase — ensure iodine status if high-soy diet','caution'],
    ['Vitamin B6 (P5P)','Pantothenic acid (Vitamin B5)','high-dose isolated B6 outcompetes B5 absorption — use balanced B-complex','caution'],
    ['Niacin (Vitamin B3)','Folate (5-MTHF)','high-dose niacin (>1 g) consumes methyl groups — pair with methyl donors','caution'],
    ['Niacin (Vitamin B3)','Vitamin B12','high-dose niacin depletes methyl pool — pair with B12','caution'],
    ['Vitamin A (retinol, low-dose)','Vitamin D3','mutual antagonism at extreme doses — avoid simultaneous mega-doses','caution'],
    ['Vitamin C (megadose)','Methylcobalamin (high-dose neurological)','mega-dose C may oxidize B12 in vitro — separate by ≥1 h','caution'],
    ['Lutein + Zeaxanthin','Fasted dosing','fat-soluble — absorption 3-5× higher with fat (avoid fasted dosing)','caution'],
    ['Yohimbe bark (Pausinystalia yohimbe)','Caffeine (standardised)','sympathomimetic stack — palpitations, hypertension','avoid'],
    ['Bitter orange (Citrus aurantium)','Caffeine (standardised)','sympathomimetic stack — cardiovascular events','avoid'],
    ['Yohimbe bark (Pausinystalia yohimbe)','Bitter orange (Citrus aurantium)','sympathomimetic stack — pre-workouts banned for this combo','avoid']
  ],
  // Mechanism groups — every member interacts with every other member with the stated reason/severity.
  groups:{
    bleed:{reason:'additive bleeding / anticoagulant effect',severity:'caution',members:[
      'Omega-3 (EPA/DHA)','Omega-3 DHA-dominant','Omega-3 triglyceride form (rTG)','Algal DHA (vegan omega-3)','Algal EPA (standalone)','Algal oil (vegan DHA/EPA)','Cod liver oil','Krill oil','Calamari oil (high-DHA)','Flaxseed oil (ALA omega-3)','Hemp seed oil','Chia seed oil','Sacha inchi oil (Plukenetia volubilis)','Perilla oil','Perilla seed oil','DHA (standalone, algal)','Green-lipped mussel (Perna canaliculus)','Omega-3-6-9 blends','Omega-7 (Palmitoleic acid)','Resolvins / SPMs (Specialised Pro-resolving Mediators)',
      'Ginkgo biloba','Ginkgo biloba EGb 761','Vitamin E (mixed tocopherols)','Tocotrienols (vitamin E fraction)','Tocotrienols (annatto-derived)','Delta-tocotrienol','Gamma-tocopherol',
      'Curcumin (bioavailable form)','Meriva curcumin (phytosome)','Meriva curcumin (phytosome)','Turmeric whole root powder',
      'Ginger (Zingiber officinale)','Feverfew (Tanacetum parthenium)','White willow bark (Salix alba)','Meadowsweet (Filipendula ulmaria)',
      'Aged garlic extract (Kyolic)','Black garlic extract','Nattokinase','Lumbrokinase','Serrapeptase','Wobenzym (systemic enzymes)','Bromelain','Papain',
      'Quercetin','Quercetin phytosome + Bromelain','Resveratrol','Pterostilbene + resveratrol combo','Pterostilbene',
      'Dong quai (Angelica sinensis)','Dong quai (Angelica sinensis)','Red clover (Trifolium pratense)','Red sage / Danshen (Salvia miltiorrhiza)','Dan Shen compound (Salvia miltiorrhiza)',
      'Horse chestnut (Aesculus)','Gotu kola (Centella asiatica)','Centella asiatica (Gotu kola, standardised TTFCA)',
      'NAC (N-Acetyl Cysteine)','GlyNAC (Glycine + NAC)','Glutathione precursors blend','Fucoidan','Pine bark extract (Pycnogenol)','Pycnogenol (pine bark, branded)','Grape seed extract (OPC)',
      'Saw palmetto (Serenoa repens)','Bilberry extract','Boswellia serrata','Boswellic acids AKBA (standardised)','Black seed oil (Nigella sativa)','Nigella sativa standardised (TQ)','Holy basil (Tulsi)','Korean red ginseng (Panax ginseng)','Panax ginseng','American ginseng (Panax quinquefolius)','Korean red ginseng (Panax ginseng)','Cordyceps militaris','Reishi (Ganoderma lucidum)','Bee propolis','Bee pollen','Royal jelly','Vinpocetine','Mastic gum (Pistacia lentiscus)','Maitake mushroom (Grifola frondosa)','Bamboo extract (silica)','Stinging nettle root (Urtica dioica)','Nettle leaf (Urtica dioica leaf)','Borage oil (GLA)','Evening primrose oil (EPO)','Gamma-linolenic acid (GLA)','Squalene','Pomegranate extract (ellagic acid)','Cacao flavanols','Theaflavins (black tea extract)','Epicatechin (dark chocolate flavanol)','Hesperidin','Hesperidin methyl chalcone','Rutin','Diosmin','Naringenin'
    ]},
    serotonin:{reason:'serotonin syndrome risk — do not stack',severity:'avoid',members:[
      '5-HTP','Tryptophan (L-tryptophan)','S-Adenosylmethionine (SAMe)','Saffron (Crocus sativus)','Saffron Affron (standardised extract)','Rhodiola rosea','Rhodiola crenulata','Mucuna pruriens','DLPA (DL-Phenylalanine)','Tianeptine ("gas station heroin")',
      "St. John's Wort",'Methylene blue (pharmaceutical grade)','Sibutramine (hidden in supplements)'
    ]},
    sedation:{reason:'additive CNS sedation — avoid driving / mixing',severity:'caution',members:[
      'Melatonin','Melatonin (0.1-0.5 mg physiological dose)','Melatonin (high-dose, nightly)','Melatonin extended-release','Melatonin gummies (high dose 5–10 mg)',
      'Valerian root','Passionflower (Passiflora incarnata)','Chamomile extract (Matricaria chamomilla)','Lemon balm (Melissa officinalis)','Lavender oil oral (Silexan)','California poppy (Eschscholzia californica)','Skullcap (Scutellaria lateriflora)','Magnolia bark (honokiol + magnolol)','Honokiol (magnolia bark isolate)',
      'Ashwagandha (KSM-66)','Shoden ashwagandha (high-withanolide)','Apigenin','L-Theanine','Glycine','GABA (standalone supplement)','PharmaGABA','Taurine','Taurine',
      'CBD (Cannabidiol)','Cannabigerol (CBG)','Kava (high-dose/extract)','Phenibut','Kratom (Mitragyna speciosa)',
      'Bacopa monnieri','Holy basil (Tulsi)','Reishi (Ganoderma lucidum)','Sage extract (Salvia officinalis)','Hops (Humulus lupulus)','Jujube (Ziziphus jujuba)','Polygala tenuifolia (Yuan Zhi)','Damiana (Turnera diffusa)','Mucuna pruriens','Ashitaba (Angelica keiskei)','Sabroxy (Oroxylum indicum)','Butterbur (Petasites hybridus)','Black cohosh (Cimicifuga racemosa)','Black cohosh high-dose','Phosphatidylserine','Phosphatidylserine','Magnesium glycinate','Magnesium L-threonate','Magnesium taurate','Magnesium glycinate','Adaptogen stack (Ashwagandha + Rhodiola)','Lemon verbena extract'
    ]},
    stimulant:{reason:'stimulant stacking — blood pressure / heart rate risk',severity:'caution',members:[
      'Caffeine (standardised)','Guarana (Paullinia cupana)','Yerba mate (Ilex paraguayensis)','Theacrine (TeaCrine)','Green tea extract (EGCG)',
      'Yohimbe bark (Pausinystalia yohimbe)','Yohimbine HCl','Bitter orange (Citrus aurantium)','Synephrine (Citrus aurantium extract)','Higenamine (norcoclaurine, pre-workout)','Methyl synephrine','Ephedra analogues (synephrine)','Ma huang (raw Ephedra herb)','DMAA/DMHA novel stimulant pre-workouts','1,3-DMBA (dimethylbutylamine)','Khat (Catha edulis)','Khat extract (Catha edulis)',
      'Phenylpiracetam (Phenotropil)','Semax (synthetic ACTH analogue)','Nootropic peptide selank (synthetic)','Sibutramine (hidden in supplements)','Clenbuterol (weight loss/muscle)','2,4-Dinitrophenol (DNP)','DNP (2,4-Dinitrophenol)',
      'Rhodiola rosea','Rhodiola crenulata','Eleuthero (Eleutherococcus senticosus)','Korean red ginseng (Panax ginseng)','Panax ginseng','Korean red ginseng (Panax ginseng)','American ginseng (Panax quinquefolius)','Cordyceps militaris','Schisandra (Schisandra chinensis)'
    ]},
    hepatotoxic:{reason:'compounded hepatotoxicity risk — monitor ALT/AST',severity:'avoid',members:[
      'Kava (high-dose/extract)','Green tea extract (EGCG)','Usnic acid (weight loss)','Comfrey (Symphytum officinale, oral)','Comfrey root tea (internal)','Coltsfoot (Tussilago farfara)','Borage oil (GLA)','Chaparral (Larrea tridentata)','Germander (Teucrium chamaedrys)','Black cohosh high-dose','Pyrrolizidine alkaloid herbs (comfrey/borage/coltsfoot)','Niacin (Vitamin B3)','Nicotinic acid (Niacin, flush form)','Red yeast rice','Greater celandine (Chelidonium majus)','Fo-Ti (Polygonum multiflorum / He Shou Wu)','Fo-Ti (Polygonum multiflorum / He Shou Wu)','Japanese knotweed (Reynoutria japonica)','Japanese knotweed (Reynoutria japonica)','Aristolochic acid (in some herbal products)','Thunder god vine (Tripterygium wilfordii)',
      'Pennyroyal oil (Mentha pulegium)','Sassafras oil','Calamus root (Acorus calamus)','Garcinia cambogia (HCA)','Hydrazine sulfate','Korean mistletoe (Viscum album)','Ashwagandha (KSM-66)','Shoden ashwagandha (high-withanolide)','Turmeric whole root powder','Curcumin (bioavailable form)','Turkesterone / Ecdysteroids','SARMs (Selective Androgen Receptor Modulators)','Andarine (S-4, SARM)','Ostarine (MK-2866/Enobosarm, SARM)','Methyl-1-testosterone (oral steroid)','Androstenedione (prohormone)','DHEA (Dehydroepiandrosterone)','Black cohosh (Cimicifuga racemosa)','Aloe vera (oral supplement)','Senna leaf (Cassia senna)','Cascara sagrada','Tung oil tree extract (Vernicia fordii)','Camphor oil (oral)','Oil of wintergreen (oral)'
    ]},
    hypoglycemic:{reason:'additive glucose-lowering — hypoglycaemia risk',severity:'caution',members:[
      'Berberine','Berberine HCl (sustained release)','Dihydroberberine (DHB)','Berberine + Ceylon cinnamon combo','Berberine-containing Coptis (Huang Lian)','Barberry (Berberis vulgaris)','Berberis aristata (Indian barberry)',
      'Gymnema sylvestre','Bitter melon (Momordica charantia)','Banaba leaf (corosolic acid)','Fenugreek (Trigonella foenum-graecum)','Fenugreek seed extract (Testofen / standardised)','Cinnamon extract (Ceylon)','Chromium picolinate','Chromium nicotinate (polynicotinate)','Alpha-Lipoic Acid (ALA)','R-Alpha lipoic acid','White mulberry leaf (Morus alba)','Salacia reticulata','Pterocarpus marsupium (Vijaysar)','Myo-inositol','D-Chiro Inositol','Inositol myo-form (PCOS/metabolic)',
      'Apple cider vinegar (supplement)','Holy basil (Tulsi)','Goldenseal (Hydrastis canadensis)','Maitake mushroom (Grifola frondosa)','Aloe vera (oral supplement)','Goji berry (Lycium barbarum)','Goji berry (Lycium barbarum)','5-ALA (5-aminolevulinic acid)','Bergamot citrus polyphenol extract','Nopal cactus / Prickly pear (Opuntia ficus-indica)','Ecklonia cava (brown seaweed)','Damiana (Turnera diffusa)','Chromium GTF (brewer\'s yeast form)','Vanadium','Olive leaf extract','Oat beta-glucan (cholesterol)','Glucomannan (konjac root)','White kidney bean extract'
    ]},
    hypotensive:{reason:'additive blood-pressure lowering — monitor BP',severity:'caution',members:[
      'CoQ10 (Ubiquinol)','CoQ10 (ubiquinone, classic form)','Hawthorn berry (Crataegus)','Olive leaf extract','Olive polyphenol complex (EVOO)','Hydroxytyrosol (olive extract)','Oleuropein (olive extract)','Taurine','Taurine','Dietary Nitrate / Beetroot','Magnesium taurate','Arjuna bark (Terminalia arjuna)','Terminalia arjuna (Arjuna standardised extract)','L-Arginine','Citrulline (L-citrulline, pure form)','Citrulline malate','Aged garlic extract (Kyolic)','Pine bark extract (Pycnogenol)',
      'MitoQ','Pomegranate extract (ellagic acid)','Reishi (Ganoderma lucidum)','Holy basil (Tulsi)','Cacao flavanols','Theaflavins (black tea extract)','Hibiscus (Hibiscus sabdariffa)','Magnesium','Magnesium glycinate','Magnesium L-threonate','Magnesium glycinate','Magnesium citrate','Magnesium chloride (topical)','Quercetin','Quercetin phytosome + Bromelain','Resveratrol','Pterostilbene','Bergamot citrus polyphenol extract'
    ]},
    seizure_lowering:{reason:'may lower seizure threshold together',severity:'caution',members:[
      'Ginkgo biloba','Ginkgo biloba EGb 761','Evening primrose oil (EPO)','Borage oil (GLA)','Huperzine A','Caffeine (standardised)','Wormwood high-dose (Artemisia absinthium)','Sage extract (Salvia officinalis)','Rosemary extract (carnosic acid)','Camphor oil (oral)','Phenibut','Kratom (Mitragyna speciosa)','Phenylpiracetam (Phenotropil)'
    ]},
    nephrotoxic_minerals:{reason:'renal stress when stacked — space doses and hydrate',severity:'caution',members:[
      'Vitamin C (megadose)','Calcium','Calcium carbonate/citrate (bone health)','Calcium hydroxyapatite (MCHC)','Coral calcium','Calcium D-glucarate','Calcium fructoborate','Calcium alpha-ketoglutarate (Ca-AKG)','Calcium pantothenate (Vitamin B5)','D-Mannose','Cranberry extract','Cranberry PAC (A-type proanthocyanidins)','Uva ursi (Arctostaphylos uva-ursi)','Horsetail (Equisetum)','Phosphoric acid (urinary)','Strontium (strontium citrate)','Vanadium','Boron','Boron glycinate','Borax (boron supplement form)'
    ]},
    heavy_metal_risk:{reason:'products overlap on lead / arsenic / mercury contamination — avoid stacking',severity:'avoid',members:[
      'Ayurvedic rasayana blends','Shilajit (Mumie)','Colloidal silver','Colloidal gold','Colloidal minerals','Silver protein (mild silver protein)','Sea moss (Irish moss)','Kelp (iodine-rich)','Bladderwrack (Fucus vesiculosus)','Spirulina','Chlorella','Phycocyanin (spirulina blue pigment)','Blue-green algae (AFA)','Beef organ complex (desiccated)','Bentonite clay (oral)','Diatomaceous earth (food grade)','Zeolite (clinoptilolite)','Bone broth protein','Cesium chloride (alkaline therapy)','Cesium chloride (alkaline therapy)','Calomel (mercurous chloride)','Miracle Mineral Supplement (MMS / chlorine dioxide)','Sodium chlorite (MMS/Miracle Mineral Supplement)','Aristolochic acid (in some herbal products)'
    ]},
    // ── 2026-04-25: new mechanism groups (negative-interaction expansion) ──
    thyroid_modulator:{reason:'compounds thyroid hormone effect — risk of hyper/hypothyroid swings',severity:'caution',members:[
      'Iodine','Kelp (iodine-rich)','Bladderwrack (Fucus vesiculosus)','Sea moss (Irish moss)','Tiratricol (TRIAC, thyroid hormone analogue)','Raw thyroid glandulars','Thyroid glandular supplements (desiccated)','Selenium','Ashwagandha (KSM-66)','Shoden ashwagandha (high-withanolide)','Guggul (Commiphora mukul)','Coleus forskohlii (Forskolin)','Lithium orotate (low-dose)','Fucoxanthin'
    ]},
    potassium_loss:{reason:'compounded potassium loss / electrolyte disturbance — risk of arrhythmia',severity:'caution',members:[
      'Licorice root (high-dose/chronic)','Licorice root (high-dose/chronic)','Diuretic supplements (herbal water pills)','Senna leaf (Cassia senna)','Cascara sagrada','Aloe vera (oral supplement)','Phenolphthalein (hidden laxative)','Dandelion root (Taraxacum officinale)','Horsetail (Equisetum)','Uva ursi (Arctostaphylos uva-ursi)','Apple cider vinegar (supplement)','Hibiscus (Hibiscus sabdariffa)','Goldenseal (Hydrastis canadensis)'
    ]},
    vitamin_a_overlap:{reason:'overlapping retinol / carotenoid load — risk of exceeding upper limit',severity:'caution',members:[
      'Vitamin A (retinol, low-dose)','Beta-carotene (standalone supplement)','Mixed carotenoids','Cod liver oil','Sea buckthorn oil (full spectrum)','Beef organ complex (desiccated)','Astaxanthin','Lutein + Zeaxanthin','Lutein (standalone)','Zeaxanthin (standalone)','Lycopene','High-dose fat-soluble vitamins (A, E)','Multivitamins (healthy adults)'
    ]},
    estrogen_modulator:{reason:'overlapping estrogen-pathway modulation — may interfere with endocrine balance or HRT',severity:'caution',members:[
      'Soy isoflavones','Red clover (Trifolium pratense)','Pueraria mirifica (Kwao Krua)','Black cohosh (Cimicifuga racemosa)','Black cohosh high-dose','Dong quai (Angelica sinensis)','Dong quai (Angelica sinensis)','Vitex / Chasteberry (Vitex agnus-castus)','Vitex / Chasteberry (Vitex agnus-castus)','Maca (Lepidium meyenii)','Hops (Humulus lupulus)','DIM (Diindolylmethane)','Diindolylmethane (DIM)','Indole-3-Carbinol (I3C)','Indole-3-Carbinol (I3C)','Calcium D-glucarate','Wild yam (Dioscorea villosa)','Sage extract (Salvia officinalis)','White peony (Paeonia lactiflora)','Shatavari (Asparagus racemosus)','Kudzu (Pueraria lobata)'
    ]},
    immune_stimulant:{reason:'compounded immune activation — counteracts immunosuppressants; flare risk in autoimmune disease',severity:'caution',members:[
      'Echinacea purpurea','Astragalus (Astragalus membranaceus)','Astragalus (Astragalus membranaceus)','Astragaloside IV (isolated)','Cycloastragenol (TA-65)',"Cat's claw (Uncaria tomentosa)",'Andrographis paniculata','Andrographis (maintenance dose)','Andrographis + Echinacea combo','Elderberry (Sambucus nigra)','Sambucol (elderberry extract, maintenance)','Reishi (Ganoderma lucidum)','Cordyceps militaris','Maitake mushroom (Grifola frondosa)','Shiitake extract (lentinan)','Turkey tail (Trametes versicolor)','Coriolus versicolor PSP/PSK (turkey tail polysaccharide)','Chaga (Inonotus obliquus)','Mushroom complex (multi-species)','Beta-glucan (1,3/1,6)','Saccharomyces cerevisiae beta-glucan','Korean mistletoe (Viscum album)','Larch arabinogalactan','Pelargonium sidoides (Umckaloabo)','Spirulina','Phycocyanin (spirulina blue pigment)','Lactoferrin','Colostrum (bovine)','AHCC (active hexose correlated compound)','Agaricus blazei (Royal Sun mushroom)'
    ]},
    androgenic:{reason:'overlapping androgenic / hormonal-precursor load — endocrine and hepatic risk',severity:'caution',members:[
      'DHEA (Dehydroepiandrosterone)','7-Keto DHEA','DHEA topical cream','Pregnenolone','Androstenedione (prohormone)','Androsterone','Methyl-1-testosterone (oral steroid)','Tongkat ali (Eurycoma longifolia, standardised)','Tongkat ali (Eurycoma longifolia, standardised)','Fadogia agrestis','Tribulus terrestris','Turkesterone / Ecdysteroids','Fenugreek seed extract (Testofen / standardised)','Pine pollen extract','Horny goat weed (Epimedium)','Icariin (Epimedium extract)','Cistanche tubulosa (Rou Cong Rong)','Cistanche deserticola','Maca (Lepidium meyenii)','SARMs (Selective Androgen Receptor Modulators)','Andarine (S-4, SARM)','Ostarine (MK-2866/Enobosarm, SARM)','Ashwagandha (KSM-66)','Shoden ashwagandha (high-withanolide)','D-Aspartic acid'
    ]}
  }
};
/* ──────────────────────────────────────────────────────────────────────────
   Phase 2 / Item #2 — DRUG_INTERACTIONS
   Drug↔supplement interactions parallel to SUPP_INTERACTIONS. Three layers:

   1. drug_groups: drug-class definitions (SSRIs, statins, anticoagulants…). Each
      class maps to a supp_group key from SUPP_INTERACTIONS.groups, so adding any
      member of a supp_group automatically flags it against every member of the
      drug class. This keeps coverage scaling without explicit per-pair rows.

   2. drugs: ~50 of the most-prescribed drugs in the US, each mapped to a class.
      Generic + common brand names. Lets users enter "atorvastatin" or "Lipitor"
      and have it resolve to the statin class.

   3. pairs: drug-specific overrides where the class-level rule isn't sharp enough.
      e.g. warfarin × vitamin K2 needs an explicit "avoid" severity even though
      the broader anticoagulant×bleed interaction is just "caution".

   Backward compat: the existing MEDS constant in data.js is preserved for the
   chip-style class picker in My Profile. DRUG_INTERACTIONS adds drug-level
   granularity on top.
   See docs/drug-interactions-policy.md for the policy and rationale. */
const DRUG_INTERACTIONS={
  drug_groups:{
    anticoagulant:{label:'Anticoagulants / blood thinners',severity:'avoid',supp_group:'bleed',mechanism:'additive bleeding / clotting interference',disclaimer:'Consult your anticoagulation clinic before any supplement change.'},
    antiplatelet:{label:'Antiplatelets (aspirin, clopidogrel)',severity:'caution',supp_group:'bleed',mechanism:'additive antiplatelet effect — bruising / bleeding risk'},
    ssri:{label:'SSRIs / SNRIs (antidepressants)',severity:'avoid',supp_group:'serotonin',mechanism:'serotonin syndrome risk — combined serotonergic load'},
    maoi:{label:'MAOIs',severity:'avoid',supp_group:'serotonin',mechanism:'severe serotonergic / hypertensive crisis risk'},
    tricyclic:{label:'Tricyclic antidepressants',severity:'caution',supp_group:'serotonin',mechanism:'additive serotonergic and anticholinergic effects'},
    statin:{label:'Statins (cholesterol)',severity:'caution',supp_group:'hepatotoxic',mechanism:'additive hepatic load — monitor liver enzymes'},
    metformin:{label:'Metformin',severity:'caution',supp_group:'hypoglycemic',mechanism:'additive glucose-lowering — hypoglycemia risk'},
    sulfonylurea:{label:'Sulfonylureas (glipizide, glyburide)',severity:'caution',supp_group:'hypoglycemic',mechanism:'additive hypoglycemia risk — narrower therapeutic window'},
    insulin:{label:'Insulin',severity:'caution',supp_group:'hypoglycemic',mechanism:'additive glucose-lowering — risk of severe hypoglycemia'},
    sglt2:{label:'SGLT2 inhibitors (empagliflozin, dapagliflozin)',severity:'caution',supp_group:'hypoglycemic',mechanism:'additive glucose-lowering plus dehydration risk'},
    glp1:{label:'GLP-1 agonists (semaglutide, liraglutide)',severity:'caution',supp_group:'hypoglycemic',mechanism:'additive glucose-lowering and gastric emptying delays — affects supplement absorption'},
    levothyroxine:{label:'Levothyroxine',severity:'caution',supp_group:'thyroid_modulator',mechanism:'absorption interference with minerals and altered thyroid load with iodine/adaptogens',disclaimer:'Take levothyroxine ≥4 hours apart from any mineral supplement.'},
    ppi:{label:'PPIs (omeprazole, esomeprazole)',severity:'caution',supp_group:null,mechanism:'long-term PPIs deplete magnesium and B12 — supplementation often indicated'},
    h2_blocker:{label:'H2 blockers (famotidine, ranitidine)',severity:'caution',supp_group:null,mechanism:'reduce gastric acid — affects mineral and B12 absorption'},
    bp_med:{label:'Blood-pressure medication',severity:'caution',supp_group:'hypotensive',mechanism:'additive hypotension risk'},
    ace_arb:{label:'ACE inhibitors / ARBs',severity:'caution',supp_group:'potassium_loss',mechanism:'potassium handling — risk of hyperkalemia with supplemental potassium'},
    diuretic:{label:'Diuretics (furosemide, HCTZ)',severity:'caution',supp_group:'potassium_loss',mechanism:'electrolyte loss — potassium and magnesium often depleted'},
    nsaid:{label:'NSAIDs (ibuprofen, naproxen)',severity:'caution',supp_group:'bleed',mechanism:'additive bleeding risk; long-term NSAIDs deplete gut lining'},
    benzo:{label:'Benzodiazepines (alprazolam, lorazepam)',severity:'caution',supp_group:'sedation',mechanism:'additive CNS depression'},
    z_drug:{label:'Non-benzo sleep aids (zolpidem, eszopiclone)',severity:'caution',supp_group:'sedation',mechanism:'additive CNS depression'},
    opioid:{label:'Opioids',severity:'avoid',supp_group:'sedation',mechanism:'severe additive CNS and respiratory depression'},
    antibiotic:{label:'Antibiotics',severity:'caution',supp_group:null,mechanism:'mineral chelation interferes with antibiotic absorption — space ≥2 h; probiotics often beneficial during/after course'},
    chemo:{label:'Chemotherapy',severity:'avoid',supp_group:null,mechanism:'antioxidants may interfere with chemo efficacy — clear all supplements with oncology team',disclaimer:'No supplement changes without oncology approval.'},
    immuno:{label:'Immunosuppressants',severity:'avoid',supp_group:'immune_stimulant',mechanism:'immune-stimulant supplements counteract immunosuppressive therapy'},
    cortico:{label:'Corticosteroids (prednisone)',severity:'caution',supp_group:null,mechanism:'long-term steroids deplete calcium, vitamin D, and zinc — supplementation indicated'},
    seizure:{label:'Anti-seizure medications',severity:'caution',supp_group:'seizure_lowering',mechanism:'lowered seizure threshold; some anti-epileptics deplete folate and vitamin D'},
    lithium:{label:'Lithium',severity:'caution',supp_group:'thyroid_modulator',mechanism:'iodine, NSAIDs and certain herbs alter lithium levels and thyroid function'},
    ocp:{label:'Oral contraceptive pill',severity:'caution',supp_group:null,mechanism:"St. John's Wort and CYP3A4 inducers reduce OCP efficacy — contraception failure risk"},
    antifungal:{label:'Azole antifungals',severity:'caution',supp_group:'hepatotoxic',mechanism:'CYP-mediated drug interactions and additive hepatic load'},
    antiretroviral:{label:'HIV antiretrovirals',severity:'avoid',supp_group:null,mechanism:"St. John's Wort and CYP inducers can drop antiretroviral levels — virologic failure risk"},
    digoxin:{label:'Digoxin',severity:'avoid',supp_group:null,mechanism:'narrow therapeutic window — many supplements (St John\'s Wort, calcium, magnesium, fiber) shift levels'},
    mood_stabilizer:{label:'Mood stabilizers (lithium, valproate, lamotrigine, carbamazepine)',severity:'caution',supp_group:null,mechanism:'narrow therapeutic indices, CYP3A4 induction (carbamazepine), folate/B12 cycle disruption (valproate)'},
    gabapentinoid:{label:'Gabapentinoids (gabapentin, pregabalin)',severity:'caution',supp_group:'sedation',mechanism:'CNS depressant additive risk; renally cleared'},
    biologics_tnf:{label:'TNF-α inhibitors (adalimumab, infliximab, etanercept)',severity:'avoid',supp_group:'immune_stimulant',mechanism:'immune-stimulant herbs may oppose efficacy or trigger flares'},
    jak_inhibitor:{label:'JAK inhibitors (tofacitinib, baricitinib, upadacitinib)',severity:'avoid',supp_group:'immune_stimulant',mechanism:'CYP3A4 substrates + selective immune suppression — immune-stimulants oppose efficacy'},
    il_inhibitor:{label:'IL-17/23 inhibitors (secukinumab, ustekinumab, risankizumab)',severity:'avoid',supp_group:'immune_stimulant',mechanism:'selective immunosuppression — immune-stimulant herbs may oppose efficacy'},
    immune_oncology:{label:'Checkpoint inhibitors (pembrolizumab, nivolumab, ipilimumab)',severity:'avoid',supp_group:'immune_stimulant',mechanism:'immune-stimulants can trigger life-threatening immune-related adverse events; antioxidants may blunt anti-tumor effect',disclaimer:'DISCUSS ALL supplements with oncologist.'},
    anti_cgrp:{label:'Anti-CGRP migraine drugs (erenumab, fremanezumab, atogepant)',severity:'caution',supp_group:null,mechanism:'generally well tolerated; additive prophylaxis with riboflavin/Mg/CoQ10'},
    denosumab:{label:'Denosumab (Prolia, Xgeva)',severity:'caution',supp_group:null,mechanism:'REQUIRES adequate calcium + vitamin D status to avoid severe hypocalcemia'},
    pcsk9_inhibitor:{label:'PCSK9 inhibitors (alirocumab, evolocumab)',severity:'caution',supp_group:null,mechanism:'minimal supplement interaction; often used with statins'},
    mineralocorticoid_antag:{label:'Mineralocorticoid antagonists (spironolactone, eplerenone)',severity:'caution',supp_group:'potassium_loss',mechanism:'K-sparing — supplemental K+ raises hyperkalemia risk; anti-androgenic effect compounded by saw palmetto'},
    anti_androgen:{label:'Anti-androgens (bicalutamide, enzalutamide, abiraterone)',severity:'avoid',supp_group:null,mechanism:'androgen-supporting herbs (Tribulus, Tongkat ali, DHEA, fenugreek, saw palmetto) undermine prostate cancer therapy'},
    anti_arrhythmic_other:{label:'Antiarrhythmics (amiodarone, sotalol, dronedarone, flecainide)',severity:'avoid',supp_group:null,mechanism:'narrow therapeutic index, QT prolongation; CYP3A4-inducer supplements reduce levels'},
    heparin_lmwh:{label:'Heparin / LMWH (heparin, enoxaparin, dalteparin, fondaparinux)',severity:'avoid',supp_group:'bleed',mechanism:'bleeding additive — same supplement profile as warfarin/DOAC for antiplatelet supps'},
    atypical_antidep:{label:'Atypical antidepressants (mirtazapine, vortioxetine, vilazodone)',severity:'avoid',supp_group:'serotonin',mechanism:'serotonergic activity — serotonin syndrome risk with 5-HTP, tryptophan, SAM-e, SJW'},
    buspirone:{label:'Buspirone (BuSpar)',severity:'caution',supp_group:'serotonin',mechanism:'5HT1A partial agonist; CYP3A4 substrate'},
    bisphosphonate:{label:'Bisphosphonates (alendronate, risedronate, zoledronic acid)',severity:'caution',supp_group:null,mechanism:'oral bisphosphonates have <1% bioavailability — ANY mineral or food blocks absorption',disclaimer:'Take with plain water first thing AM; no food/supplements for 30-60 min.'},
    thyroid_suppressant:{label:'Antithyroid drugs (methimazole, propylthiouracil)',severity:'caution',supp_group:null,mechanism:'iodine and biotin interfere; selenium supportive'}
  },
  drugs:{
    // Cardiovascular — statins
    'atorvastatin':{label:'Atorvastatin',class:'statin',brand:['Lipitor']},
    'simvastatin':{label:'Simvastatin',class:'statin',brand:['Zocor']},
    'rosuvastatin':{label:'Rosuvastatin',class:'statin',brand:['Crestor']},
    'pravastatin':{label:'Pravastatin',class:'statin',brand:['Pravachol']},
    'lovastatin':{label:'Lovastatin',class:'statin',brand:['Mevacor']},
    // Cardiovascular — BP
    'lisinopril':{label:'Lisinopril',class:'ace_arb',brand:['Prinivil','Zestril']},
    'enalapril':{label:'Enalapril',class:'ace_arb',brand:['Vasotec']},
    'losartan':{label:'Losartan',class:'ace_arb',brand:['Cozaar']},
    'valsartan':{label:'Valsartan',class:'ace_arb',brand:['Diovan']},
    'amlodipine':{label:'Amlodipine',class:'bp_med',brand:['Norvasc']},
    'metoprolol':{label:'Metoprolol',class:'bp_med',brand:['Lopressor','Toprol XL']},
    'carvedilol':{label:'Carvedilol',class:'bp_med',brand:['Coreg']},
    'hydrochlorothiazide':{label:'Hydrochlorothiazide (HCTZ)',class:'diuretic',brand:['Microzide']},
    'furosemide':{label:'Furosemide',class:'diuretic',brand:['Lasix']},
    // Anticoagulants
    'warfarin':{label:'Warfarin',class:'anticoagulant',brand:['Coumadin','Jantoven']},
    'apixaban':{label:'Apixaban',class:'anticoagulant',brand:['Eliquis']},
    'rivaroxaban':{label:'Rivaroxaban',class:'anticoagulant',brand:['Xarelto']},
    'dabigatran':{label:'Dabigatran',class:'anticoagulant',brand:['Pradaxa']},
    'aspirin':{label:'Aspirin (low-dose, cardiac)',class:'antiplatelet'},
    'clopidogrel':{label:'Clopidogrel',class:'antiplatelet',brand:['Plavix']},
    // Diabetes
    'metformin':{label:'Metformin',class:'metformin',brand:['Glucophage']},
    'glipizide':{label:'Glipizide',class:'sulfonylurea',brand:['Glucotrol']},
    'glyburide':{label:'Glyburide',class:'sulfonylurea',brand:['DiaBeta','Glynase']},
    'insulin':{label:'Insulin (any form)',class:'insulin'},
    'empagliflozin':{label:'Empagliflozin',class:'sglt2',brand:['Jardiance']},
    'dapagliflozin':{label:'Dapagliflozin',class:'sglt2',brand:['Farxiga']},
    'semaglutide':{label:'Semaglutide',class:'glp1',brand:['Ozempic','Wegovy','Rybelsus']},
    'liraglutide':{label:'Liraglutide',class:'glp1',brand:['Victoza','Saxenda']},
    'tirzepatide':{label:'Tirzepatide',class:'glp1',brand:['Mounjaro','Zepbound']},
    // Thyroid
    'levothyroxine':{label:'Levothyroxine',class:'levothyroxine',brand:['Synthroid','Levoxyl','Tirosint']},
    // GI
    'omeprazole':{label:'Omeprazole',class:'ppi',brand:['Prilosec']},
    'esomeprazole':{label:'Esomeprazole',class:'ppi',brand:['Nexium']},
    'pantoprazole':{label:'Pantoprazole',class:'ppi',brand:['Protonix']},
    'lansoprazole':{label:'Lansoprazole',class:'ppi',brand:['Prevacid']},
    'famotidine':{label:'Famotidine',class:'h2_blocker',brand:['Pepcid']},
    // Mental health
    'sertraline':{label:'Sertraline',class:'ssri',brand:['Zoloft']},
    'fluoxetine':{label:'Fluoxetine',class:'ssri',brand:['Prozac']},
    'citalopram':{label:'Citalopram',class:'ssri',brand:['Celexa']},
    'escitalopram':{label:'Escitalopram',class:'ssri',brand:['Lexapro']},
    'paroxetine':{label:'Paroxetine',class:'ssri',brand:['Paxil']},
    'venlafaxine':{label:'Venlafaxine',class:'ssri',brand:['Effexor']},
    'duloxetine':{label:'Duloxetine',class:'ssri',brand:['Cymbalta']},
    'bupropion':{label:'Bupropion',class:'tricyclic',brand:['Wellbutrin']},
    'amitriptyline':{label:'Amitriptyline',class:'tricyclic',brand:['Elavil']},
    'trazodone':{label:'Trazodone',class:'tricyclic'},
    // Sleep / anxiety
    'alprazolam':{label:'Alprazolam',class:'benzo',brand:['Xanax']},
    'lorazepam':{label:'Lorazepam',class:'benzo',brand:['Ativan']},
    'clonazepam':{label:'Clonazepam',class:'benzo',brand:['Klonopin']},
    'zolpidem':{label:'Zolpidem',class:'z_drug',brand:['Ambien']},
    'eszopiclone':{label:'Eszopiclone',class:'z_drug',brand:['Lunesta']},
    // Pain
    'ibuprofen':{label:'Ibuprofen',class:'nsaid',brand:['Advil','Motrin']},
    'naproxen':{label:'Naproxen',class:'nsaid',brand:['Aleve','Naprosyn']},
    'tramadol':{label:'Tramadol',class:'opioid',brand:['Ultram']},
    'oxycodone':{label:'Oxycodone',class:'opioid',brand:['OxyContin']},
    'gabapentin':{label:'Gabapentin',class:'seizure',brand:['Neurontin']},
    // Antibiotics / antifungals
    'amoxicillin':{label:'Amoxicillin',class:'antibiotic'},
    'azithromycin':{label:'Azithromycin',class:'antibiotic',brand:['Zithromax','Z-Pak']},
    'ciprofloxacin':{label:'Ciprofloxacin',class:'antibiotic',brand:['Cipro']},
    'doxycycline':{label:'Doxycycline',class:'antibiotic'},
    'fluconazole':{label:'Fluconazole',class:'antifungal',brand:['Diflucan']},
    'ketoconazole':{label:'Ketoconazole',class:'antifungal'},
    // Hormonal / steroids
    'prednisone':{label:'Prednisone',class:'cortico'},
    'levonorgestrel':{label:'Oral contraceptive (combined)',class:'ocp'},
    // Other
    'lithium':{label:'Lithium',class:'lithium'},
    'digoxin':{label:'Digoxin',class:'digoxin'},
    'phenytoin':{label:'Phenytoin',class:'seizure',brand:['Dilantin']},
    'valproate':{label:'Valproate',class:'seizure',brand:['Depakote']},
    'cyclosporine':{label:'Cyclosporine',class:'immuno'},
    'tacrolimus':{label:'Tacrolimus',class:'immuno',brand:['Prograf']},
    'pitavastatin':{label:'Pitavastatin',class:'statin',brand:['Livalo','Zypitamag']},
    'ramipril':{label:'Ramipril',class:'ace_arb',brand:['Altace']},
    'benazepril':{label:'Benazepril',class:'ace_arb',brand:['Lotensin']},
    'candesartan':{label:'Candesartan',class:'ace_arb',brand:['Atacand']},
    'telmisartan':{label:'Telmisartan',class:'ace_arb',brand:['Micardis']},
    'olmesartan':{label:'Olmesartan',class:'ace_arb',brand:['Benicar']},
    'irbesartan':{label:'Irbesartan',class:'ace_arb',brand:['Avapro']},
    'atenolol':{label:'Atenolol',class:'bp_med',brand:['Tenormin']},
    'propranolol':{label:'Propranolol',class:'bp_med',brand:['Inderal']},
    'bisoprolol':{label:'Bisoprolol',class:'bp_med',brand:['Zebeta']},
    'nebivolol':{label:'Nebivolol',class:'bp_med',brand:['Bystolic']},
    'diltiazem':{label:'Diltiazem',class:'bp_med',brand:['Cardizem','Tiazac']},
    'verapamil':{label:'Verapamil',class:'bp_med',brand:['Calan','Isoptin']},
    'nifedipine':{label:'Nifedipine',class:'bp_med',brand:['Procardia']},
    'chlorthalidone':{label:'Chlorthalidone',class:'diuretic',brand:['Hygroton']},
    'indapamide':{label:'Indapamide',class:'diuretic',brand:['Lozol']},
    'torsemide':{label:'Torsemide',class:'diuretic',brand:['Demadex']},
    'bumetanide':{label:'Bumetanide',class:'diuretic',brand:['Bumex']},
    'spironolactone':{label:'Spironolactone',class:'mineralocorticoid_antag',brand:['Aldactone']},
    'eplerenone':{label:'Eplerenone',class:'mineralocorticoid_antag',brand:['Inspra']},
    'triamterene':{label:'Triamterene',class:'mineralocorticoid_antag',brand:['Dyrenium']},
    'edoxaban':{label:'Edoxaban',class:'anticoagulant',brand:['Savaysa','Lixiana']},
    'heparin':{label:'Heparin',class:'heparin_lmwh'},
    'enoxaparin':{label:'Enoxaparin',class:'heparin_lmwh',brand:['Lovenox']},
    'dalteparin':{label:'Dalteparin',class:'heparin_lmwh',brand:['Fragmin']},
    'fondaparinux':{label:'Fondaparinux',class:'heparin_lmwh',brand:['Arixtra']},
    'ticagrelor':{label:'Ticagrelor',class:'antiplatelet',brand:['Brilinta']},
    'prasugrel':{label:'Prasugrel',class:'antiplatelet',brand:['Effient']},
    'dipyridamole':{label:'Dipyridamole',class:'antiplatelet',brand:['Persantine','Aggrenox']},
    'cilostazol':{label:'Cilostazol',class:'antiplatelet',brand:['Pletal']},
    'amiodarone':{label:'Amiodarone',class:'anti_arrhythmic_other',brand:['Cordarone','Pacerone']},
    'sotalol':{label:'Sotalol',class:'anti_arrhythmic_other',brand:['Betapace']},
    'dronedarone':{label:'Dronedarone',class:'anti_arrhythmic_other',brand:['Multaq']},
    'flecainide':{label:'Flecainide',class:'anti_arrhythmic_other',brand:['Tambocor']},
    'propafenone':{label:'Propafenone',class:'anti_arrhythmic_other',brand:['Rythmol']},
    'dofetilide':{label:'Dofetilide',class:'anti_arrhythmic_other',brand:['Tikosyn']},
    'glimepiride':{label:'Glimepiride',class:'sulfonylurea',brand:['Amaryl']},
    'canagliflozin':{label:'Canagliflozin',class:'sglt2',brand:['Invokana']},
    'ertugliflozin':{label:'Ertugliflozin',class:'sglt2',brand:['Steglatro']},
    'dulaglutide':{label:'Dulaglutide',class:'glp1',brand:['Trulicity']},
    'exenatide':{label:'Exenatide',class:'glp1',brand:['Byetta','Bydureon']},
    'lixisenatide':{label:'Lixisenatide',class:'glp1',brand:['Adlyxin']},
    'sitagliptin':{label:'Sitagliptin',class:'metformin',brand:['Januvia']},
    'linagliptin':{label:'Linagliptin',class:'metformin',brand:['Tradjenta']},
    'pioglitazone':{label:'Pioglitazone',class:'metformin',brand:['Actos']},
    'vortioxetine':{label:'Vortioxetine',class:'atypical_antidep',brand:['Trintellix']},
    'vilazodone':{label:'Vilazodone',class:'atypical_antidep',brand:['Viibryd']},
    'mirtazapine':{label:'Mirtazapine',class:'atypical_antidep',brand:['Remeron']},
    'buspirone':{label:'Buspirone',class:'buspirone',brand:['BuSpar']},
    'phenelzine':{label:'Phenelzine',class:'maoi',brand:['Nardil']},
    'tranylcypromine':{label:'Tranylcypromine',class:'maoi',brand:['Parnate']},
    'selegiline':{label:'Selegiline',class:'maoi',brand:['Eldepryl','Emsam']},
    'nortriptyline':{label:'Nortriptyline',class:'tricyclic',brand:['Pamelor']},
    'imipramine':{label:'Imipramine',class:'tricyclic',brand:['Tofranil']},
    'desipramine':{label:'Desipramine',class:'tricyclic',brand:['Norpramin']},
    'doxepin':{label:'Doxepin',class:'tricyclic',brand:['Silenor']},
    'fluvoxamine':{label:'Fluvoxamine',class:'ssri',brand:['Luvox']},
    'milnacipran':{label:'Milnacipran',class:'ssri',brand:['Savella']},
    'desvenlafaxine':{label:'Desvenlafaxine',class:'ssri',brand:['Pristiq']},
    'lamotrigine':{label:'Lamotrigine',class:'mood_stabilizer',brand:['Lamictal']},
    'carbamazepine':{label:'Carbamazepine',class:'mood_stabilizer',brand:['Tegretol','Carbatrol']},
    'oxcarbazepine':{label:'Oxcarbazepine',class:'mood_stabilizer',brand:['Trileptal']},
    'levetiracetam':{label:'Levetiracetam',class:'seizure',brand:['Keppra']},
    'topiramate':{label:'Topiramate',class:'seizure',brand:['Topamax','Trokendi']},
    'lacosamide':{label:'Lacosamide',class:'seizure',brand:['Vimpat']},
    'pregabalin':{label:'Pregabalin',class:'gabapentinoid',brand:['Lyrica']},
    'diazepam':{label:'Diazepam',class:'benzo',brand:['Valium']},
    'temazepam':{label:'Temazepam',class:'benzo',brand:['Restoril']},
    'midazolam':{label:'Midazolam',class:'benzo',brand:['Versed']},
    'zaleplon':{label:'Zaleplon',class:'z_drug',brand:['Sonata']},
    'suvorexant':{label:'Suvorexant',class:'z_drug',brand:['Belsomra']},
    'ramelteon':{label:'Ramelteon',class:'z_drug',brand:['Rozerem']},
    'celecoxib':{label:'Celecoxib',class:'nsaid',brand:['Celebrex']},
    'diclofenac':{label:'Diclofenac',class:'nsaid',brand:['Voltaren']},
    'meloxicam':{label:'Meloxicam',class:'nsaid',brand:['Mobic']},
    'indomethacin':{label:'Indomethacin',class:'nsaid',brand:['Indocin']},
    'morphine':{label:'Morphine',class:'opioid',brand:['MS Contin']},
    'hydrocodone':{label:'Hydrocodone',class:'opioid',brand:['Vicodin','Norco']},
    'fentanyl':{label:'Fentanyl',class:'opioid',brand:['Duragesic']},
    'hydromorphone':{label:'Hydromorphone',class:'opioid',brand:['Dilaudid']},
    'codeine':{label:'Codeine',class:'opioid'},
    'buprenorphine':{label:'Buprenorphine',class:'opioid',brand:['Suboxone','Subutex']},
    'clarithromycin':{label:'Clarithromycin',class:'antibiotic',brand:['Biaxin']},
    'erythromycin':{label:'Erythromycin',class:'antibiotic',brand:['Eryped','E.E.S.']},
    'levofloxacin':{label:'Levofloxacin',class:'antibiotic',brand:['Levaquin']},
    'moxifloxacin':{label:'Moxifloxacin',class:'antibiotic',brand:['Avelox']},
    'sulfamethoxazole':{label:'Sulfamethoxazole/Trimethoprim',class:'antibiotic',brand:['Bactrim','Septra']},
    'nitrofurantoin':{label:'Nitrofurantoin',class:'antibiotic',brand:['Macrobid','Macrodantin']},
    'metronidazole':{label:'Metronidazole',class:'antibiotic',brand:['Flagyl']},
    'itraconazole':{label:'Itraconazole',class:'antifungal',brand:['Sporanox']},
    'voriconazole':{label:'Voriconazole',class:'antifungal',brand:['Vfend']},
    'posaconazole':{label:'Posaconazole',class:'antifungal',brand:['Noxafil']},
    'terbinafine':{label:'Terbinafine',class:'antifungal',brand:['Lamisil']},
    'rabeprazole':{label:'Rabeprazole',class:'ppi',brand:['AcipHex']},
    'dexlansoprazole':{label:'Dexlansoprazole',class:'ppi',brand:['Dexilant']},
    'hydrocortisone':{label:'Hydrocortisone',class:'cortico',brand:['Cortef']},
    'dexamethasone':{label:'Dexamethasone',class:'cortico',brand:['Decadron']},
    'methylprednisolone':{label:'Methylprednisolone',class:'cortico',brand:['Medrol']},
    'mycophenolate':{label:'Mycophenolate',class:'immuno',brand:['CellCept','Myfortic']},
    'azathioprine':{label:'Azathioprine',class:'immuno',brand:['Imuran']},
    'sirolimus':{label:'Sirolimus',class:'immuno',brand:['Rapamune']},
    'everolimus':{label:'Everolimus',class:'immuno',brand:['Afinitor','Zortress']},
    'methotrexate':{label:'Methotrexate',class:'chemo',brand:['Trexall','Otrexup']},
    'hydroxychloroquine':{label:'Hydroxychloroquine',class:'chemo',brand:['Plaquenil']},
    'sulfasalazine':{label:'Sulfasalazine',class:'chemo',brand:['Azulfidine']},
    'adalimumab':{label:'Adalimumab',class:'biologics_tnf',brand:['Humira']},
    'infliximab':{label:'Infliximab',class:'biologics_tnf',brand:['Remicade']},
    'etanercept':{label:'Etanercept',class:'biologics_tnf',brand:['Enbrel']},
    'certolizumab':{label:'Certolizumab',class:'biologics_tnf',brand:['Cimzia']},
    'golimumab':{label:'Golimumab',class:'biologics_tnf',brand:['Simponi']},
    'tofacitinib':{label:'Tofacitinib',class:'jak_inhibitor',brand:['Xeljanz']},
    'baricitinib':{label:'Baricitinib',class:'jak_inhibitor',brand:['Olumiant']},
    'upadacitinib':{label:'Upadacitinib',class:'jak_inhibitor',brand:['Rinvoq']},
    'ruxolitinib':{label:'Ruxolitinib',class:'jak_inhibitor',brand:['Jakafi']},
    'secukinumab':{label:'Secukinumab',class:'il_inhibitor',brand:['Cosentyx']},
    'ixekizumab':{label:'Ixekizumab',class:'il_inhibitor',brand:['Taltz']},
    'ustekinumab':{label:'Ustekinumab',class:'il_inhibitor',brand:['Stelara']},
    'risankizumab':{label:'Risankizumab',class:'il_inhibitor',brand:['Skyrizi']},
    'guselkumab':{label:'Guselkumab',class:'il_inhibitor',brand:['Tremfya']},
    'tildrakizumab':{label:'Tildrakizumab',class:'il_inhibitor',brand:['Ilumya']},
    'pembrolizumab':{label:'Pembrolizumab',class:'immune_oncology',brand:['Keytruda']},
    'nivolumab':{label:'Nivolumab',class:'immune_oncology',brand:['Opdivo']},
    'ipilimumab':{label:'Ipilimumab',class:'immune_oncology',brand:['Yervoy']},
    'atezolizumab':{label:'Atezolizumab',class:'immune_oncology',brand:['Tecentriq']},
    'durvalumab':{label:'Durvalumab',class:'immune_oncology',brand:['Imfinzi']},
    'erenumab':{label:'Erenumab',class:'anti_cgrp',brand:['Aimovig']},
    'fremanezumab':{label:'Fremanezumab',class:'anti_cgrp',brand:['Ajovy']},
    'galcanezumab':{label:'Galcanezumab',class:'anti_cgrp',brand:['Emgality']},
    'eptinezumab':{label:'Eptinezumab',class:'anti_cgrp',brand:['Vyepti']},
    'atogepant':{label:'Atogepant',class:'anti_cgrp',brand:['Qulipta']},
    'rimegepant':{label:'Rimegepant',class:'anti_cgrp',brand:['Nurtec']},
    'ubrogepant':{label:'Ubrogepant',class:'anti_cgrp',brand:['Ubrelvy']},
    'denosumab':{label:'Denosumab',class:'denosumab',brand:['Prolia','Xgeva']},
    'alendronate':{label:'Alendronate',class:'bisphosphonate',brand:['Fosamax']},
    'risedronate':{label:'Risedronate',class:'bisphosphonate',brand:['Actonel']},
    'zoledronic_acid':{label:'Zoledronic acid',class:'bisphosphonate',brand:['Reclast','Zometa']},
    'ibandronate':{label:'Ibandronate',class:'bisphosphonate',brand:['Boniva']},
    'alirocumab':{label:'Alirocumab',class:'pcsk9_inhibitor',brand:['Praluent']},
    'evolocumab':{label:'Evolocumab',class:'pcsk9_inhibitor',brand:['Repatha']},
    'inclisiran':{label:'Inclisiran',class:'pcsk9_inhibitor',brand:['Leqvio']},
    'bicalutamide':{label:'Bicalutamide',class:'anti_androgen',brand:['Casodex']},
    'enzalutamide':{label:'Enzalutamide',class:'anti_androgen',brand:['Xtandi']},
    'apalutamide':{label:'Apalutamide',class:'anti_androgen',brand:['Erleada']},
    'abiraterone':{label:'Abiraterone',class:'anti_androgen',brand:['Zytiga']},
    'darolutamide':{label:'Darolutamide',class:'anti_androgen',brand:['Nubeqa']},
    'flutamide':{label:'Flutamide',class:'anti_androgen',brand:['Eulexin']},
    'finasteride':{label:'Finasteride',class:'anti_androgen',brand:['Propecia','Proscar']},
    'dutasteride':{label:'Dutasteride',class:'anti_androgen',brand:['Avodart']},
    'methimazole':{label:'Methimazole',class:'thyroid_suppressant',brand:['Tapazole']},
    'propylthiouracil':{label:'Propylthiouracil',class:'thyroid_suppressant'},
    'efavirenz':{label:'Efavirenz',class:'antiretroviral',brand:['Sustiva']},
    'ritonavir':{label:'Ritonavir',class:'antiretroviral',brand:['Norvir']},
    'dolutegravir':{label:'Dolutegravir',class:'antiretroviral',brand:['Tivicay']},
    'tenofovir':{label:'Tenofovir',class:'antiretroviral',brand:['Viread']},
    'atomoxetine':{label:'Atomoxetine',class:'tricyclic',brand:['Strattera']},
    'methylphenidate':{label:'Methylphenidate',class:'ssri',brand:['Ritalin','Concerta']},
    'dextroamphetamine':{label:'Dextroamphetamine',class:'ssri',brand:['Adderall','Vyvanse']}
  },
  // Drug-specific overrides — the class-level rule isn't sharp enough.
  pairs:[
    {drug:'warfarin',supp:'Vitamin K2 (MK-7)',severity:'avoid',mechanism:'direct antagonism — K2 reduces warfarin efficacy and destabilizes INR',evidence:'A',source:'FDA label (Coumadin) + DrugBank DB00682'},
    {drug:'warfarin',supp:'Vitamin K1 (phylloquinone)',severity:'avoid',mechanism:'direct antagonism — used as warfarin reversal agent',evidence:'A',source:'FDA label (Coumadin)'},
    {drug:'warfarin',supp:"St. John's Wort",severity:'avoid',mechanism:'CYP3A4 induction lowers warfarin levels — unstable INR',evidence:'A',source:'FDA label (Coumadin)'},
    {drug:'levothyroxine',supp:'Calcium',severity:'caution',mechanism:'reduces levothyroxine absorption ~30% — space by ≥4 h',evidence:'A',source:'FDA label (Synthroid)'},
    {drug:'levothyroxine',supp:'Iron',severity:'caution',mechanism:'reduces levothyroxine absorption — space by ≥4 h',evidence:'A',source:'FDA label (Synthroid)'},
    {drug:'levothyroxine',supp:'Magnesium',severity:'caution',mechanism:'forms insoluble complexes with levothyroxine — space by ≥4 h',evidence:'B',source:'FDA label (Synthroid)'},
    {drug:'metformin',supp:'Vitamin B12',severity:'extra',mechanism:'metformin depletes B12 — supplementation often indicated; monitor levels every 1-2 years',evidence:'A',source:'NIH ODS B12 fact sheet'},
    {drug:'omeprazole',supp:'Magnesium',severity:'extra',mechanism:'long-term PPIs deplete magnesium — supplementation may be indicated; monitor levels',evidence:'A',source:'FDA safety communication 2011'},
    {drug:'omeprazole',supp:'Vitamin B12',severity:'extra',mechanism:'PPIs reduce gastric acid needed for B12 absorption — supplementation often indicated',evidence:'A',source:'NIH ODS B12 fact sheet'},
    {drug:'simvastatin',supp:'CoQ10 (Ubiquinol)',severity:'extra',mechanism:'statins deplete CoQ10 — ubiquinol supplementation clinically supported for muscle symptoms',evidence:'B',source:'NCCIH + multiple RCTs'},
    {drug:'atorvastatin',supp:'CoQ10 (Ubiquinol)',severity:'extra',mechanism:'statins deplete CoQ10 — ubiquinol supplementation clinically supported',evidence:'B',source:'NCCIH'},
    {drug:'rosuvastatin',supp:'CoQ10 (Ubiquinol)',severity:'extra',mechanism:'statins deplete CoQ10 — ubiquinol supplementation clinically supported',evidence:'B',source:'NCCIH'},
    {drug:'sertraline',supp:'5-HTP',severity:'avoid',mechanism:'serotonin syndrome — direct precursor stacking on SSRI activity',evidence:'A',source:'FDA label (Zoloft)'},
    {drug:'sertraline',supp:'Tryptophan (L-tryptophan)',severity:'avoid',mechanism:'serotonin syndrome — precursor stacking on SSRI activity',evidence:'A',source:'FDA label'},
    {drug:'sertraline',supp:"St. John's Wort",severity:'avoid',mechanism:'serotonin syndrome — additive serotonergic plus CYP3A4 induction',evidence:'A',source:'FDA label'},
    {drug:'fluoxetine',supp:'5-HTP',severity:'avoid',mechanism:'serotonin syndrome — direct precursor stacking',evidence:'A',source:'FDA label (Prozac)'},
    {drug:'levonorgestrel',supp:"St. John's Wort",severity:'avoid',mechanism:'CYP3A4 induction reduces oral contraceptive efficacy — contraception failure risk',evidence:'A',source:'FDA boxed warning'},
    {drug:'cyclosporine',supp:"St. John's Wort",severity:'avoid',mechanism:'CYP3A4 + P-gp induction lowers cyclosporine levels — transplant rejection risk documented',evidence:'A',source:'FDA boxed warning + multiple case reports'},
    {drug:'tacrolimus',supp:"St. John's Wort",severity:'avoid',mechanism:'CYP3A4 induction lowers tacrolimus levels — transplant rejection risk',evidence:'A',source:'FDA boxed warning'},
    {drug:'digoxin',supp:"St. John's Wort",severity:'avoid',mechanism:'P-glycoprotein induction lowers digoxin levels — therapeutic failure',evidence:'A',source:'FDA label'},
    {drug:'lithium',supp:'Iodine',severity:'caution',mechanism:'iodine + lithium combine to suppress thyroid — monitor TSH',evidence:'B',source:'NIH ODS iodine fact sheet'},
    {drug:'prednisone',supp:'Calcium',severity:'extra',mechanism:'corticosteroids deplete calcium — supplementation indicated for bone protection',evidence:'A',source:'ACR osteoporosis guidance'},
    {drug:'prednisone',supp:'Vitamin D3',severity:'extra',mechanism:'corticosteroids reduce vitamin D activity — supplementation indicated',evidence:'A',source:'ACR osteoporosis guidance'},
    {drug:'phenytoin',supp:'Folate (5-MTHF)',severity:'extra',mechanism:'phenytoin depletes folate — supplementation indicated; coordinate with prescriber for dose',evidence:'A',source:'NIH ODS folate fact sheet'},
    {drug:'phenytoin',supp:'Vitamin D3',severity:'extra',mechanism:'phenytoin accelerates vitamin D metabolism — supplementation indicated',evidence:'A',source:'NIH ODS vitamin D fact sheet'},
    {drug:'valproate',supp:'L-Carnitine',severity:'extra',mechanism:'valproate depletes carnitine — supplementation indicated, particularly in pediatric or hepatic patients',evidence:'A',source:'AAN guideline'},
    {drug:'ciprofloxacin',supp:'Calcium',severity:'caution',mechanism:'mineral chelation reduces fluoroquinolone absorption — space by ≥2 h',evidence:'A',source:'FDA label'},
    {drug:'ciprofloxacin',supp:'Iron',severity:'caution',mechanism:'mineral chelation — space by ≥2 h',evidence:'A',source:'FDA label'},
    {drug:'doxycycline',supp:'Calcium',severity:'caution',mechanism:'tetracycline-mineral chelation — space by ≥2 h',evidence:'A',source:'FDA label'},
    {drug:'ibuprofen',supp:'Probiotics',severity:'extra',mechanism:'long-term NSAID use depletes gut lining — probiotics may help',evidence:'B',source:'multiple RCTs'},
    {drug:'furosemide',supp:'Potassium citrate',severity:'extra',mechanism:'loop diuretics waste potassium — supplementation often clinically indicated',evidence:'A',source:'standard of care'},
    {drug:'furosemide',supp:'Magnesium',severity:'extra',mechanism:'loop diuretics waste magnesium — supplementation often indicated',evidence:'A',source:'standard of care'},
    {drug:'apixaban',supp:'St. John\'s Wort',severity:'avoid',mechanism:'CYP3A4 + P-gp induction lowers apixaban — stroke/embolism risk',evidence:'A',source:'FDA label (Eliquis)'},
    {drug:'apixaban',supp:'Vitamin K2 (MK-7)',severity:'caution',mechanism:'unlike warfarin, DOACs are NOT vitamin-K-dependent — but bleeding additive concern at high doses',evidence:'C',source:'DrugBank DB06605'},
    {drug:'apixaban',supp:'Omega-3 (high dose)',severity:'caution',mechanism:'additive antiplatelet effect — bleeding risk at >3 g/day EPA+DHA',evidence:'B',source:'NEJM REDUCE-IT post hoc'},
    {drug:'apixaban',supp:'Ginkgo biloba',severity:'caution',mechanism:'antiplatelet effect additive — bleeding risk',evidence:'B',source:'FDA label + case reports'},
    {drug:'apixaban',supp:'Aged garlic extract (Kyolic)',severity:'caution',mechanism:'mild antiplatelet — additive bleeding',evidence:'B',source:'NCCIH'},
    {drug:'apixaban',supp:'Nattokinase',severity:'caution',mechanism:'fibrinolytic enzyme — bleeding additive',evidence:'B',source:'case reports'},
    {drug:'apixaban',supp:'Curcumin (bioavailable form)',severity:'caution',mechanism:'mild antiplatelet at high doses + CYP3A4 modulation',evidence:'C',source:'case reports'},
    {drug:'rivaroxaban',supp:'St. John\'s Wort',severity:'avoid',mechanism:'CYP3A4 + P-gp induction lowers rivaroxaban — embolism risk',evidence:'A',source:'FDA label (Xarelto)'},
    {drug:'rivaroxaban',supp:'Omega-3 (high dose)',severity:'caution',mechanism:'additive antiplatelet — bleeding risk',evidence:'B',source:'clinical reports'},
    {drug:'rivaroxaban',supp:'Ginkgo biloba',severity:'caution',mechanism:'antiplatelet additive — bleeding risk',evidence:'B',source:'case reports'},
    {drug:'rivaroxaban',supp:'Curcumin (bioavailable form)',severity:'caution',mechanism:'high-dose curcumin has antiplatelet effect — bleeding additive',evidence:'C',source:'case reports'},
    {drug:'rivaroxaban',supp:'Vitamin K2 (MK-7)',severity:'caution',mechanism:'DOACs are NOT vitamin-K-dependent (unlike warfarin), but minor concern at high doses',evidence:'C',source:'DrugBank'},
    {drug:'dabigatran',supp:'St. John\'s Wort',severity:'avoid',mechanism:'P-gp induction lowers dabigatran levels — stroke/embolism risk',evidence:'A',source:'FDA label (Pradaxa)'},
    {drug:'dabigatran',supp:'Curcumin (bioavailable form)',severity:'caution',mechanism:'P-gp inhibition can RAISE dabigatran levels — bleeding risk',evidence:'C',source:'PK studies'},
    {drug:'dabigatran',supp:'Ginkgo biloba',severity:'caution',mechanism:'antiplatelet additive',evidence:'B',source:'case reports'},
    {drug:'aspirin',supp:'Ginkgo biloba',severity:'avoid',mechanism:'both inhibit platelets — multiple case reports of bleeding (intracranial)',evidence:'B',source:'case reports + meta-analysis'},
    {drug:'aspirin',supp:'Omega-3 (high dose)',severity:'caution',mechanism:'additive antiplatelet — bleeding risk at >3 g/day',evidence:'B',source:'AHA guidance'},
    {drug:'aspirin',supp:'Vitamin E (mixed tocopherols)',severity:'caution',mechanism:'high-dose vitamin E has antiplatelet effect',evidence:'B',source:'case reports'},
    {drug:'aspirin',supp:'Aged garlic extract (Kyolic)',severity:'caution',mechanism:'antiplatelet additive',evidence:'B',source:'NCCIH'},
    {drug:'clopidogrel',supp:'St. John\'s Wort',severity:'avoid',mechanism:'CYP-mediated activation of clopidogrel is unpredictable with SJW — risk of antiplatelet failure',evidence:'A',source:'FDA label (Plavix)'},
    {drug:'clopidogrel',supp:'Omega-3 (high dose)',severity:'caution',mechanism:'additive antiplatelet — bleeding risk at high dose',evidence:'B',source:'clinical reports'},
    {drug:'clopidogrel',supp:'Ginkgo biloba',severity:'avoid',mechanism:'both inhibit platelets — bleeding additive',evidence:'B',source:'case reports'},
    {drug:'atorvastatin',supp:'St. John\'s Wort',severity:'caution',mechanism:'CYP3A4 induction lowers atorvastatin levels — reduced LDL effect',evidence:'B',source:'FDA label'},
    {drug:'atorvastatin',supp:'Black pepper extract (piperine)',severity:'caution',mechanism:'CYP3A4 inhibition raises atorvastatin levels — myopathy risk',evidence:'C',source:'PK studies'},
    {drug:'atorvastatin',supp:'Red yeast rice',severity:'avoid',mechanism:'contains lovastatin — direct redundancy + additive myopathy/hepatotoxicity',evidence:'A',source:'FDA + clinical pharmacology'},
    {drug:'atorvastatin',supp:'Niacin (Vitamin B3)',severity:'caution',mechanism:'high-dose niacin + statin raises myopathy and hepatotoxicity risk',evidence:'B',source:'AIM-HIGH trial'},
    {drug:'simvastatin',supp:'Niacin (Vitamin B3)',severity:'caution',mechanism:'AIM-HIGH and HPS2-THRIVE: combination raises adverse events without CV benefit',evidence:'A',source:'NEJM AIM-HIGH'},
    {drug:'simvastatin',supp:'Berberine',severity:'caution',mechanism:'additive lipid-lowering + CYP3A4 inhibition by berberine',evidence:'B',source:'PK studies'},
    {drug:'simvastatin',supp:'Red yeast rice',severity:'avoid',mechanism:'redundant HMG-CoA reductase inhibition + hepatotoxicity additive',evidence:'A',source:'FDA'},
    {drug:'simvastatin',supp:'St. John\'s Wort',severity:'caution',mechanism:'CYP3A4 induction lowers simvastatin',evidence:'B',source:'FDA label'},
    {drug:'rosuvastatin',supp:'Niacin (Vitamin B3)',severity:'caution',mechanism:'additive risk of myopathy/hepatotoxicity at high niacin doses',evidence:'B',source:'trial data'},
    {drug:'rosuvastatin',supp:'Berberine',severity:'caution',mechanism:'additive lipid-lowering — generally safe but monitor',evidence:'B',source:'clinical reports'},
    {drug:'pravastatin',supp:'CoQ10 (Ubiquinol)',severity:'extra',mechanism:'statins deplete CoQ10 — supplementation supports muscle symptom relief',evidence:'B',source:'NCCIH + RCTs'},
    {drug:'lovastatin',supp:'Red yeast rice',severity:'avoid',mechanism:'red yeast rice IS lovastatin (monacolin K) — redundant + dangerous',evidence:'A',source:'FDA'},
    {drug:'fluoxetine',supp:'St. John\'s Wort',severity:'avoid',mechanism:'serotonin syndrome — additive serotonergic plus CYP induction',evidence:'A',source:'FDA label'},
    {drug:'fluoxetine',supp:'S-Adenosylmethionine (SAMe)',severity:'avoid',mechanism:'serotonin syndrome reports',evidence:'B',source:'case reports'},
    {drug:'fluoxetine',supp:'Saffron (Crocus sativus)',severity:'caution',mechanism:'saffron has serotonergic activity at clinical doses — additive risk',evidence:'B',source:'meta-analysis'},
    {drug:'citalopram',supp:'5-HTP',severity:'avoid',mechanism:'serotonin syndrome — direct precursor',evidence:'A',source:'FDA'},
    {drug:'citalopram',supp:'St. John\'s Wort',severity:'avoid',mechanism:'serotonin syndrome',evidence:'A',source:'FDA'},
    {drug:'citalopram',supp:'Tryptophan (L-tryptophan)',severity:'avoid',mechanism:'serotonin syndrome — precursor',evidence:'A',source:'FDA'},
    {drug:'escitalopram',supp:'5-HTP',severity:'avoid',mechanism:'serotonin syndrome',evidence:'A',source:'FDA'},
    {drug:'escitalopram',supp:'St. John\'s Wort',severity:'avoid',mechanism:'serotonin syndrome',evidence:'A',source:'FDA'},
    {drug:'escitalopram',supp:'Saffron (Crocus sativus)',severity:'caution',mechanism:'additive serotonergic activity',evidence:'B',source:'trial reports'},
    {drug:'paroxetine',supp:'5-HTP',severity:'avoid',mechanism:'serotonin syndrome',evidence:'A',source:'FDA'},
    {drug:'paroxetine',supp:'St. John\'s Wort',severity:'avoid',mechanism:'serotonin syndrome',evidence:'A',source:'FDA'},
    {drug:'venlafaxine',supp:'5-HTP',severity:'avoid',mechanism:'serotonin syndrome — venlafaxine is SNRI',evidence:'A',source:'FDA'},
    {drug:'venlafaxine',supp:'St. John\'s Wort',severity:'avoid',mechanism:'serotonin syndrome',evidence:'A',source:'FDA'},
    {drug:'duloxetine',supp:'St. John\'s Wort',severity:'avoid',mechanism:'serotonin syndrome',evidence:'A',source:'FDA'},
    {drug:'duloxetine',supp:'5-HTP',severity:'avoid',mechanism:'serotonin syndrome',evidence:'A',source:'FDA'},
    {drug:'bupropion',supp:'St. John\'s Wort',severity:'caution',mechanism:'both lower seizure threshold',evidence:'B',source:'FDA label'},
    {drug:'bupropion',supp:'5-HTP',severity:'caution',mechanism:'theoretical serotonergic interaction',evidence:'C',source:'case reports'},
    {drug:'trazodone',supp:'St. John\'s Wort',severity:'avoid',mechanism:'serotonin syndrome — trazodone is serotonergic',evidence:'B',source:'FDA'},
    {drug:'trazodone',supp:'Melatonin',severity:'caution',mechanism:'additive sedation',evidence:'B',source:'FDA label'},
    {drug:'levothyroxine',supp:'Soy isoflavones',severity:'caution',mechanism:'reduces levothyroxine absorption — separate by ≥4 h',evidence:'A',source:'FDA label'},
    {drug:'levothyroxine',supp:'Biotin (high-dose)',severity:'caution',mechanism:'interferes with TSH/T4 lab assays — pause biotin 72 h before testing',evidence:'A',source:'FDA safety communication'},
    {drug:'levothyroxine',supp:'Selenium',severity:'extra',mechanism:'selenium supports T4→T3 conversion via deiodinases',evidence:'B',source:'NIH ODS'},
    {drug:'levothyroxine',supp:'Iodine',severity:'caution',mechanism:'can suppress thyroid hormone production in autoimmune thyroid disease',evidence:'B',source:'endocrinology guidance'},
    {drug:'levothyroxine',supp:'Vitamin C (moderate dose)',severity:'caution',mechanism:'slight reduction in levothyroxine absorption (5%) — mostly clinically negligible',evidence:'C',source:'PK studies'},
    {drug:'metformin',supp:'Berberine',severity:'caution',mechanism:'additive hypoglycemic effect — monitor glucose closely',evidence:'B',source:'meta-analysis'},
    {drug:'metformin',supp:'Alpha-Lipoic Acid (ALA)',severity:'caution',mechanism:'additive hypoglycemic effect (mild)',evidence:'B',source:'clinical studies'},
    {drug:'metformin',supp:'Cinnamon extract (Ceylon)',severity:'caution',mechanism:'mild additive hypoglycemic effect',evidence:'B',source:'meta-analyses'},
    {drug:'metformin',supp:'Folate (5-MTHF)',severity:'extra',mechanism:'long-term metformin reduces folate via MTHFR pathway disruption',evidence:'B',source:'PubMed'},
    {drug:'glipizide',supp:'Berberine',severity:'caution',mechanism:'additive hypoglycemia — sulfonylurea + berberine higher risk',evidence:'B',source:'clinical reports'},
    {drug:'glipizide',supp:'Bitter melon (Momordica charantia)',severity:'caution',mechanism:'additive hypoglycemia',evidence:'B',source:'case reports'},
    {drug:'glyburide',supp:'Berberine',severity:'caution',mechanism:'additive hypoglycemia',evidence:'B',source:'clinical reports'},
    {drug:'insulin',supp:'Berberine',severity:'caution',mechanism:'additive hypoglycemia — monitor',evidence:'B',source:'clinical reports'},
    {drug:'insulin',supp:'Chromium picolinate',severity:'caution',mechanism:'may reduce insulin requirement modestly — monitor glucose',evidence:'B',source:'meta-analysis'},
    {drug:'semaglutide',supp:'Berberine',severity:'caution',mechanism:'additive glucose-lowering and GI effects',evidence:'C',source:'clinical reports'},
    {drug:'semaglutide',supp:'Vitamin B12',severity:'extra',mechanism:'appetite suppression may reduce dietary B12 — monitor',evidence:'C',source:'clinical observation'},
    {drug:'omeprazole',supp:'Calcium',severity:'caution',mechanism:'PPI reduces gastric acid needed for calcium carbonate dissolution — switch to citrate or supplement',evidence:'A',source:'FDA + endocrinology guidance'},
    {drug:'omeprazole',supp:'Iron',severity:'caution',mechanism:'PPI reduces gastric acid needed for non-heme iron absorption',evidence:'A',source:'NIH ODS'},
    {drug:'esomeprazole',supp:'Magnesium',severity:'extra',mechanism:'chronic PPIs deplete Mg — supplementation often needed',evidence:'A',source:'FDA safety communication'},
    {drug:'esomeprazole',supp:'Vitamin B12',severity:'extra',mechanism:'chronic PPI reduces gastric acid needed for B12 cleavage',evidence:'A',source:'NIH ODS'},
    {drug:'pantoprazole',supp:'Vitamin B12',severity:'extra',mechanism:'chronic PPI reduces B12 absorption',evidence:'A',source:'NIH ODS'},
    {drug:'pantoprazole',supp:'Magnesium',severity:'extra',mechanism:'chronic PPI depletes Mg',evidence:'A',source:'FDA'},
    {drug:'amlodipine',supp:'St. John\'s Wort',severity:'caution',mechanism:'CYP3A4 induction lowers amlodipine — reduced BP control',evidence:'B',source:'FDA label'},
    {drug:'amlodipine',supp:'Black pepper extract (piperine)',severity:'caution',mechanism:'CYP3A4 inhibition raises amlodipine levels',evidence:'C',source:'PK studies'},
    {drug:'losartan',supp:'Potassium supplementation (clinical)',severity:'caution',mechanism:'ARBs raise serum K — potassium supplementation can cause hyperkalemia',evidence:'A',source:'FDA label'},
    {drug:'valsartan',supp:'Potassium supplementation (clinical)',severity:'caution',mechanism:'ARBs raise K — additive hyperkalemia',evidence:'A',source:'FDA label'},
    {drug:'lisinopril',supp:'Zinc',severity:'extra',mechanism:'ACE inhibitors increase urinary zinc — supplementation may reduce taste loss',evidence:'B',source:'PubMed'},
    {drug:'lisinopril',supp:'Potassium supplementation (clinical)',severity:'caution',mechanism:'ACE inhibitors raise K — additive hyperkalemia',evidence:'A',source:'FDA label'},
    {drug:'hydrochlorothiazide',supp:'Magnesium',severity:'extra',mechanism:'thiazides waste Mg — supplementation indicated',evidence:'A',source:'standard of care'},
    {drug:'hydrochlorothiazide',supp:'Potassium supplementation (clinical)',severity:'extra',mechanism:'thiazides waste K — supplementation indicated',evidence:'A',source:'standard of care'},
    {drug:'furosemide',supp:'Vitamin B1 (Thiamine)',severity:'extra',mechanism:'loop diuretics waste thiamine — refeeding/Wernicke risk',evidence:'B',source:'clinical guidance'},
    {drug:'phenytoin',supp:'Calcium',severity:'extra',mechanism:'phenytoin accelerates vitamin D metabolism → reduces Ca absorption',evidence:'A',source:'NIH ODS'},
    {drug:'valproate',supp:'Folate (5-MTHF)',severity:'extra',mechanism:'valproate depletes folate — pregnancy NTDs',evidence:'A',source:'FDA label'},
    {drug:'valproate',supp:'Glycine',severity:'caution',mechanism:'additive hyperammonemia risk',evidence:'C',source:'case reports'},
    {drug:'gabapentin',supp:'Magnesium',severity:'caution',mechanism:'additive sedation; magnesium reduces gabapentin absorption — separate by ≥2 h',evidence:'B',source:'FDA label'},
    {drug:'gabapentin',supp:'Melatonin',severity:'caution',mechanism:'additive sedation',evidence:'B',source:'sedation profile'},
    {drug:'ciprofloxacin',supp:'Magnesium',severity:'caution',mechanism:'divalent cation chelation reduces ciprofloxacin absorption — separate by ≥2 h',evidence:'A',source:'FDA label'},
    {drug:'ciprofloxacin',supp:'Zinc',severity:'caution',mechanism:'chelation — separate by ≥2 h',evidence:'A',source:'FDA label'},
    {drug:'doxycycline',supp:'Iron',severity:'caution',mechanism:'tetracycline-iron chelation — separate by ≥2 h',evidence:'A',source:'FDA label'},
    {drug:'doxycycline',supp:'Zinc',severity:'caution',mechanism:'chelation',evidence:'A',source:'FDA label'},
    {drug:'doxycycline',supp:'Magnesium',severity:'caution',mechanism:'chelation',evidence:'A',source:'FDA label'},
    {drug:'azithromycin',supp:'Magnesium',severity:'caution',mechanism:'hypomagnesemia worsens QT prolongation risk with macrolides — keep Mg replete',evidence:'B',source:'FDA'},
    {drug:'amoxicillin',supp:'Probiotics',severity:'extra',mechanism:'co-administration reduces antibiotic-associated diarrhea — separate by ≥2 h',evidence:'A',source:'Cochrane'},
    {drug:'prednisone',supp:'Magnesium',severity:'extra',mechanism:'chronic steroids waste magnesium',evidence:'B',source:'clinical observation'},
    {drug:'prednisone',supp:'Vitamin K2 (MK-7)',severity:'extra',mechanism:'steroid-induced bone loss — K2 supports bone matrix',evidence:'B',source:'ACR osteoporosis guidance'},
    {drug:'prednisone',supp:'Probiotics',severity:'extra',mechanism:'steroid-induced gut dysbiosis',evidence:'C',source:'observational'},
    {drug:'zolpidem',supp:'Melatonin',severity:'caution',mechanism:'additive sedation',evidence:'B',source:'sedation profile'},
    {drug:'zolpidem',supp:'Valerian root',severity:'caution',mechanism:'additive sedation — increases morning grogginess',evidence:'B',source:'clinical reports'},
    {drug:'zolpidem',supp:'Kava (high-dose/extract)',severity:'avoid',mechanism:'additive CNS depression — respiratory risk',evidence:'B',source:'FDA'},
    {drug:'alprazolam',supp:'Kava (high-dose/extract)',severity:'avoid',mechanism:'additive CNS depression',evidence:'A',source:'FDA'},
    {drug:'alprazolam',supp:'Valerian root',severity:'caution',mechanism:'additive sedation',evidence:'B',source:'NCCIH'},
    {drug:'lorazepam',supp:'Kava (high-dose/extract)',severity:'avoid',mechanism:'additive CNS depression',evidence:'A',source:'FDA'},
    {drug:'clonazepam',supp:'Kava (high-dose/extract)',severity:'avoid',mechanism:'additive CNS depression',evidence:'A',source:'FDA'},
    {drug:'tramadol',supp:'5-HTP',severity:'avoid',mechanism:'serotonin syndrome — tramadol has SNRI activity',evidence:'A',source:'FDA'},
    {drug:'tramadol',supp:'St. John\'s Wort',severity:'avoid',mechanism:'serotonin syndrome',evidence:'A',source:'FDA'},
    {drug:'tramadol',supp:'Saffron (Crocus sativus)',severity:'caution',mechanism:'additive serotonergic',evidence:'B',source:'trial data'},
    {drug:'ibuprofen',supp:'Curcumin (bioavailable form)',severity:'caution',mechanism:'both mildly antiplatelet — monitor in elderly/anticoagulated',evidence:'C',source:'clinical observation'},
    {drug:'ibuprofen',supp:'Omega-3 (high dose)',severity:'caution',mechanism:'both antiplatelet at high doses — bleeding risk',evidence:'B',source:'clinical observation'},
    {drug:'cyclosporine',supp:'Echinacea purpurea',severity:'avoid',mechanism:'immune-stimulant opposes cyclosporine mechanism — transplant rejection theoretical',evidence:'C',source:'NCCIH'},
    {drug:'cyclosporine',supp:'Astragalus (Astragalus membranaceus)',severity:'avoid',mechanism:'immune-stimulant — opposes mechanism',evidence:'C',source:'NCCIH'},
    {drug:'cyclosporine',supp:'Curcumin (bioavailable form)',severity:'caution',mechanism:'P-gp inhibition raises cyclosporine levels',evidence:'B',source:'PK studies'},
    {drug:'cyclosporine',supp:'Black pepper extract (piperine)',severity:'caution',mechanism:'CYP3A4 inhibition raises cyclosporine',evidence:'B',source:'PK studies'},
    {drug:'tacrolimus',supp:'Echinacea purpurea',severity:'avoid',mechanism:'opposes immunosuppression',evidence:'C',source:'NCCIH'},
    {drug:'tacrolimus',supp:'Curcumin (bioavailable form)',severity:'caution',mechanism:'P-gp + CYP3A4 inhibition raises tacrolimus levels',evidence:'B',source:'PK studies'},
    {drug:'cladribine',supp:'Curcumin (bioavailable form)',severity:'avoid',mechanism:'from FDA drug-label drug-interactions section',evidence:'C',source:'openFDA SPL'},
    {drug:'capecitabine',supp:'Folate (5-MTHF)',severity:'avoid',mechanism:'from FDA drug-label drug-interactions section',evidence:'C',source:'openFDA SPL'},
    {drug:'deferiprone',supp:'Milk thistle (Silymarin)',severity:'avoid',mechanism:'from FDA drug-label drug-interactions section',evidence:'C',source:'openFDA SPL'},
    {drug:'esomeprazole magnesium',supp:'Iron',severity:'caution',mechanism:'from FDA drug-label drug-interactions section',evidence:'C',source:'openFDA SPL'},
    {drug:'lansoprazole',supp:'Iron',severity:'caution',mechanism:'from FDA drug-label drug-interactions section',evidence:'C',source:'openFDA SPL'},
    {drug:'sevelamer carbonate',supp:'Iron',severity:'caution',mechanism:'from FDA drug-label drug-interactions section',evidence:'C',source:'openFDA SPL'},
    {drug:'naldemedine',supp:'Quercetin',severity:'caution',mechanism:'from FDA drug-label drug-interactions section',evidence:'C',source:'openFDA SPL'},
    {drug:'orlistat',supp:'Vitamin E (mixed tocopherols)',severity:'caution',mechanism:'from FDA drug-label drug-interactions section',evidence:'C',source:'openFDA SPL'}
  ]
};;
// ── Build lookup structures ──
const _pairPartner=new Map();SUPP_INTERACTIONS.pairs.forEach(([a,b])=>{if(!_pairPartner.has(a))_pairPartner.set(a,new Set());_pairPartner.get(a).add(b);if(!_pairPartner.has(b))_pairPartner.set(b,new Set());_pairPartner.get(b).add(a);});
function getPairPartners(name){return _pairPartner.has(name)?[..._pairPartner.get(name)]:[]}
// ── Pair details: reason + strength for A5 card pairing UI ──
const _PAIR_DETAILS_MAP=(function(){const m=new Map();[
  ['Vitamin D3','Vitamin K2 (MK-7)',"K2 directs calcium into bone and away from arteries — essential for D3's bone benefits",4],
  ['Vitamin D3','Magnesium glycinate','Magnesium is required for D3 activation to its active hormone form',5],
  ['Vitamin D3','Magnesium','Magnesium is required for D3 activation to its active hormone form',5],
  ['Magnesium','Vitamin D3','Magnesium is required for D3 activation to its active hormone form',5],
  ['Magnesium glycinate','Vitamin D3','Magnesium is required for D3 activation to its active hormone form',5],
  ['Iron','Vitamin C (moderate dose)','Vitamin C converts ferric to ferrous iron, increasing absorption by up to 3×',5],
  ['Ferrous bisglycinate (gentle iron)','Vitamin C (moderate dose)','Vitamin C enhances iron absorption by reducing it to its ferrous form',4],
  ['CoQ10 (Ubiquinol)','Omega-3 (EPA/DHA)','Both support mitochondrial and cardiovascular function through complementary pathways',3],
  ['Magnesium L-threonate','Glycine','Glycine provides additional calming support alongside magnesium via glycine receptors',3],
  ['Magnesium glycinate','Glycine',"Glycine deepens sleep quality and complements magnesium's calming effects",3],
  ['Magnesium','Glycine','Glycine supports calming and sleep via glycine receptors, complementing magnesium',3],
  ['Glycine','L-Theanine','Both support calm and sleep via GABA-ergic pathways through distinct receptor mechanisms',4],
  ['Glycine','NAC (N-Acetyl Cysteine)','Together they are the primary precursors for glutathione synthesis',5],
  ['Folate (5-MTHF)','Vitamin B12','Required together for methylation; B12 deficiency traps folate in an unusable form',5],
  ['Curcumin (bioavailable form)','Black pepper extract (piperine)','Piperine increases curcumin bioavailability by up to 2,000%',5],
  ['Curcumin (bioavailable form)','Boswellia serrata','Complementary anti-inflammatory: curcumin (NF-κB) + boswellia (5-LOX pathway)',4],
  ['Rhodiola rosea','Tyrosine (L-tyrosine)','Rhodiola preserves catecholamines while tyrosine replenishes dopamine precursors',4],
  ['5-HTP','Vitamin B6 (P5P)','P5P is the essential cofactor for conversion of 5-HTP to serotonin',5],
  ['Zinc','Copper (as glycinate)','Long-term zinc supplementation depletes copper — copper must be co-supplemented',5],
  ['Ashwagandha (KSM-66)','L-Theanine','Ashwagandha modulates cortisol; theanine supports calm alertness — complementary stack',4],
  ['Omega-3 (EPA/DHA)','Vitamin E (mixed tocopherols)','Vitamin E protects omega-3 fatty acids from lipid peroxidation in circulation',4],
  ['Calcium','Vitamin D3','Vitamin D3 is required for intestinal calcium absorption — the primary cofactor',5],
  ['Calcium','Vitamin K2 (MK-7)','K2 activates osteocalcin to direct calcium into bone rather than arteries',5],
  ['Magnesium','Vitamin B6 (P5P)','B6 is required for magnesium uptake into cells; enhances intracellular Mg concentration',4],
  ['Collagen peptides','Vitamin C (moderate dose)','Vitamin C is essential for collagen synthesis and cross-linking (prolyl hydroxylase cofactor)',5],
  ['Probiotics','Fibre (general dietary)','Dietary fibre acts as prebiotic fuel for probiotic organisms to colonise and thrive',5],
  ['Probiotics','Psyllium husk (Plantago ovata)','Psyllium provides soluble fibre that feeds and sustains beneficial probiotic bacteria',4],
  ['Lactobacillus rhamnosus GG','Fibre (general dietary)','Prebiotic fibre sustains Lactobacillus colonisation and long-term activity',4],
  ['Myo-inositol','D-Chiro Inositol','The 40:1 ratio mimics the physiological combination optimal for insulin signalling',5],
  ['Inositol myo-form (PCOS/metabolic)','D-Chiro Inositol','40:1 ratio mimics physiological inositol balance for PCOS metabolic support',5],
  ['Lutein (standalone)','Zeaxanthin (standalone)','Both macular carotenoids filter blue light and reduce retinal oxidative stress synergistically',5],
  ['L-Carnitine','CoQ10 (Ubiquinol)','Together they support mitochondrial fatty acid transport and ATP production',4],
  ['Whey protein','L-Leucine (standalone)','Leucine is the primary anabolic trigger for mTOR and muscle protein synthesis',4],
  ['Protein supplementation (clinical sarcopenia)','L-Leucine (standalone)','Leucine triggers mTOR activation and initiates muscle protein synthesis',5],
  ['Nicotinamide riboside (NR)','Pterostilbene','Pterostilbene activates SIRT1 which works downstream of NAD⁺ raised by NR',4],
  ['Elderberry (Sambucus nigra)','Zinc','Zinc provides direct antiviral and immune-modulating support alongside elderberry',3],
  ['Tart cherry (Montmorency)','Magnesium glycinate','Both support sleep quality and muscle recovery through complementary pathways',3],
  ['Aniracetam','Alpha-GPC','Alpha-GPC prevents choline depletion caused by racetam-class nootropics',5],
  ['Oxiracetam','Alpha-GPC','Alpha-GPC prevents choline depletion caused by racetam-class nootropics',5],
  ['Piracetam','Alpha-GPC','Alpha-GPC prevents choline depletion caused by racetam-class nootropics',5],
  ['Selenium','Iodine','Selenium is essential for thyroid hormone synthesis and iodine utilisation',5],
  ['Riboflavin (Vitamin B2)','Magnesium','Together with CoQ10, this is the evidence-based migraine prophylaxis triad',4],
  ['Riboflavin (Vitamin B2)','CoQ10 (Ubiquinol)','Together with magnesium, this is the evidence-based migraine prophylaxis triad',4],
  ['Magnesium','CoQ10 (Ubiquinol)','Together they support cardiac muscle energy and form the migraine prophylaxis triad',4],
  ['Acetyl-L-Carnitine (ALCAR)','Alpha-Lipoic Acid (ALA)','Together they recycle mitochondrial energy and reduce oxidative stress (mitochondrial stack)',4],
  ['Alpha-Lipoic Acid (ALA)','CoQ10 (Ubiquinol)','Both are redox-active and regenerate each other back to their active antioxidant forms',4],
  ['Vitamin B6 (P5P)','Vitamin B12','Together with folate they drive the methylation cycle for homocysteine clearance',4],
  ['Folate (5-MTHF)','Vitamin B6 (P5P)','Required together for the complete methylation cycle and homocysteine regulation',5],
  ['Choline','Vitamin B12','Both are methyl donors; choline spares folate in the methylation cycle',4],
  ['NAC (N-Acetyl Cysteine)','Vitamin C (moderate dose)','Vitamin C recycles glutathione that NAC helps to synthesise',4],
  ['Whey protein','Creatine monohydrate','Creatine enhances the anabolic signalling triggered by whey protein post-exercise',4],
  ['Citrulline (L-citrulline, pure form)','Pycnogenol (pine bark, branded)','Together they improve endothelial nitric oxide production (Stanislavov protocol)',4],
  ['Saw palmetto (Serenoa repens)','Beta-sitosterol','Complementary mechanisms for reducing DHT and supporting prostate health (BPH stack)',4],
  ['Saw palmetto (Serenoa repens)','Pumpkin seed oil','Both inhibit 5-alpha reductase activity and support urinary flow in BPH',3],
  ['Berberine','Cinnamon extract (Ceylon)','Complementary insulin-sensitising mechanisms for blood glucose management',4],
  ['L-Theanine','Caffeine (standardised)','Theanine smooths caffeine jitteriness while preserving focus enhancement (1:2 ratio)',4],
  ['Vitamin K2 (MK-7)','Magnesium','Magnesium supports bone matrix mineralisation alongside K2-activated osteocalcin',4],
].forEach(([a,b,reason,strength])=>{const key=[a,b].sort().join('||');if(!m.has(key))m.set(key,{reason,strength});});return m;})();
function getPairDetails(a,b){const key=[a,b].sort().join('||');if(_PAIR_DETAILS_MAP.has(key))return{type:'synergy',..._PAIR_DETAILS_MAP.get(key)};if(typeof getSuppCautionsIn==='function'){const c=getSuppCautionsIn(a,[b]);if(c.length)return{type:'caution',reason:c[0].reason,severity:c[0].severity};}return null;}
/* Phase 2 helpers — drug↔supplement interaction lookups.
   drugClassFor: resolves "atorvastatin" or "Lipitor" → "statin" class key.
   getDrugSuppCautions(suppName, drugList): returns conflict records {drug,severity,mechanism,source}. */
const _brandToDrug=new Map();
Object.entries(DRUG_INTERACTIONS.drugs).forEach(([k,v])=>{(v.brand||[]).forEach(b=>_brandToDrug.set(b.toLowerCase(),k));});
function drugClassFor(drug){if(!drug)return null;const k=String(drug).toLowerCase().trim();if(DRUG_INTERACTIONS.drugs[k])return DRUG_INTERACTIONS.drugs[k].class;if(_brandToDrug.has(k)){const generic=_brandToDrug.get(k);return DRUG_INTERACTIONS.drugs[generic]&&DRUG_INTERACTIONS.drugs[generic].class;}return null;}
function resolveDrugKey(drug){if(!drug)return null;const k=String(drug).toLowerCase().trim();if(DRUG_INTERACTIONS.drugs[k])return k;if(_brandToDrug.has(k))return _brandToDrug.get(k);return null;}
/* Lookup: for a given supplement and a list of drugs the user takes, return all conflicts.
   Resolves through three layers — explicit pair → drug-class supp_group → MEDS class fallback. */
function getDrugSuppCautions(suppName,drugs){if(!suppName||!drugs||!drugs.length)return[];const out=[];const seen=new Set();
  const drugKeys=drugs.map(resolveDrugKey).filter(Boolean);
  // Layer 1: explicit pairs
  for(const p of DRUG_INTERACTIONS.pairs){if(drugKeys.includes(p.drug)&&p.supp===suppName){const sig=p.drug+'|'+p.severity+'|'+p.mechanism;if(!seen.has(sig)){seen.add(sig);out.push({drug:p.drug,drug_label:(DRUG_INTERACTIONS.drugs[p.drug]||{}).label||p.drug,severity:p.severity,mechanism:p.mechanism,source:p.source||''});}}}
  // Layer 2: drug-class via supp_group
  const suppGroups=new Set();for(const[gk,g]of Object.entries(SUPP_INTERACTIONS.groups)){if((g.members||[]).includes(suppName))suppGroups.add(gk);}
  for(const k of drugKeys){const cls=drugClassFor(k);if(!cls)continue;const gd=DRUG_INTERACTIONS.drug_groups[cls];if(!gd||!gd.supp_group)continue;if(suppGroups.has(gd.supp_group)){const sig=k+'|'+gd.severity+'|'+gd.mechanism;if(!seen.has(sig)){seen.add(sig);out.push({drug:k,drug_label:(DRUG_INTERACTIONS.drugs[k]||{}).label||k,severity:gd.severity,mechanism:gd.mechanism,source:'class:'+cls});}}}
  return out;}
/* Convenience: for an ARRAY of supplement names (a stack), return all drug-conflicts grouped by supplement. */
function computeDrugStackConflicts(suppNames,drugs){const out={};(suppNames||[]).forEach(n=>{const c=getDrugSuppCautions(n,drugs||[]);if(c.length)out[n]=c;});return out;}
/* Bridge to the existing MEDS class-level data (the chip picker in My Profile). For each
   class the user has selected (e.g. 'ssri', 'statin'), check if the supplement is in any
   of avoid/caution/extra. Returns conflicts in the same shape as getDrugSuppCautions for
   uniform rendering. */
function getMedClassConflicts(suppName,medClassKeys){
  if(!suppName||!medClassKeys||!medClassKeys.size&&!medClassKeys.length)return[];
  const keys=medClassKeys.size?Array.from(medClassKeys):medClassKeys;
  const out=[];
  for(const k of keys){
    const m=(typeof MEDS!=='undefined')?MEDS[k]:null;
    if(!m)continue;
    if(m.avoid&&m.avoid.includes(suppName))out.push({drug:k,drug_label:m.label,severity:'avoid',mechanism:m.note,source:'class'});
    else if(m.caution&&m.caution.includes(suppName))out.push({drug:k,drug_label:m.label,severity:'caution',mechanism:m.note,source:'class'});
    else if(m.extra&&m.extra.includes(suppName))out.push({drug:k,drug_label:m.label,severity:'extra',mechanism:m.note,source:'class'});
  }
  return out;
}
/* Combined: drug-class conflicts + specific-drug conflicts, deduped by severity+mechanism. */
function getAllDrugConflicts(suppName,medClassKeys,specificDrugs){
  const a=getMedClassConflicts(suppName,medClassKeys||new Set());
  const b=getDrugSuppCautions(suppName,specificDrugs||[]);
  const seen=new Set();const out=[];
  for(const c of[...a,...b]){const sig=c.drug+'|'+c.severity+'|'+(c.mechanism||'').slice(0,80);if(!seen.has(sig)){seen.add(sig);out.push(c);}}
  return out;
}
// User's specific-drug selections (alongside the existing class-level selectedMeds Set).
let selectedDrugs=new Set();
/* Phase 2 / Item #2 — typeahead UI for specific drug entry. Searches DRUG_INTERACTIONS.drugs
   by generic + brand names, lets user pick chips that go into selectedDrugs. */
let _drugTaIdx=-1;  // currently highlighted suggestion in dropdown
function _drugSuggestions(q){
  q=String(q||'').trim().toLowerCase();
  if(q.length<1)return[];
  const out=[];const seen=new Set();
  for(const[k,v]of Object.entries(DRUG_INTERACTIONS.drugs)){
    if(seen.has(k))continue;
    if(selectedDrugs.has(k))continue;
    let match=false;let displayLabel=v.label;
    if(k.includes(q)){match=true;}
    else if(v.label.toLowerCase().includes(q)){match=true;}
    else if((v.brand||[]).some(b=>b.toLowerCase().includes(q))){match=true;
      const matchedBrand=(v.brand||[]).find(b=>b.toLowerCase().includes(q));
      if(matchedBrand)displayLabel=v.label+' ('+matchedBrand+')';}
    if(match){seen.add(k);out.push({key:k,label:displayLabel,class:v.class});}
    if(out.length>=8)break;
  }
  return out;
}
function onDrugTypeaheadInput(ev){
  const input=ev&&ev.target?ev.target:document.getElementById('drug-typeahead-input');
  if(!input)return;
  const q=input.value;
  const qTrim=q.trim();
  const list=document.getElementById('drug-typeahead-list');
  if(!list)return;
  _drugTaIdx=-1;
  // Empty input on focus → show first 8 popular medications as suggestions.
  if(qTrim.length<1){
    const all=Object.entries(DRUG_INTERACTIONS.drugs).filter(([k])=>!selectedDrugs.has(k)).slice(0,8);
    if(!all.length){list.style.display='none';list.innerHTML='';return;}
    list.style.display='block';
    list.innerHTML='<div class="drug-typeahead-hdr">Popular medications</div>'+all.map(([k,v],i)=>{
      const cls=DRUG_INTERACTIONS.drug_groups[v.class];
      const groupLabel=cls?cls.label:'';
      return '<div class="drug-typeahead-item" role="option" data-key="'+escAttr(k)+'" data-idx="'+i+'" onclick="addSelectedDrug(\''+escAttrJs(k)+'\')"><span class="drug-ta-name">'+escHtml(v.label)+'</span>'+(groupLabel?'<span class="drug-ta-class">'+escHtml(groupLabel)+'</span>':'')+'</div>';
    }).join('');
    return;
  }
  // Drop malformed entries (missing label) defensively so the dropdown never renders empty rows.
  const sugs=_drugSuggestions(q).filter(s=>s&&s.label);
  // No matches → show a single "No matches" empty-state row instead of an empty white box.
  if(!sugs.length){
    list.style.display='block';
    list.innerHTML='<div class="drug-typeahead-empty">No matches for \u201C'+escHtml(qTrim)+'\u201D. Try a generic name.</div>';
    return;
  }
  list.style.display='block';
  // Round-4 fix: `header` was undeclared in this scope (was leaking from filterSuppSearch). Use empty string.
  list.innerHTML=sugs.map((s,i)=>{
    const cls=DRUG_INTERACTIONS.drug_groups[s.class];
    const groupLabel=cls?cls.label:'';
    return '<div class="drug-typeahead-item" role="option" data-key="'+escAttr(s.key)+'" data-idx="'+i+'" onclick="addSelectedDrug(\''+escAttrJs(s.key)+'\')"><span class="drug-ta-name">'+escHtml(s.label)+'</span>'+(groupLabel?'<span class="drug-ta-class">'+escHtml(groupLabel)+'</span>':'')+'</div>';
  }).join('');
}
function onDrugTypeaheadKey(ev){
  const list=document.getElementById('drug-typeahead-list');
  if(!list||list.style.display==='none')return;
  const items=list.querySelectorAll('.drug-typeahead-item');
  if(!items.length)return;
  if(ev.key==='ArrowDown'){ev.preventDefault();_drugTaIdx=Math.min(items.length-1,_drugTaIdx+1);_drugTaHighlight(items);}
  else if(ev.key==='ArrowUp'){ev.preventDefault();_drugTaIdx=Math.max(0,_drugTaIdx-1);_drugTaHighlight(items);}
  else if(ev.key==='Enter'){ev.preventDefault();const idx=_drugTaIdx>=0?_drugTaIdx:0;const k=items[idx].getAttribute('data-key');if(k)addSelectedDrug(k);}
  else if(ev.key==='Escape'){list.style.display='none';list.innerHTML='';_drugTaIdx=-1;}
}
function _drugTaHighlight(items){items.forEach((el,i)=>el.classList.toggle('drug-ta-active',i===_drugTaIdx));}
function addSelectedDrug(key){
  if(!key)return;
  selectedDrugs.add(key);
  const input=document.getElementById('drug-typeahead-input');if(input)input.value='';
  const list=document.getElementById('drug-typeahead-list');if(list){list.style.display='none';list.innerHTML='';}
  renderDrugChips();
  /* Re-render the recommendation cards so drug-conflict blocks update. */
  if(typeof _lastRecs!=='undefined'&&_lastRecs)renderSuppCards(_lastRecs,_lastMi,_lastBwResults);
  updatePfCounts&&updatePfCounts();
}
function removeSelectedDrug(key){
  selectedDrugs.delete(key);
  renderDrugChips();
  if(typeof _lastRecs!=='undefined'&&_lastRecs)renderSuppCards(_lastRecs,_lastMi,_lastBwResults);
  updatePfCounts&&updatePfCounts();
}
function renderDrugChips(){
  const wrap=document.getElementById('drug-chips');if(!wrap)return;
  const list=Array.from(selectedDrugs);
  if(!list.length){wrap.innerHTML='';wrap.style.display='none';return;}
  wrap.style.display='flex';
  wrap.innerHTML=list.map(k=>{
    const d=DRUG_INTERACTIONS.drugs[k];
    const label=d?d.label:k;
    return '<span class="drug-chip" title="Click to remove"><span class="drug-chip-name">'+escHtml(label)+'</span><button type="button" class="drug-chip-remove" aria-label="Remove '+escAttr(label)+'" onclick="removeSelectedDrug(\''+escAttrJs(k)+'\')">×</button></span>';
  }).join('');
}
/* Close the typeahead suggestion list when the user clicks anywhere outside it. */
document.addEventListener('click',function(ev){
  if(!ev.target.closest('.drug-typeahead-input-wrap')){
    const list=document.getElementById('drug-typeahead-list');if(list){list.style.display='none';list.innerHTML='';_drugTaIdx=-1;}
  }
});
// _suppCautionMap: name -> [{with, reason, severity, source}]
const _suppCautionMap=new Map();
function _addCaution(a,b,reason,severity,source){
  if(a===b)return;
  if(!_suppCautionMap.has(a))_suppCautionMap.set(a,[]);
  const arr=_suppCautionMap.get(a);
  if(!arr.some(x=>x.with===b))arr.push({with:b,reason,severity:severity||'caution',source:source||'pair'});
}
(SUPP_INTERACTIONS.cautions||[]).forEach(row=>{
  const a=row[0],b=row[1],reason=row[2]||'clinically reported interaction',severity=row[3]||'caution';
  _addCaution(a,b,reason,severity,'pair');
  _addCaution(b,a,reason,severity,'pair');
});
Object.entries(SUPP_INTERACTIONS.groups||{}).forEach(([gKey,g])=>{
  const mem=g.members||[];
  for(let i=0;i<mem.length;i++){for(let j=i+1;j<mem.length;j++){
    const a=mem[i],b=mem[j];
    // Documented complementary pairs (SUPP_INTERACTIONS.pairs) override mechanism-group cautions.
    // Example: Boswellia + Curcumin both share the `bleed` group at the molecular level, but they
    // are an explicitly endorsed 5-LOX/COX-2 anti-inflammatory pair at standard doses. Showing
    // "Pairs with" and "Caution with" on the same card is contradictory; the curated pair wins.
    const aPartners=_pairPartner.get(a);
    if(aPartners&&aPartners.has(b))continue;
    _addCaution(a,b,g.reason,g.severity,gKey);
    _addCaution(b,a,g.reason,g.severity,gKey);
  }}
});
function getAllSuppCautions(name){return _suppCautionMap.get(name)||[];}
// Returns all cautions for `name` where the other party is in `otherNames` (typically the user's stack).
function getSuppCautionsIn(name,otherNames){const all=_suppCautionMap.get(name)||[];const set=new Set(otherNames||[]);return all.filter(c=>set.has(c.with));}

/* Round-4 fix: stack-aware apart-from detection. Reads window.SUPP_PAIRINGS
   (loaded from pairings-data.js) and returns any other supplement in the stack
   that should be taken at a different time of day. Examples: Iron + Calcium
   (calcium chelates iron), Zinc + Copper (DMT-1 competition), Iron + tea/coffee
   (tannin-iron complexes). The pair member's apart_from list is the rule;
   apart_from_each_other_in_time:true means BOTH members in the pair should be
   spaced regardless of which one we're rendering for.

   Returns: [{with: 'Calcium', reason: 'compete at DMT-1', spacing: '2 hours'}]
*/
const _APART_PAIRS = (typeof window !== 'undefined' && window.SUPP_PAIRINGS) ? window.SUPP_PAIRINGS : [];
const _apartByName = (function(){
  const m = new Map();
  function add(a, b, reason) {
    if (!m.has(a)) m.set(a, []);
    if (!m.get(a).find(function(e){ return e.with === b; })) {
      m.get(a).push({ with: b, reason: reason || '', spacing: '2 hours' });
    }
  }
  _APART_PAIRS.forEach(function(p){
    const members = p.members || [];
    const apartFrom = p.apart_from || [];
    const apartEach = !!p.apart_from_each_other_in_time;
    /* Each member ↔ each apart_from list entry (one-way: e.g. Iron-with-Calcium) */
    members.forEach(function(mem){
      apartFrom.forEach(function(other){
        const reason = p.goal || 'absorption competes';
        add(mem, other, reason);
        add(other, mem, reason);
      });
      /* When the pair itself is "take apart from each other", every pair of
         members produces a mutual apart-from. */
      if (apartEach && members.length >= 2) {
        members.forEach(function(other){
          if (other !== mem) add(mem, other, p.goal || 'compete for absorption');
        });
      }
    });
  });
  return m;
})();
function getApartFromConflicts(name, otherNames) {
  const all = _apartByName.get(name) || [];
  const set = new Set(otherNames || []);
  return all.filter(function(c){ return set.has(c.with); });
}

/* Round-6: pairs-with SUGGESTION. Returns at most one complementary partner
   that is NOT yet in the user's stack — so the card can offer it as an
   add-to-plan affordance. Skips partners that are "apart-from" antagonists
   or in the caution map for the supplement. Prefers higher-strength pairs
   from _PAIR_DETAILS_MAP, then falls back to getPairPartners ordering. */
function getPairSuggestion(name, stackNames){
  if(typeof getPairPartners !== 'function') return null;
  const inStack = new Set(stackNames || []);
  /* BUGFIX (audit): also exclude partners that the user's profile has filtered
     out (allergies, diet, drug-pair avoid, condition avoid, hidden by user).
     Without this, a user on warfarin could be invited to add Vitamin K2 — even
     though the engine itself filtered K2 out for safety. */
  const blockedNames = new Set();
  if(typeof hiddenSupps !== 'undefined' && hiddenSupps && hiddenSupps.size){
    hiddenSupps.forEach(function(n){ blockedNames.add(n); });
  }
  if(typeof window !== 'undefined' && Array.isArray(window._profileBlocked)){
    window._profileBlocked.forEach(function(b){ if(b && b.n) blockedNames.add(b.n); });
  }
  /* Pick up the engine's class-level avoid list (mi.avoid built from selectedMeds). */
  if(typeof getMedInteractions === 'function'){
    try{
      const _mi = getMedInteractions();
      if(_mi && _mi.avoid && typeof _mi.avoid.forEach === 'function'){
        _mi.avoid.forEach(function(n){ blockedNames.add(n); });
      }
    }catch(_){}
  }
  /* All known partners for this supplement, minus those already on the plan
     and minus anything the user's profile has filtered out. */
  const candidates = getPairPartners(name).filter(function(p){
    if(!p || inStack.has(p)) return false;
    if(blockedNames.has(p)) return false;
    /* Exclude items already filtered out for this user's profile (e.g. allergies,
       diet, drug-pair avoid, condition avoid). _suppByName is the canonical set. */
    if(typeof _suppByName !== 'undefined' && _suppByName && !_suppByName.has(p)) return false;
    /* Skip if this partner is in the supplement's caution list (we don't want
       to suggest an "in plan" pair that is actually a caution). */
    if(typeof _suppCautionMap !== 'undefined' && _suppCautionMap.get(name)){
      const cs = _suppCautionMap.get(name);
      if(cs.find(function(c){ return c.with === p; })) return false;
    }
    return true;
  });
  if(!candidates.length) return null;
  /* Pick the candidate with the strongest known reason. */
  let best = null, bestStrength = -1;
  candidates.forEach(function(p){
    const det = (typeof getPairDetails === 'function') ? getPairDetails(name, p) : null;
    const strength = det && typeof det.strength === 'number' ? det.strength : 2;
    if(strength > bestStrength){
      bestStrength = strength;
      best = { partner: p, reason: det ? det.reason : 'Complementary combination', strength: strength };
    }
  });
  return best;
}

/* Round-6: add a suggested partner to the user's plan. Reuses the existing
   addSuppFromSearch path so behavior is identical to typing the supplement
   into the search bar — flash, dropdown close, save, render. */
function rnAddPair(name, ev){
  if(ev && ev.stopPropagation) ev.stopPropagation();
  if(!name) return;
  if(typeof addSuppFromSearch === 'function') addSuppFromSearch(name);
}
// Back-compat single-match helper (used by the PDF renderer). Returns the first conflict it finds.
function getSuppCaution(name,otherNames){const hits=getSuppCautionsIn(name,otherNames);return hits.length?hits[0]:null;}
// Given a list of supplements in the stack, return array of conflict pairs (deduplicated).
function computeStackConflicts(names){
  const seen=new Set();const conflicts=[];
  names.forEach(a=>{
    getSuppCautionsIn(a,names).forEach(c=>{
      const key=[a,c.with].sort().join('||')+'||'+c.source;
      if(seen.has(key))return;seen.add(key);
      conflicts.push({a,b:c.with,reason:c.reason,severity:c.severity,source:c.source});
    });
  });
  return conflicts.sort((x,y)=>(x.severity==='avoid'?0:1)-(y.severity==='avoid'?0:1));
}
function interactHtml(name){const ints=INTERACT_MAP[name];if(!ints||!ints.length)return'<div class="sc-interact"><div class="sc-interact-title">Medication interactions</div><div class="sc-interact-safe">No known major interactions identified.</div></div>';return'<div class="sc-interact"><div class="sc-interact-title">Medication interactions</div><div class="sc-interact-list">'+ints.map(i=>`<span class="sc-interact-pill${i.type==='avoid'?' danger':''}">${i.type==='avoid'?'Avoid with':'Caution with'}: ${i.med}</span>`).join('')+'</div></div>';}
// Render the "Supplement interactions" expanded section for a single supplement card.
/* Collapse supplement-name variations (different doses, formulations, gummies/ER, etc.)
   to a canonical base so 5+ Melatonin variants don't render as 5+ separate pills. Keeps
   chemical-form distinctions intact (Magnesium glycinate stays distinct from Magnesium
   citrate — those are pharmacologically different). Only strips dose/format qualifiers. */
function _canonicalSuppName(name){
  if(!name)return'';
  return String(name)
    .replace(/\s*\([^)]*\)\s*/g,' ')
    .replace(/\s*,.*$/,'')
    .replace(/\s+(extended[\s-]release|sustained[\s-]release|controlled[\s-]release|delayed[\s-]release|slow[\s-]release|immediate[\s-]release|gummies|gummy|tablets|tablet|capsules|capsule|powder|drops|liquid|spray|syrup|lozenges?|softgels?|chewable|sublingual|topical|oral|nightly|daily|low[\s-]dose|high[\s-]dose|mega[\s-]dose|physiological[\s-]dose)\s*$/gi,'')
    .replace(/\s+/g,' ')
    .trim()||String(name).trim();
}
/* Toggle the hidden remainder of partner pills inside an interaction row. Triggered by the
   "+N more" button. Phase-0-follow-up fix: previously the +N pill was a static span. */
function toggleInteractMore(btn,ev){
  if(ev){if(ev.stopPropagation)ev.stopPropagation();if(ev.preventDefault)ev.preventDefault();}
  const row=btn.parentElement;if(!row)return;
  const expanded=btn.getAttribute('aria-expanded')==='true';
  const hidden=row.querySelectorAll('.sc-si-pill-hidden');
  hidden.forEach(h=>{h.style.display=expanded?'none':'inline-flex';});
  btn.setAttribute('aria-expanded',expanded?'false':'true');
  const n=btn.getAttribute('data-more-count')||hidden.length;
  btn.textContent=expanded?('+'+n+' more'):'Show fewer';
}
function suppInteractSectionHtml(name){
  const cautions=getAllSuppCautions(name);
  if(!cautions||!cautions.length)return'';
  // Group by reason, then within each group dedupe partners by canonical base name so
  // the user sees one "Melatonin" pill instead of five form-specific entries.
  const byReason={};
  cautions.forEach(c=>{
    const k=c.severity+'||'+c.reason;
    if(!byReason[k])byReason[k]={severity:c.severity,reason:c.reason,baseMap:{}};
    const base=_canonicalSuppName(c.with);
    if(!byReason[k].baseMap[base])byReason[k].baseMap[base]=[];
    if(!byReason[k].baseMap[base].includes(c.with))byReason[k].baseMap[base].push(c.with);
  });
  const groups=Object.values(byReason).sort((a,b)=>(a.severity==='avoid'?0:1)-(b.severity==='avoid'?0:1));
  // Total = sum of unique base partners across groups (matches what the user actually sees rendered)
  const total=groups.reduce((acc,g)=>acc+Object.keys(g.baseMap).length,0);
  const rows=groups.map((g,i)=>{
    const sev=g.severity==='avoid'?'avoid':'caution';
    const sevLbl=g.severity==='avoid'?'Avoid':'Caution';
    const bases=Object.keys(g.baseMap);
    const SHOW=6;
    const renderPill=(b,hidden)=>{
      const variants=g.baseMap[b];
      const cls='sc-si-pill'+(hidden?' sc-si-pill-hidden':'');
      const style=hidden?' style="display:none"':'';
      if(variants.length>1){
        const tip=variants.length+' forms grouped: '+variants.join(' · ');
        return '<span class="'+cls+'"'+style+' title="'+escAttr(tip)+'">'+escHtml(b)+' <span class="sc-si-pill-count">('+variants.length+')</span></span>';
      }
      return '<span class="'+cls+'"'+style+'>'+escHtml(b)+'</span>';
    };
    const visible=bases.slice(0,SHOW).map(b=>renderPill(b,false)).join('');
    const hidden=bases.slice(SHOW).map(b=>renderPill(b,true)).join('');
    const extra=bases.length-SHOW;
    const moreBtn=extra>0?'<button type="button" class="sc-si-pill sc-si-pill-more" onclick="toggleInteractMore(this,event)" aria-expanded="false" data-more-count="'+extra+'">+'+extra+' more</button>':'';
    return'<div class="sc-mi-row sc-mi-'+sev+'"><div class="sc-mi-num">'+(i+1)+'</div><div class="sc-mi-body"><div class="sc-mi-k">'+sevLbl+' <span class="sc-mi-dot">·</span> <span class="sc-mi-med">'+escHtml(g.reason)+'</span></div><div class="sc-si-partners">'+visible+hidden+moreBtn+'</div></div></div>';
  }).join('');
  return'<div class="sc-mi-h sc-si-h"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3v4M16 3v4M4 7h16M4 11h16M4 15h16M4 19h16"/></svg>Supplement interactions <span class="sc-si-count">'+total+'</span></div><div class="sc-mi-wrap'+(groups.length>1?' sc-mi-rail':'')+'">'+rows+'</div>';
}
// Compact pill shown in the always-visible card area so a user scanning cards sees conflict hints without expanding.
function suppInteractPills(name){
  const cautions=getAllSuppCautions(name);
  if(!cautions||!cautions.length)return'';
  // Use the deduped base-name count to match what the expanded section shows.
  const baseSet=new Set();cautions.forEach(c=>baseSet.add(c.severity+'||'+c.reason+'||'+_canonicalSuppName(c.with)));
  const cnt=baseSet.size;
  const hasAvoid=cautions.some(c=>c.severity==='avoid');
  const cls=hasAvoid?'danger':'';
  const label=hasAvoid?'Supp conflicts (do-not-stack)':'Supplement cautions';
  return`<span class="sc-si-chip ${cls}" title="${cnt} supplement${cnt!==1?'s':''} interact with this one">⚠ ${label} · ${cnt}</span>`;
}
function barClr(v){return v>=4?'var(--t1c)':v>=3?'var(--t2c)':v>=2?'var(--t3c)':'var(--t4c)';}
function bar(label,v){return`<div class="sc-bar-item"><div class="sc-bar-label">${label}</div><div class="sc-bar-track"><div class="sc-bar-fill" style="width:${v*20}%;background:${barClr(v)}"></div></div></div>`;}
function getColsPerRow(){const w=window.innerWidth;if(w<640)return 1;if(w<960)return 2;return 3;}
function _loadMoreBtn(tierId, total, shown, step){
  var page = (typeof step === 'number' && step > 0) ? step : 20;
  var pct = Math.max(0, Math.min(100, (shown/total)*100));
  return '<button type="button" class="tier-more" aria-expanded="false" onclick="loadMoreTier(this,\''+tierId+'\')" data-total="'+total+'" data-step="'+page+'">'
    +   '<span class="tier-more-l">'
    +     '<span class="tier-more-cta"><span class="tier-more-spin"></span><span class="tier-more-text">Show more</span></span>'
    +     '<span class="tier-more-progress">Showing <b class="tier-more-shown">'+shown+'</b> of <b>'+total+'</b><span class="tier-more-bar"><span class="tier-more-fill" style="width:'+pct.toFixed(1)+'%"></span></span></span>'
    +   '</span>'
    +   '<span class="tier-more-arr" aria-hidden="true">›</span>'
    + '</button>';
}
function loadMoreTier(btn,tierId){
  if(!btn)return;
  var sec=btn.closest('.tier-sec');
  if(!sec)return;
  var step=parseInt(btn.getAttribute('data-step'),10);
  if(!step||step<1)step=20;
  var hidden=sec.querySelectorAll('.sc.tier-hidden');
  var shown=0;
  hidden.forEach(function(c){if(shown<step){c.classList.replace('tier-hidden','tier-visible');shown++;}});
  var rem=sec.querySelectorAll('.sc.tier-hidden').length;
  if(!rem){btn.setAttribute('aria-expanded','true');btn.remove();return;}
  btn.setAttribute('aria-expanded','false');
  var total=parseInt(btn.dataset.total,10)||0;
  var visible=total-rem;
  var shownEl=btn.querySelector('.tier-more-shown');
  var fillEl=btn.querySelector('.tier-more-fill');
  if(shownEl) shownEl.textContent=visible;
  if(fillEl&&total) fillEl.style.width=((visible/total)*100).toFixed(1)+'%';
}
/* 2026-05-24: pagination for _artPick (article category filter).
   Same visual button as tier load-more, but reveals article cards (which use
   the .art-pill-hidden class) 20 at a time. */
function _loadMoreArtBtn(total, shown){
  var pct = Math.max(0, Math.min(100, (shown/total)*100));
  return '<button type="button" class="tier-more" aria-expanded="false" onclick="loadMoreArt(this)" data-total="'+total+'" data-step="20">'
    +   '<span class="tier-more-l">'
    +     '<span class="tier-more-cta"><span class="tier-more-spin"></span><span class="tier-more-text">Show more</span></span>'
    +     '<span class="tier-more-progress">Showing <b class="tier-more-shown">'+shown+'</b> of <b>'+total+'</b><span class="tier-more-bar"><span class="tier-more-fill" style="width:'+pct.toFixed(1)+'%"></span></span></span>'
    +   '</span>'
    +   '<span class="tier-more-arr" aria-hidden="true">›</span>'
    + '</button>';
}
function loadMoreArt(btn){
  if(!btn)return;
  var sec=btn.closest('.art-pill-sec')||btn.closest('.tier-sec');
  if(!sec)return;
  var step=parseInt(btn.getAttribute('data-step'),10);
  if(!step||step<1)step=20;
  var hidden=sec.querySelectorAll('.article-card.art-pill-hidden');
  var shown=0;
  hidden.forEach(function(c){if(shown<step){c.classList.remove('art-pill-hidden');shown++;}});
  var rem=sec.querySelectorAll('.article-card.art-pill-hidden').length;
  if(!rem){btn.setAttribute('aria-expanded','true');btn.remove();return;}
  btn.setAttribute('aria-expanded','false');
  var total=parseInt(btn.dataset.total,10)||0;
  var visible=total-rem;
  var shownEl=btn.querySelector('.tier-more-shown');
  var fillEl=btn.querySelector('.tier-more-fill');
  if(shownEl) shownEl.textContent=visible;
  if(fillEl&&total) fillEl.style.width=((visible/total)*100).toFixed(1)+'%';
}
function calcScore(s){const rd=s.r||1,so=s.o||1,sco=s.c||1,sd=s.d||1;return Math.round(s.e*7+s.s*4+rd*3+so*2+sco*2+sd*2);}
var cycleInfo=function(s){if(s.cycle)return s.cycle;var n=s.n.toLowerCase(),t=s.t,tag=(s.tag||'').toLowerCase(),tips=(s.tips||'').toLowerCase(),dose=(s.dose||'').toLowerCase();if(t==='t4')return 'Do not take. This supplement has documented safety risks.';if(tips.includes('cycle')||dose.includes('cycle'))return tips.includes('cycle')?s.tips:s.dose;if(n.includes('ashwagandha'))return 'Cycle 8-12 weeks on, 2-4 weeks off. Long-term safety beyond 3 months not well established.';if(n.includes('rhodiola'))return 'Cycle 6-8 weeks on, 2-4 weeks off. Effectiveness may diminish with continuous use.';if(n.includes('vitamin')||n.includes('magnesium')||n.includes('zinc')||n.includes('calcium')||n.includes('iron')||n.includes('selenium')||n.includes('iodine')||n.includes('folate')||n.includes('b12'))return 'Safe for continuous daily use. No cycling needed. Retest blood levels annually if correcting a deficiency.';if(tag.includes('gut')&&(n.includes('lactobacillus')||n.includes('bifidobacterium')||n.includes('probiotic')||n.includes('saccharomyces')))return 'Safe for continuous daily use. No cycling needed. Benefits may diminish if stopped.';if(n.includes('creatine')||n.includes('whey')||n.includes('protein')||n.includes('eaa')||n.includes('glycine')||n.includes('taurine'))return 'Safe for continuous daily use. No cycling needed. Well-studied for long-term safety.';if(n.includes('omega')||n.includes('fish oil')||n.includes('krill')||(n.includes('dha')&&!n.includes('gandha'))||n.includes('epa'))return 'Safe for continuous daily use. No cycling needed. Benefits reverse if stopped.';if(n.includes('melatonin'))return 'Use situationally, not nightly long-term. Best for jet lag or short-term sleep reset (2-4 weeks).';if(tag.includes('adaptogen')||n.includes('ginseng')||n.includes('eleuthero')||n.includes('schisandra'))return 'Cycle 6-8 weeks on, 2-4 weeks off. Not recommended for continuous long-term use.';if(n.includes('john')||n.includes('kava')||n.includes('valerian')||n.includes('black cohosh'))return 'Short-term use recommended (4-8 weeks). Consult a provider before extending.';if(tag.includes('fibre')||tag.includes('prebiotic')||n.includes('psyllium')||n.includes('inulin'))return 'Safe for continuous daily use. No cycling needed.';if(s.s>=4)return 'Generally safe for continuous use at recommended doses. No specific cycling protocol established.';if(s.s===3)return 'Use with caution long-term. Consider cycling 8-12 weeks on, 2-4 weeks off.';return 'Limited long-term safety data. Use for the shortest effective duration.';}
function eTier(s){const sc=calcScore(s);if(sc>=72)return 't1';if(sc>=60)return 't2';if(sc>=40)return 't3';return 't4';}
function first2(txt){const m=txt.match(/[^.!?]*[.!?]/g);if(!m||m.length<=2)return{preview:txt,rest:''};return{preview:m.slice(0,2).join(''),rest:m.slice(2).join('')};}
function interactBarScore(name){const ints=INTERACT_MAP[name];if(!ints||!ints.length)return 5;if(ints.some(i=>i.type==='avoid'))return 1;return 2;}
const ART_CAT_GRAD={guide:'linear-gradient(180deg,#2563EB,#1D4ED8)',breakthrough:'linear-gradient(180deg,#16A34A,#15803D)',myth:'linear-gradient(180deg,#EA580C,#C2410C)',safety:'linear-gradient(180deg,#DC2626,#B91C1C)',kids:'linear-gradient(180deg,#0D9488,#0F766E)'};
const ART_CAT_CLR={guide:'#2563EB',breakthrough:'#16A34A',myth:'#EA580C',safety:'#DC2626',kids:'#0D9488'};
const ART_CAT_LBL={guide:'Guide',breakthrough:'Breakthrough',myth:'Reality Check',safety:'Safety',kids:'Kids'};
/* Reverse map: article ID → supplement names */
let ARTICLE_SUPPS={};
function _rebuildArticleSupps(){ARTICLE_SUPPS={};Object.entries(ARTICLE_MAP).forEach(([name,arts])=>{arts.forEach(a=>{if(!ARTICLE_SUPPS[a.id])ARTICLE_SUPPS[a.id]=[];if(!ARTICLE_SUPPS[a.id].includes(name))ARTICLE_SUPPS[a.id].push(name);});});}
_rebuildArticleSupps();
// Prune ARTICLE_MAP entries that have neither an inline article node nor a
// standalone /a/ page in __ART_MANIFEST. The homepage no longer parses every
// article stub, so an empty DOM set must not wipe the map.
(function _pruneArticleMap(){if(typeof document==='undefined')return;const prune=()=>{if(typeof ARTICLE_MAP==='undefined')return;const valid=new Set();document.querySelectorAll('[id^="article-"]').forEach(el=>{const id=parseInt(el.id.replace('article-',''));if(!isNaN(id))valid.add(id);});try{const mf=window.__ART_MANIFEST||{};Object.keys(mf).forEach(function(k){const id=parseInt(k,10);if(!isNaN(id))valid.add(id);});}catch(_){}if(!valid.size)return;let pruned=0;Object.keys(ARTICLE_MAP).forEach(name=>{const before=ARTICLE_MAP[name].length;ARTICLE_MAP[name]=ARTICLE_MAP[name].filter(a=>valid.has(a.id));pruned+=(before-ARTICLE_MAP[name].length);if(!ARTICLE_MAP[name].length)delete ARTICLE_MAP[name];});if(pruned)_rebuildArticleSupps();try{_allArtsCache=null;}catch(e){}};if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',prune);else prune();})();
function suppCardForArticle(name){const s=_suppByName.get(name);if(!s)return'';const sc=calcScore(s),et=eTier(s),rd=s.r||1,scCls=sc>=72?'score-high':sc>=60?'score-mid':sc>=40?'score-low':'score-bad';const grad=sc>=60?'linear-gradient(180deg,#16A34A,#15803D)':sc>=40?'linear-gradient(180deg,#CA8A04,#A16207)':'linear-gradient(180deg,#DC2626,#B91C1C)';/* Render as an <a> pointing at the standalone supplement page so
   supplement-modal.js intercepts the click and opens the FULL detailed
   supplement page in an iframe overlay (drug interactions, brand
   quality, related conditions, sources — same experience as clicking
   a supplement from the index). The smaller inline #supp-modal isn't
   the right surface for this — it omits the deeper sections. */const _slug=_slcSlug(name);const _href=ssSuppHref(_slug);return`<a class="art-supp-card" href="${_href}" style="text-decoration:none;color:inherit"><div class="art-supp-score" style="background:${grad}"><div class="art-supp-score-num">${sc}</div><div class="art-supp-score-label">Score</div></div><div class="art-supp-body"><div class="art-supp-name">${escHtml(s.n)}</div><div class="art-supp-meta">Efficacy ${s.e}/5 · Safety ${s.s}/5 · ${escHtml(s.tag.split(' · ').slice(0,2).join(' · '))}</div></div></a>`;}
/* v2 article renderer — outputs the .aend supplement-list block from
   mockups/mockup-article-layout-v6.html. Each row: tier-colored score badge +
   name + meta line + tier label + arrow. Same supplement.html deep-link
   so supplement-modal.js still intercepts the click. */
function articleSuppsHtml(articleId){
  const names=ARTICLE_SUPPS[articleId];
  if(!names||!names.length)return'';
  const rows=names.map(function(n){
    const s=_suppByName.get(n);
    if(!s)return'';
    const sc=calcScore(s);
    const et=eTier(s);
    const slug=_slcSlug(n);
    const href=ssSuppHref(slug);
    const tag=(s.tag||'').split(' · ').slice(0,2).join(' · ');
    const tierNum=et==='t1'?'1':et==='t2'?'2':et==='t3'?'3':'4';
    return '<a class="supp-row '+et+'" href="'+href+'">'
      +'<span class="supp-row-s">'+sc+'</span>'
      +'<div class="supp-row-body">'
      +'<div class="supp-row-name">'+escHtml(s.n)+'</div>'
      +'<div class="supp-row-meta">Efficacy '+s.e+'/5 · Safety '+s.s+'/5'+(tag?' · '+escHtml(tag):'')+'</div>'
      +'</div>'
      +'<span class="supp-row-tier">Tier '+tierNum+'</span>'
      +'<span class="supp-row-arrow">→</span>'
      +'</a>';
  }).join('');
  const label=names.length===1?'1 supplement':names.length+' supplements';
  return '<div class="aend"><div class="aend-k"><span>Supplements in this article</span><span class="aend-k-r">'+label+'</span></div><div class="supp-list">'+rows+'</div></div>';
}
/* v2 Bottom Line — replaces the old "Key Points" card. Outputs the .bl
   left-bar treatment from mockups/mockup-article-layout-v6.html. articleData is
   optional curated content { eyebrow, verdict, bullets:[], pills:[] };
   when omitted, auto-extract verdict + bullets from the body's first
   prose paragraph (skipping "Sensitive populations" callouts). */
function articleBottomLineHtml(body,articleData){
  let eyebrow='The Bottom Line';
  let verdict='';
  let bullets=[];
  let pills=[];
  if(articleData&&articleData.bottomLine){
    const bl=articleData.bottomLine;
    if(bl.eyebrow)eyebrow=bl.eyebrow;
    if(bl.verdict)verdict=bl.verdict;
    if(Array.isArray(bl.bullets))bullets=bl.bullets.slice(0,3);
    if(Array.isArray(bl.pills))pills=bl.pills.slice(0,2);
  }
  if(!verdict){
    const ps=Array.from(body.querySelectorAll('p'));
    const firstP=ps.find(function(p){
      if(p.closest&&p.closest('.sens-pop'))return false;
      const txt=p.textContent.trim();
      if(/^Sensitive populations:/i.test(txt))return false;
      return txt.length>40;
    });
    if(!firstP)return'';
    const text=firstP.textContent.trim();
    const sentences=text.replace(/([.!?])\s+([A-Z“‘"])/g,'$1\n$2').split('\n').map(function(s){return s.trim();}).filter(function(s){return s.length>25;});
    if(!sentences.length)return'';
    verdict=sentences[0];
    bullets=sentences.slice(1,4);
  }
  const bullHtml=bullets.map(function(b){return '<li class="bl-li">'+(typeof b==='string'?escHtml(b):escHtml(b.text||''))+'</li>';}).join('');
  const pillHtml=pills.length?('<div class="bl-foot">'+pills.map(function(p){return '<span class="bl-foot-pill">'+(typeof p==='string'?escHtml(p):escHtml(p.text||''))+'</span>';}).join('')+'</div>'):'';
  return '<div class="bl"><div class="bl-k">'+escHtml(eyebrow)+'</div>'
    +'<p class="bl-v">'+escHtml(verdict)+'</p>'
    +(bullHtml?'<ul class="bl-list">'+bullHtml+'</ul>':'')
    +pillHtml
    +'</div>';
}
/* Back-compat: _renderArticleInline still calls articleKeyPointsHtml. Route
   it through the v2 Bottom Line renderer. */
function articleKeyPointsHtml(body){return articleBottomLineHtml(body,null);}
/* Legacy implementation kept for reference; renamed out of the call path. */
function _legacy_articleKeyPointsHtml_unused(body){const firstP=body.querySelector('p');if(!firstP)return'';const text=firstP.textContent.trim();const parts=text.replace(/([.!?])\s+([A-Z\u201c\u2018\u0022])/g,'$1\n$2').split('\n').map(s=>s.trim()).filter(s=>s.length>25);if(!parts.length)return'';const items=parts.slice(0,3).map((s,i)=>`<li class="art-kp-item"><span class="art-kp-num">${i+1}</span><span>${s}</span></li>`).join('');return`<div class="art-kp-card"><div class="art-kp-label">Key Points</div><ul class="art-kp-list">${items}</ul></div>`;}
function articleSuppsTopHtml(id){const names=ARTICLE_SUPPS[id];if(!names||!names.length)return'';const icon=`<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M9 3H5a2 2 0 00-2 2v4m4-4h6l6 6v12a2 2 0 01-2 2H9a2 2 0 01-2-2V5a2 2 0 012-2z"/></svg>`;return`<div class="art-supps-top"><div class="art-supps-top-label">${icon}Supplement${names.length>1?'s':''} in this article</div><div class="art-supps-grid">${names.map(n=>suppCardForArticle(n)).join('')}</div></div>`;}
let _allArtsCache=null;
function _buildAllArts(){if(_allArtsCache)return _allArtsCache;const m={};Object.values(ARTICLE_MAP).forEach(arts=>arts.forEach(a=>{m[a.id]=a;}));_allArtsCache=m;return m;}
function getRelatedArticles(articleId,max){max=max||4;const allArts=_buildAllArts();const thisArt=allArts[articleId];const thisSupps=ARTICLE_SUPPS[articleId]||[];const scores={};thisSupps.forEach(name=>{(ARTICLE_MAP[name]||[]).forEach(a=>{if(a.id!==articleId)scores[a.id]=(scores[a.id]||0)+2;});});if(thisArt)Object.values(allArts).forEach(a=>{if(a.id!==articleId&&a.c===thisArt.c)scores[a.id]=(scores[a.id]||0)+1;});return Object.entries(scores).filter(([,s])=>s>0).sort((a,b)=>b[1]-a[1]).slice(0,max).map(([id])=>allArts[parseInt(id)]).filter(Boolean);}
/* v2 related articles — outputs the .aend .rel-list block from
   mockups/mockup-article-layout-v6.html. Each row: colored category eyebrow +
   title + arrow. data-cat is the article's c code so the CSS picks
   the right per-category color. */
function articleRelatedHtml(articleId){
  const arts=getRelatedArticles(articleId);
  if(!arts.length)return'';
  const rows=arts.map(function(a){
    const cat=a.c||'';
    const catLbl=ART_CAT_LBL[cat]||'';
    return '<div class="rel-row" role="link" tabindex="0" onclick="goArticle('+a.id+',event)" onkeydown="if(event.key===\'Enter\'||event.key===\' \'){event.preventDefault();goArticle('+a.id+',event);}">'
      +'<div class="rel-row-body">'
      +'<div class="rel-row-cat" data-cat="'+escAttr(cat)+'">'+escHtml(catLbl)+(a.m?' · '+a.m+' min':'')+'</div>'
      +'<div class="rel-row-title">'+escHtml(a.t)+'</div>'
      +'</div>'
      +'<span class="rel-row-arrow">→</span>'
      +'</div>';
  }).join('');
  const label=arts.length===1?'1 related':arts.length+' related';
  return '<div class="aend"><div class="aend-k"><span>Related articles</span><span class="aend-k-r">'+label+'</span></div><div class="rel-list">'+rows+'</div></div>';
}
let _currentSuppName=null;
/* 2026-05-21 — Legacy openSuppModal/closeSuppModal removed. The old inline
   #supp-modal rendered a stripped-down card design that diverged from the
   canonical supplement.html page. Both functions are now thin delegates onto
   window.SSModal (supplement-modal.js) which renders the live supplement page
   as an iframe modal — same UX as clicking a card from the list. Any caller
   still using these names gets the correct, current modal transparently.
   The matching #supp-modal markup in index.html has been deleted. */
function openSuppModal(name){
  const s = _suppByName.get(name);
  if (!s) return;
  _currentSuppName = name;
  const slug = (window.SS && window.SS.slugify)
    ? window.SS.slugify(name)
    : String(name).toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
  if (window.SSModal && typeof window.SSModal.open === 'function'){
    window.SSModal.open(slug);
    return;
  }
  // Final fallback if SSModal failed to load: direct navigation to the standalone page.
  if (slug) location.href = ssSuppHref(slug);
}
function closeSuppModal(){
  if (window.SSModal && typeof window.SSModal.close === 'function') window.SSModal.close();
  _currentSuppName = null;
}
/* 2026-05-21 — ~6 KB of legacy openSuppModal / closeSuppModal implementation
   removed from this position. The old function built HTML and injected it
   into #supp-modal-body — both of which no longer exist. The new delegates
   above route through window.SSModal (supplement-modal.js → iframe loading
   supplement.html), which is the modal the rest of the site uses. If you
   need the previous behaviour for any reason, recover from git history. */
/* ===== Share button on the supplement modal — same UX as article share =====
   Mobile (iOS/Android): native share sheet via navigator.share.
   Desktop: copy the deep-link URL to clipboard, flash the button + toast. */
function _showSuppShareToast(msg){const t=document.getElementById('supp-share-toast');if(!t)return;t.innerHTML='<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>'+escHtml(String(msg||''));t.classList.add('show');clearTimeout(_showSuppShareToast._t);_showSuppShareToast._t=setTimeout(()=>{t.classList.remove('show');},1800);}
function shareSupp(){const name=_currentSuppName;if(!name)return;const slug=_slcSlug?_slcSlug(name):String(name).toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');/* Deep-link to the standalone supplement page so the recipient gets
   the full supplement detail, not just an index modal. */const url=new URL(ssSuppHref(slug), location.origin).href;const shareData={title:name+' — SupplementScore',text:name+' — evidence-based score and protocol via SupplementScore',url:url};const btn=document.getElementById('supp-share-btn');const flashCopied=()=>{if(btn){btn.classList.add('copied');setTimeout(()=>btn.classList.remove('copied'),1400);}};const copyFallback=()=>{if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(url).then(()=>{_showSuppShareToast('Link copied');flashCopied();}).catch(()=>{_legacyCopy(url);_showSuppShareToast('Link copied');flashCopied();});}else{_legacyCopy(url);_showSuppShareToast('Link copied');flashCopied();}};if(navigator.share&&/Mobi|Android|iPhone|iPad/.test(navigator.userAgent)){navigator.share(shareData).catch(err=>{if(err&&err.name!=='AbortError')copyFallback();});}else{copyFallback();}}
/* Find Sources section, shrink text, linkify citations → returns the sources wrapper div or null */
/* ============================================================
   v2 article helpers — TOC, section wrap, trust strip, category-to-accent
   mapper. All scoped to the v2 article layout (mockups/mockup-article-layout-v6.html).
   ============================================================ */
/* Map the .article-cat text in source HTML (or the article's c code from
   ARTICLE_MAP) to a v2 accent key. */
function _v2AccentKeyFromCatText(txt){
  if(!txt)return'stack';
  const t=String(txt).toLowerCase().trim();
  if(/safety/.test(t))return'safety';
  if(/reality|myth/.test(t))return'myth';
  if(/breakthrough|research update/.test(t))return'breakthrough';
  if(/kids|teen|infant/.test(t))return'kids';
  if(/stack/.test(t))return'stack';
  if(/quick read/.test(t))return'quickread';
  if(/guide|featured/.test(t))return'guide';
  return'stack';
}
function _v2AccentKeyFromCode(c){
  if(!c)return'stack';
  switch(c){
    case'safety':return'safety';
    case'myth':return'myth';
    case'breakthrough':return'breakthrough';
    case'kids':return'kids';
    case'guide':return'guide';
    case'quickread':return'quickread';
    default:return'stack';
  }
}
/* Word-count -> minutes, ~200 wpm, rounded to a sensible label. */
function _v2ReadTime(text){
  if(!text)return 1;
  const words=String(text).trim().split(/\s+/).filter(Boolean).length;
  return Math.max(1,Math.round(words/200));
}
/* Generate a stable section id from heading text. */
function _v2SlugifySec(s){
  return String(s||'').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,60)||'section';
}
/* Build a .toc block by scanning the body for h3 elements. Skips the
   "Sources" heading. Each h3 gets an id (article-sec-N if not already
   set). Per-section read time is computed from the words between this
   h3 and the next. */
function articleTocHtml(body){
  if(!body)return'';
  const h3s=Array.from(body.querySelectorAll('h3')).filter(function(h){
    const t=h.textContent.trim();
    return t&&t!=='Sources';
  });
  if(h3s.length<2)return'';
  let totalMin=0;
  const items=h3s.map(function(h,i){
    if(!h.id)h.id='article-sec-'+(i+1);
    let text='';
    let cur=h.nextSibling;
    while(cur){
      if(cur.nodeType===1&&cur.tagName==='H3')break;
      if(cur.nodeType===1)text+=' '+(cur.textContent||'');
      cur=cur.nextSibling;
    }
    const min=_v2ReadTime(text);
    totalMin+=min;
    const num=String(i+1).padStart(2,'0');
    const onCls=i===0?' on':'';
    return '<li class="toc-li'+onCls+'"><a href="#'+escAttr(h.id)+'"><span class="toc-num">'+num+'</span><span>'+escHtml(h.textContent.trim())+'</span><span class="toc-time">'+min+' min</span></a></li>';
  }).join('');
  const meta=h3s.length+' sections · '+totalMin+' min';
  return '<div class="toc"><div class="toc-k"><span>On this page</span><span class="toc-k-r">'+meta+'</span></div><ul class="toc-list">'+items+'</ul></div>';
}
/* For each h3 (except Sources), wrap it + its following content up to the
   next h3 in a <section class="sec"> with a floating .sec-n number and a
   .sec-meta line. We mutate the DOM in place. */
function articleSectionWrapHtml(body){
  if(!body)return;
  const h3s=Array.from(body.querySelectorAll('h3')).filter(function(h){
    return h.textContent.trim()&&h.textContent.trim()!=='Sources';
  });
  h3s.forEach(function(h,i){
    if(h.closest('.sec'))return;
    if(!h.id)h.id='article-sec-'+(i+1);
    const num=String(i+1).padStart(2,'0');
    const sec=document.createElement('section');
    sec.className='sec';
    /* Gather following siblings up to the next h3, the sources wrapper, or
       any v2 .aend block (in case those have already been injected). */
    const collected=[];
    let cur=h.nextSibling;
    while(cur){
      if(cur.nodeType===1){
        const tag=cur.tagName;
        if(tag==='H3')break;
        const cls=cur.className||'';
        if(typeof cls==='string'&&(cls.indexOf('aend')>=0||cls.indexOf('art-sources')>=0))break;
        /* Also stop if this element contains a Sources h3 (the legacy
           Sources wrapper is a plain styled div with no class). */
        if(cur.querySelector){
          const inner=cur.querySelector('h3');
          if(inner&&inner.textContent.trim()==='Sources')break;
        }
      }
      const next=cur.nextSibling;
      collected.push(cur);
      cur=next;
    }
    /* Build replacement. */
    const wordsText=collected.map(function(n){return n.textContent||'';}).join(' ');
    const min=_v2ReadTime(wordsText);
    /* Count sources inline in this section — looking for <a href> within. */
    let srcCount=0;
    collected.forEach(function(n){
      if(n.nodeType===1){
        srcCount+=n.querySelectorAll?n.querySelectorAll('a.src-link, a[href*="pubmed"], a[href*="doi.org"]').length:0;
      }
    });
    /* New h2 (sec-h) replaces old h3. */
    const h2=document.createElement('h2');
    h2.className='sec-h';
    h2.id=h.id;
    h2.textContent=h.textContent;
    /* 2026-05-24 — per-section min/sources sub-meta line removed per user
       request ("remove all 'min' from within the article. It's fine to keep
       it at the top where it shows the total minutes"). The total read time
       still renders in the trust strip above the article; the per-section
       breakdown still renders in the inline TOC. The body just got noisier
       under each H2 without adding new information. */
    const secN=document.createElement('span');
    secN.className='sec-n';
    secN.textContent=num;
    sec.appendChild(secN);
    sec.appendChild(h2);
    collected.forEach(function(n){sec.appendChild(n);});
    h.parentNode.replaceChild(sec,h);
  });
}
/* Build the trust strip from the article's source DOM. Pulls read-time
   from the legacy .article-meta line where possible, otherwise estimates
   from body word count. Counts <li> sources for "studies cited". Evidence
   bars are a coarse heuristic: 4 = >=20 sources & breakthrough/guide,
   3 = >=10 sources, 2 = >=5, 1 = otherwise. */
function articleTrustHtml(src,catKey){
  if(!src)return'';
  let readMin=null;
  const metaEl=src.querySelector('.article-meta');
  if(metaEl){
    const m=metaEl.textContent.match(/(\d+)\s*min/i);
    if(m)readMin=parseInt(m[1],10);
  }
  if(!readMin){
    const txt=src.textContent||'';
    readMin=_v2ReadTime(txt);
  }
  const ol=Array.from(src.querySelectorAll('h3')).find(function(h){return h.textContent.trim()==='Sources';});
  const olEl=ol?ol.parentElement.querySelector('ol'):null;
  const srcCount=olEl?olEl.querySelectorAll('li').length:0;
  /* Evidence bars 1..4 */
  let bars=1;
  if(srcCount>=5)bars=2;
  if(srcCount>=10)bars=3;
  if(srcCount>=20)bars=4;
  const barLbl=bars>=4?'Strong':bars>=3?'Solid':bars>=2?'Moderate':'Limited';
  const lr=articleReviewedDate(src);
  const revLbl=lr?('Reviewed · '+fmtReviewDate(lr)):'Reviewed by Editorial Board';
  const docSvg='<svg class="trust-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><path d="M14 2v6h6"/></svg>';
  let barsHtml='';
  for(let i=1;i<=4;i++)barsHtml+='<span'+(i<=bars?' class="on"':'')+'></span>';
  return '<div class="trust">'
    +'<span class="trust-item"><b>'+readMin+' min</b></span>'
    +(srcCount?'<span class="trust-item">'+docSvg+'<b>'+srcCount+'</b> studies cited</span>':'')
    +'<span class="trust-item"><span class="trust-bars">'+barsHtml+'</span><b>'+barLbl+'</b> evidence</span>'
    +'<span class="trust-rev">'+escHtml(revLbl)+'</span>'
    +'</div>';
}
/* Convert legacy inline "Sensitive populations" callouts (filled boxes
   with inline style attribute) into a left-bar treatment. We can't rely
   on a class selector because the legacy markup uses inline styles only.
   Detect by inner content (begins with "Sensitive populations:") and
   strip the offending styles. */
function articleConvertSensitivePops(body){
  if(!body)return;
  const candidates=body.querySelectorAll('div[style]');
  candidates.forEach(function(d){
    const strong=d.querySelector('strong');
    if(!strong)return;
    if(!/^Sensitive populations:/i.test(strong.textContent||''))return;
    d.removeAttribute('style');
    /* Strip strong's inline style too. */
    strong.removeAttribute('style');
    d.classList.add('sens-pop');
  });
}
function processArticleSources(container){
  let sourcesDiv=null;
  container.querySelectorAll('h3').forEach(h=>{if(h.textContent.trim()==='Sources')sourcesDiv=h.parentElement;});
  if(!sourcesDiv)return null;
  sourcesDiv.classList.add('art-sources');
  const ol=sourcesDiv.querySelector('ol');
  let totalSources=0,industryCount=0,coiCount=0;
  if(ol){
    ol.style.fontSize='0.68rem';ol.style.lineHeight='1.65';
    ol.querySelectorAll('li').forEach(li=>{
      totalSources++;
      const m=li.innerHTML.match(/\u201c([^\u201d]+)\u201d|"([^"]+)"/);
      if(m){
        const title=m[1]||m[2];
        const url='https://scholar.google.com/scholar?q='+encodeURIComponent(title);
        li.innerHTML=li.innerHTML.replace(m[0],
          m[0].charAt(0)+'<a href="'+url+'" target="_blank" rel="noopener noreferrer" class="src-link">'+title+'</a>'+m[0].charAt(m[0].length-1));
      }
      /* Phase 1 / Item #1: source-logo rendering \u2014 when a <li> declares data-source-key,
         prepend the matching logo + label so readers see WHICH source (NIH ODS / EFSA /
         Cochrane / openFDA / etc.) backs the citation. See sources/_schema.md. */
      const skey=(li.getAttribute('data-source-key')||'').toLowerCase();
      if(skey&&typeof SOURCE_LOGOS!=='undefined'&&SOURCE_LOGOS[skey]){
        const sm=SOURCE_LOGOS[skey];
        const tag='<span class="cite-src-tag" title="'+escAttr(sm.tip||sm.label)+'"><img src="source-logos/'+sm.logo+'" alt="" class="cite-src-logo">'+escHtml(sm.label)+'</span> ';
        li.insertAdjacentHTML('afterbegin',tag);
        li.classList.add('cite-has-src');
      }
      /* Phase 0 / Item #3: funding/COI flag rendering \u2014 see docs/citation-schema.md */
      const ftype=(li.getAttribute('data-funder-type')||'').toLowerCase();
      const funder=li.getAttribute('data-funder')||'';
      const coi=(li.getAttribute('data-coi')||'').toLowerCase();
      const isV2=!!(container.classList&&container.classList.contains('article-v2'))
              ||!!(container.closest&&container.closest('.article-v2'));
      if(ftype){
        li.classList.add('cite-fund-'+ftype);
        if(ftype==='industry'){
          industryCount++;
          const tip='Industry-funded'+(funder?' \u2014 '+funder:'')+'. Effect estimates from industry-funded supplement trials run ~20\u201330% larger on average than independent ones; weighted accordingly in our tier calls.';
          if(isV2){
            li.insertAdjacentHTML('beforeend',' <span class="src-tag industry" title="'+escAttr(tip)+'">industry-funded</span>');
          }else{
            li.insertAdjacentHTML('beforeend',' <span class="cite-fund-badge cite-fund-industry-badge" title="'+escAttr(tip)+'">industry-funded</span>');
          }
        }else if(ftype==='mixed'){
          const tip='Mixed funding'+(funder?' \u2014 '+funder:'')+'. Some industry support disclosed.';
          if(isV2){
            li.insertAdjacentHTML('beforeend',' <span class="src-tag mixed" title="'+escAttr(tip)+'">mixed funding</span>');
          }else{
            li.insertAdjacentHTML('beforeend',' <span class="cite-fund-badge cite-fund-mixed-badge" title="'+escAttr(tip)+'">mixed funding</span>');
          }
        }
      }
      if(coi==='true'||coi==='yes'){
        coiCount++;
        if(isV2){
          li.insertAdjacentHTML('beforeend',' <span class="src-tag coi" title="One or more authors disclosed a competing interest related to the supplement.">COI disclosed</span>');
        }else{
          li.insertAdjacentHTML('beforeend',' <span class="cite-fund-badge cite-coi-badge" title="One or more authors disclosed a competing interest related to the supplement.">COI disclosed</span>');
        }
      }
    });
  }
  /* In v2 mode, wrap the legacy block in the .aend / .sources-list structure
     from mockups/mockup-article-layout-v6.html. The original h3 and ol are hidden by
     the v2 CSS (`.article-v2 .art-sources h3 { display:none }`); we render a
     parallel .sources-list with the same li nodes copied in. */
  try{
    const inV2=!!(sourcesDiv.closest&&sourcesDiv.closest('.article-v2'));
    if(inV2&&ol&&!sourcesDiv.querySelector('.sources-list')){
      const lis=Array.from(ol.querySelectorAll('li')).map(function(li){return li.outerHTML;}).join('');
      const peer=totalSources===1?'1 peer-reviewed':totalSources+' peer-reviewed';
      const footParts=[];
      footParts.push('Reviewed against <b>'+totalSources+' peer-reviewed source'+(totalSources===1?'':'s')+'</b>');
      if(industryCount)footParts.push(industryCount+' industry-funded stud'+(industryCount===1?'y':'ies')+' flagged');
      else footParts.push('0 industry-funded');
      if(coiCount)footParts.push(coiCount+' author COI disclosed');
      else footParts.push('No conflicts of interest among reviewers.');
      const foot='<div class="sources-foot">'+footParts.join(' \u00b7 ')+'</div>';
      const aend='<div class="aend"><div class="aend-k"><span>Sources</span><span class="aend-k-r">'+peer+'</span></div><ol class="sources-list">'+lis+'</ol>'+foot+'</div>';
      sourcesDiv.insertAdjacentHTML('beforeend',aend);
    }
  }catch(_){}
  return sourcesDiv;
}
let _artReturnScrollY=0,_currentArticleId=null,_artNavList=[],_artNavStack=[];
function _buildArtNavList(){const out=[];document.querySelectorAll('[id^="article-"]').forEach(el=>{const m=el.id.match(/^article-(\d+)$/);if(m)out.push(parseInt(m[1],10));});return out.sort((a,b)=>a-b);}
function goArticle(id,ev,_skipStackPush){
  const _ev=ev||(typeof window!=='undefined'?window.event:null);
  if(_ev&&_ev.stopPropagation)_ev.stopPropagation();
  /* Standalone pages are listed in a/manifest.js. The homepage used to carry
     a hidden stub per article just so this lookup could find the URL. */
  var _href='';
  try{
    var _mf=window.__ART_MANIFEST;
    var _file=_mf&&(_mf[id]||_mf[String(id)]);
    if(_file)_href='a/'+_file;
  }catch(_){}
  const src=document.getElementById('article-'+id);
  if(!_href&&src){
    try{
      var _rm=src.querySelector('a.ar-readmore[href], a[href^="a/"], a[href^="/a/"]');
      if(_rm&&_rm.getAttribute('href'))_href=_rm.getAttribute('href');
    }catch(_){}
  }
  if(_href){ window.location.href=_href; return; }
  if(!src)return;
  /* Falls through to the inline modal only when no /a/ page exists. */
  const modal=document.getElementById('art-modal');
  if(!modal)return;
  const isOpen=modal.classList.contains('open');
  if(!isOpen){
    _artReturnScrollY=window.pageYOffset;
    if(!_artNavList.length)_artNavList=_buildArtNavList();
    _artNavStack=[];
    try{if(window.parent&&window.parent!==window)window.parent.postMessage({type:'ss-art-modal',state:'open'},'*');}catch(_){}
  }else if(_currentArticleId&&_currentArticleId!==id&&!_skipStackPush){
    _artNavStack.push(_currentArticleId);
  }
  _currentArticleId=id;
  const body=document.getElementById('art-modal-body');
  if(!body)return;
  const artInner=src.querySelector('[style*="padding"]')||src;
  body.innerHTML=artInner.innerHTML;
  /* v2: scope new layout via .article-v2 class + per-archetype accent. */
  body.classList.add('article-v2');
  modal.classList.add('v2-chrome');
  /* Pick accent: try ARTICLE_MAP c-code first (more reliable), then fall
     back to the .article-cat text on the source. */
  let accentKey='stack';
  try{
    const am=_buildAllArts();
    if(am[id]&&am[id].c)accentKey=_v2AccentKeyFromCode(am[id].c);
    else{
      const catEl=body.querySelector('.article-cat');
      if(catEl)accentKey=_v2AccentKeyFromCatText(catEl.textContent);
    }
  }catch(_){}
  body.setAttribute('data-accent',accentKey);
  /* Remove legacy back button. */
  const backBtn=body.querySelector('button');
  if(backBtn&&backBtn.textContent.includes('Back'))backBtn.remove();
  /* Restyle the original .article-cat as .cat eyebrow. */
  const catEl=body.querySelector('.article-cat');
  if(catEl){catEl.classList.add('cat');catEl.removeAttribute('style');}
  /* Promote the article h2 to .h1 typography. */
  const h2El=body.querySelector('h2');
  if(h2El){h2El.classList.add('v2-h1');h2El.removeAttribute('style');}
  /* Convert legacy sensitive-population callouts to left-bar treatment. */
  articleConvertSensitivePops(body);
  /* Inject the trust strip after the title. */
  const trustHtml=articleTrustHtml(src,accentKey);
  if(h2El&&trustHtml){h2El.insertAdjacentHTML('afterend',trustHtml);}
  /* Bottom Line right after trust. */
  const blHtml=articleBottomLineHtml(body,null);
  const trustEl=body.querySelector('.trust');
  if(blHtml){
    if(trustEl)trustEl.insertAdjacentHTML('afterend',blHtml);
    else if(h2El)h2El.insertAdjacentHTML('afterend',blHtml);
    else body.insertAdjacentHTML('afterbegin',blHtml);
  }
  /* TOC inline. */
  const tocHtml=articleTocHtml(body);
  if(tocHtml){
    const blEl=body.querySelector('.bl');
    if(blEl)blEl.insertAdjacentHTML('afterend',tocHtml);
  }
  /* Wrap each h3 (except Sources) as a .sec block with a floating number. */
  articleSectionWrapHtml(body);
  /* End sections: supplements, related, sources — in that order, after body
     content but before any other trailing elements. */
  const suppsHtml=articleSuppsHtml(id);
  const sourcesDiv=processArticleSources(body);
  if(suppsHtml){
    if(sourcesDiv)sourcesDiv.insertAdjacentHTML('beforebegin',suppsHtml);
    else body.insertAdjacentHTML('beforeend',suppsHtml);
  }
  const relHtml=articleRelatedHtml(id);
  if(relHtml){
    if(sourcesDiv)sourcesDiv.insertAdjacentHTML('beforebegin',relHtml);
    else body.insertAdjacentHTML('beforeend',relHtml);
  }
  if(sourcesDiv)body.appendChild(sourcesDiv);
  /* Flag inaccuracy: keep the legacy openFeedback() trigger but tuck it into
     the sources .aend footer area so it doesn't break the typographic flow.
     The trust strip already surfaces the reviewed date — no need to double up. */
  try{
    const _flagBtn='<button type="button" class="article-flag-btn" onclick="openFeedback(\'article\',\''+id+'\')" style="margin-left:auto">Flag inaccuracy</button>';
    const lastAend=body.querySelector('.aend:last-child .sources-foot')||body.querySelector('.aend:last-child');
    if(lastAend){lastAend.insertAdjacentHTML('beforeend',' '+_flagBtn);}
  }catch(_){}
  _updateArtNav();
  if(!isOpen){modal.classList.add('open');document.body.style.overflow='hidden';}
  modal.scrollTop=0;
  _setArticleHash(id);
}
function closeArtModal(){
  /* 1) Article-to-article navigation: pop the in-article back-stack and
        re-render the previous article. Unchanged from the original. */
  if(_artNavStack.length){
    const prev=_artNavStack.pop();
    if(document.getElementById('article-'+prev)){
      goArticle(prev,null,true);
      return;
    }
  }

  /* 2) Tear down the article modal itself. */
  const m=document.getElementById('art-modal');
  if(m){
    m.classList.remove('open');
    m.classList.remove('v2-chrome');
  }
  document.body.style.overflow='';
  window.scrollTo({top:_artReturnScrollY,behavior:'instant'});
  _currentArticleId=null;
  _artNavStack=[];
  try{
    if(location.hash&&/^#article-\d+$/.test(location.hash)){
      history.replaceState(null,'',location.pathname+location.search);
    }
  }catch(e){}
  try{
    if(window.parent&&window.parent!==window){
      window.parent.postMessage({type:'ss-art-modal',state:'close'},'*');
    }
  }catch(_){}

  /* 3) Site-wide modal back-stack (2026-05-13).
        Now that the article modal is closed, ask SSModalStack if there's a
        previous modal to restore. The common case is article-from-supplement:
        the user opened a "Further Reading" article from a supplement modal;
        we pushed { type:'supplement', slug } at click time, so here we pop
        and re-open via window.SSModal.open(slug). */
  try{
    if(window.SSModalStack){
      var prevEntry = window.SSModalStack.pop();
      if(prevEntry){
        /* Skip restoration if the same modal is already visible (e.g. the
           supplement modal survived the page navigation and is sitting
           underneath the just-closed article). Avoids a needless reload of
           the iframe. */
        var alreadyOpen = false;
        if(prevEntry.type==='supplement'){
          var ssm = document.querySelector('.ssm.open');
          if(ssm){
            var sp = new URLSearchParams(location.search);
            var visibleSlug = sp.get('supplement')
              || (history.state && history.state.ssm) || null;
            if(visibleSlug === prevEntry.slug) alreadyOpen = true;
          }
        }
        if(!alreadyOpen){
          window.SSModalStack.reopen(prevEntry);
        }
      } else {
        /* 4) Safety net: stack was empty, but the URL still carries
              ?supplement=<slug>. Means the user came in via a deep link
              (or supplement-modal.js's auto-open didn't get a chance to
              push). Re-open from the URL so the user still lands back on
              their supplement instead of the bare index. */
        var sp2 = new URLSearchParams(location.search);
        var slugFromUrl = sp2.get('supplement');
        if(slugFromUrl && window.SSModal && typeof window.SSModal.open==='function'){
          var ssmEl = document.querySelector('.ssm.open');
          if(!ssmEl) window.SSModal.open(slugFromUrl);
        }
      }
    }
  }catch(_){}
}
function _setArticleHash(id){try{history.replaceState(null,'','#article-'+id);}catch(e){}}
function _showShareToast(msg){const t=document.getElementById('art-share-toast');if(!t)return;t.innerHTML='<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>'+escHtml(String(msg||''));t.classList.add('show');clearTimeout(_showShareToast._t);_showShareToast._t=setTimeout(()=>{t.classList.remove('show');},1800);}
function shareArticle(){const id=_currentArticleId;if(!id)return;const body=document.getElementById('art-modal-body');const titleEl=body?body.querySelector('h2'):null;const title=titleEl?titleEl.textContent.trim():'Supplement Score';const url=location.origin+location.pathname+'#article-'+id;const shareData={title:title,text:title+' — via Supplement Score',url:url};const btn=document.getElementById('art-share-btn');const flashCopied=()=>{if(btn){btn.classList.add('copied');setTimeout(()=>btn.classList.remove('copied'),1400);}};const copyFallback=()=>{if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(url).then(()=>{_showShareToast('Link copied');flashCopied();}).catch(()=>{_legacyCopy(url);_showShareToast('Link copied');flashCopied();});}else{_legacyCopy(url);_showShareToast('Link copied');flashCopied();}};if(navigator.share&&/Mobi|Android|iPhone|iPad/.test(navigator.userAgent)){navigator.share(shareData).catch(err=>{if(err&&err.name!=='AbortError')copyFallback();});}else{copyFallback();}}
function _legacyCopy(txt){try{const ta=document.createElement('textarea');ta.value=txt;ta.style.position='fixed';ta.style.opacity='0';document.body.appendChild(ta);ta.select();document.execCommand('copy');document.body.removeChild(ta);}catch(e){}}
function _articleCanOpen(id){var mf=window.__ART_MANIFEST;return !!((mf&&(mf[id]||mf[String(id)]))||document.getElementById('article-'+id));}
function _openHashArticle(){const m=location.hash.match(/^#article-(\d+)$/);if(m){const id=parseInt(m[1],10);setTimeout(()=>{if(_articleCanOpen(id))goArticle(id);},120);}}
if(document.readyState==='loading')window.addEventListener('DOMContentLoaded',_openHashArticle);else _openHashArticle();
window.addEventListener('hashchange',function(){const m=location.hash.match(/^#article-(\d+)$/);if(m){const id=parseInt(m[1],10);if(id!==_currentArticleId&&_articleCanOpen(id))goArticle(id);}else if(_currentArticleId&&!location.hash){closeArtModal();}});
function _updateArtNav(){const idx=_artNavList.indexOf(_currentArticleId);const p=document.getElementById('art-prev-btn');const n=document.getElementById('art-next-btn');if(p)p.disabled=idx<=0;if(n)n.disabled=idx<0||idx>=_artNavList.length-1;}
function artNavPrev(){const idx=_artNavList.indexOf(_currentArticleId);if(idx>0)goArticle(_artNavList[idx-1]);}
function artNavNext(){const idx=_artNavList.indexOf(_currentArticleId);if(idx>=0&&idx<_artNavList.length-1)goArticle(_artNavList[idx+1]);}
/* NOTE: modal/arrow keydown logic is now part of the consolidated handler at the bottom of this file. */
function artChipHtml(arts){if(!arts||!arts.length)return'';const n=arts.length;return'<span class="art-chip"><svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><path d="M14 2v6h6"/></svg>'+n+' Article'+(n>1?'s':'')+' available</span>';}
function artMiniHtml(arts){if(!arts||!arts.length)return'';return'<div class="art-list"><div class="art-list-h">Related article'+(arts.length>1?'s':'')+'</div>'+arts.map(a=>{var clr=ART_CAT_CLR[a.c]||'#155A50';return'<div class="art-mini" role="link" tabindex="0" onclick="goArticle('+a.id+',event)" onkeydown="if(event.key===\'Enter\'||event.key===\' \'){event.preventDefault();goArticle('+a.id+',event);}"><div class="art-mini-ic" style="background:'+clr+'1a;color:'+clr+'"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><path d="M14 2v6h6"/></svg></div><div class="art-mini-mid"><div class="art-mini-t">'+a.t+'</div><div class="art-mini-m" style="color:'+clr+'">'+ART_CAT_LBL[a.c]+'<span class="art-mini-dot">·</span>'+a.m+' min</div></div><div class="art-mini-arr">›</div></div>';}).join('')+'</div>';}
/* Card v2 (2026-04-29): minimal click-through. The detail modal handles depth.
   Renders an <a> so supplement-modal.js' click interception opens the modal. */
function _slcSlug(name){
  if (window.SS && typeof window.SS.slugify === 'function') return window.SS.slugify(name);
  return String(name||'').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
}
function _slcCaution(s, et, ints){
  if (et === 't4') return 'Tier 4 risk profile';
  if (!ints || !ints.length) return '';
  if (ints.length === 1) return (ints[0].med && ints[0].med.length <= 50) ? ints[0].med : '1 drug interaction';
  var avoid = ints.filter(function(i){ return i.type === 'avoid'; }).length;
  if (avoid && avoid === ints.length) return ints.length + ' avoid';
  return ints.length + ' drug interactions';
}
function renderCard(s, hidden){
  var sc   = calcScore(s);
  var et   = eTier(s);
  var slug = _slcSlug(s.n);
  var ints = INTERACT_MAP[s.n] || [];
  var cau  = _slcCaution(s, et, ints);
  var cauText = cau ? (et === 't4' ? cau : ('Interacts: ' + cau)) : '';
  var cauHtml = cauText ? '<span class="lc-cau">' + escHtml(cauText) + '</span>' : '';
  return '<a class="sc ' + et + (hidden || '') + '" href="' + ssSuppHref(slug) + '" data-tier="' + et + '">'
    +   '<div class="lc-score"><div class="lc-score-num">' + sc + '</div></div>'
    +   '<div class="lc-mid">'
    +     '<div class="lc-row1"><span class="lc-name">' + escHtml(s.n) + '</span><span class="lc-cats">' + escHtml(s.tag || '') + '</span></div>'
    +     '<div class="lc-row2">'
    +       '<span class="lc-desc">' + escHtml(s.desc || '') + '</span>'
    +       cauHtml
    +     '</div>'
    +   '</div>'
    +   '<div class="lc-arr">›</div>'
    + '</a>';
}
function renderAll(){const q=(document.getElementById('gs-inp')||{}).value||'';const initShow=10;
if(af==='unproven'){let items=S.filter(s=>eTier(s)==='t3'&&match(s,q)).sort((a,b)=>calcScore(b)-calcScore(a));const hasMore=items.length>10&&!q;const m=TIER_META.unproven||{};const banner=items.length?_filterBanner('Unproven',items.length+' supplement'+(items.length===1?'':'s'),m.desc||'',m.icon||'<circle cx="12" cy="12" r="10"/>','unproven'):'';document.getElementById('s-content').innerHTML=items.length?`<div class="tier-sec">${banner}<div class="scards">${items.map((s,i)=>renderCard(s,hasMore&&i>=initShow?' tier-hidden':'')).join('')}</div>${hasMore?_loadMoreBtn('unproven',items.length,initShow):''}</div>`:'<div class="empty">No supplements found.</div>';return;}
if(af==='az'){let items=S.filter(s=>match(s,q)).sort((a,b)=>a.n.localeCompare(b.n));const groups={};items.forEach(s=>{const letter=s.n.charAt(0).toUpperCase().replace(/[^A-Z]/,'#');if(!groups[letter])groups[letter]=[];groups[letter].push(s);});let html='';Object.keys(groups).sort((a,b)=>a==='#'?-1:b==='#'?1:a.localeCompare(b)).forEach(letter=>{const grp=groups[letter];html+=`<div class="az-letter-heading">${letter} <span style="font-size:12px;font-weight:400;color:var(--color-text-tertiary)">${grp.length}</span></div><div class="tier-sec"><div class="scards">${grp.map(s=>renderCard(s,'')).join('')}</div></div>`;});document.getElementById('s-content').innerHTML=html;return;}
const tiers=af==='all'?TIERS:TIERS.filter(t=>t.id===af);const singleTier=af!=='all';let html='';tiers.forEach(t=>{const items=S.filter(s=>t.id==='t3'?(s.tr&&match(s,q)):(eTier(s)===t.id&&match(s,q))).sort((a,b)=>calcScore(b)-calcScore(a));if(!items.length)return;const hasMore=items.length>10&&!q;let banner='';if(singleTier){const m=TIER_META[t.id]||{};banner=_filterBanner(escHtml(t.label),items.length+' supplement'+(items.length===1?'':'s'),m.desc||t.desc||'',m.icon||'<circle cx="12" cy="12" r="10"/>',t.id);}html+=`<div class="tier-sec">${banner}<div class="scards">${items.map((s,i)=>renderCard(s,hasMore&&i>=initShow?' tier-hidden':'')).join('')}</div>${hasMore?_loadMoreBtn(t.id,items.length,initShow):''}</div>`;});document.getElementById('s-content').innerHTML=html||'<div class="empty">No supplements match your search.</div>';}
/* A category pick waits three seconds, with the choice named where the
   list will appear. The list's height stays reserved so the page does
   not jump. A newer pick cancels the previous wait. */
var _listLoadToken=0;
var LIST_LOAD_MS=3000;
var LIST_LOAD_NOTE='Ranked by clinical evidence and safety.';
function _scrollListAfterLoad(top){
  if(window._ssSkipResultScroll){window._ssSkipResultScroll=false;return;}
  var reduce=window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  try{window.scrollTo({top:top,behavior:reduce?'auto':'smooth'});}
  catch(e){window.scrollTo(0,top);}
}
function _scrollListEl(el){
  if(!el)return;
  var nav=document.querySelector('.site-nav');
  var navH=72;
  if(nav){
    var ns=getComputedStyle(nav);
    var nr=nav.getBoundingClientRect();
    if((ns.position==='fixed'||ns.position==='sticky')&&nr.bottom>0&&nr.top<80)navH=nr.bottom;
  }
  var top=el.getBoundingClientRect().top+window.pageYOffset-(navH+16);
  if(top<0)top=0;
  var reduce=window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  try{window.scrollTo({top:top,behavior:reduce?'auto':'smooth'});}
  catch(e){window.scrollTo(0,top);}
}
function _listLoadHtml(message){
  return '<div class="ss-list-load" role="status" aria-live="polite" aria-busy="true">'
    +'<p class="ss-list-load-msg">'+escHtml(message)+'</p>'
    +'<p class="ss-list-load-sub">'+escHtml(LIST_LOAD_NOTE)+'</p>'
    +'<div class="ss-list-load-track" aria-hidden="true"><div class="ss-list-load-bar"></div></div>'
    +'</div>';
}
function _queueListLoad(message, render){
  var token=++_listLoadToken;
  var content=document.getElementById('s-content');
  if(!content){render();return;}
  var hold=content.offsetHeight;
  if(hold>0) content.style.minHeight=hold+'px';
  content.innerHTML=_listLoadHtml(message);
  setTimeout(function(){
    if(token!==_listLoadToken)return;
    window._ssSkipResultScroll=true;
    render();
    if(content.offsetHeight>hold) content.style.minHeight='';
  },LIST_LOAD_MS);
}
function setCatFilter(cat){if(!cat){af='az';renderAll();document.querySelectorAll('.sfbtn').forEach(b=>b.className='sfbtn');document.querySelectorAll('.sfbtn')[0].className='sfbtn on-az';return;}if(typeof _resolveGoal==='function'){var _g=_resolveGoal(cat);if(_g){_catPick(_g.id,true);return;}}_ddLabel('tier-filter','Tier\u2026');_ddLabel('az-filter','A\u2013Z');_ddLabel('pop-filter','Age & Sex');_ddLabel('art-filter','Research');document.querySelectorAll('.sfbtn').forEach(b=>b.className='sfbtn');af='cat';const q=(document.getElementById('srch')||{}).value||'';const rowLimit=20;let items=S.filter(s=>s.tag.toLowerCase().includes(cat.toLowerCase())&&match(s,q));items.sort((a,b)=>calcScore(b)-calcScore(a));const hasMore=items.length>20&&!q;const m=CAT_META[cat]||{};const banner=items.length?_filterBanner('Best for '+escHtml(_catLabel(cat)),items.length+' supplement'+(items.length===1?'':'s'),m.desc||'Supplements grouped by their primary benefit area.',m.icon||'<circle cx="12" cy="12" r="10"/>'):'';let html=`<div class="tier-sec">${banner}<div class="scards">${items.map((s,i)=>renderCard(s,hasMore&&i>=rowLimit?' tier-hidden':'')).join('')}</div>${hasMore?_loadMoreBtn('cat',items.length,rowLimit):''}</div>`;document.getElementById('s-content').innerHTML=items.length?html:'<div class="empty">No supplements found for this category.</div>';document.querySelectorAll('.sfbtn').forEach(b=>b.className='sfbtn');const content=document.getElementById('s-content');if(content){const stickyH=document.querySelector('.sticky-bar');const offset=stickyH?stickyH.getBoundingClientRect().bottom+12:128;const top=content.getBoundingClientRect().top+window.pageYOffset-offset;_scrollListAfterLoad(top);}}
var _initialLoad=true;
function setFilter(id,el){_ddLabel('cat-filter','Helps With');_ddLabel('az-filter','A\u2013Z');_ddLabel('tier-filter','Tier\u2026');_ddLabel('pop-filter','Age & Sex');_ddLabel('art-filter','Research');_ddActive(null);af=id;document.querySelectorAll('.sfbtn').forEach(b=>b.className='sfbtn');if(el)el.className=`sfbtn on-${id}`;renderAll();if(_initialLoad){_initialLoad=false;return;}const content=document.getElementById('s-content');if(content){const stickyH=document.querySelector('.sticky-bar');const offset=stickyH?stickyH.offsetHeight+76:120;const top=content.getBoundingClientRect().top+window.pageYOffset-offset;window.scrollTo({top:top,behavior:'smooth'});}}
function setAzFilter(val){if(!val)return;document.querySelectorAll('.sfbtn').forEach(b=>b.className='sfbtn');_ddLabel('cat-filter','Helps With');_ddLabel('tier-filter','Tier\u2026');_ddLabel('pop-filter','Age & Sex');_ddLabel('art-filter','Research');if(val==='all'){af='az';renderAll();}else{af='azpair';const letters=val.split('');const q=(document.getElementById('srch')||{}).value||'';let items=S.filter(s=>{const c=s.n.charAt(0).toUpperCase();return(c===letters[0]||c===letters[1])&&match(s,q);}).sort((a,b)=>a.n.localeCompare(b.n));const groups={};items.forEach(s=>{const l=s.n.charAt(0).toUpperCase();if(!groups[l])groups[l]=[];groups[l].push(s);});let html='';Object.keys(groups).sort().forEach(letter=>{const grp=groups[letter];html+=`<div class="az-letter-heading">${letter} <span style="font-size:12px;font-weight:400;color:var(--color-text-tertiary)">${grp.length}</span></div><div class="tier-sec"><div class="scards">${grp.map(s=>renderCard(s,'')).join('')}</div></div>`;});document.getElementById('s-content').innerHTML=html||'<div class="empty">No supplements found.</div>';}const content=document.getElementById('s-content');if(content){const stickyH=document.querySelector('.sticky-bar');const offset=stickyH?stickyH.offsetHeight+76:120;const top=content.getBoundingClientRect().top+window.pageYOffset-offset;window.scrollTo({top:top,behavior:'smooth'});}}
let _allTabInit=false;
const CATS=['Performance','Cognition','Sleep','Immunity','Cardiovascular','Joint','Mood','Gut','Metabolic','Inflammation','Skin','Bone','Energy','Hormonal','Neuropathy','Antioxidant','Weight','UTI','Migraine','Liver','Eye health','Pregnancy'];
/* Display names for the Goal dropdown, the selected chip, and the list
   heading. Filter keys above stay tied to supplement tags (a "Heart" chip
   still matches tags containing "Cardiovascular"). */
const CAT_LABELS={
  Performance:'Performance',Cognition:'Focus',Sleep:'Sleep',Immunity:'Immunity',
  Cardiovascular:'Heart',Joint:'Joints',Mood:'Mood',Gut:'Gut',Metabolic:'Metabolic',
  Inflammation:'Inflammation',Skin:'Skin',Bone:'Bone',Energy:'Energy',Hormonal:'Hormones',
  Neuropathy:'Neuropathy',Antioxidant:'Antioxidant',Weight:'Weight',UTI:'UTI',
  Migraine:'Migraine',Liver:'Liver','Eye health':'Eyes',Pregnancy:'Pregnancy'
};
function _catLabel(cat){return CAT_LABELS[cat]||cat;}
const AZ_PAIRS=[['A','B'],['C','D'],['E','F'],['G','H'],['I','J'],['K','L'],['M','N'],['O','P'],['Q','R'],['S','T'],['U','V'],['W','X'],['Y','Z']];
const POPULATIONS={
  infant_toddler:{label:'Infants & toddlers (0\u20133)',supps:['Vitamin D3','Iron','Probiotics','Omega-3 (EPA/DHA)','Algal DHA (vegan omega-3)','Zinc','Vitamin C (moderate dose)','Saccharomyces boulardii']},
  children:{label:'Children (4\u201312)',supps:['Multivitamins (healthy adults)','Vitamin D3','Omega-3 (EPA/DHA)','Algal DHA (vegan omega-3)','Iron','Probiotics','Calcium','Magnesium','Melatonin','Zinc','Vitamin C (moderate dose)','Fibre (general dietary)','Saccharomyces boulardii','B-complex (balanced)']},
  teens:{label:'Teens (13\u201317)',supps:['Creatine monohydrate','Whey protein','Vitamin D3','Omega-3 (EPA/DHA)','Iron','Magnesium','Zinc','B-complex (balanced)','Probiotics','Ashwagandha (KSM-66)','L-Theanine','Collagen peptides','Calcium','Vitamin C (moderate dose)','Melatonin','Folate (5-MTHF)']},
  men_adult:{label:'Men (18\u201349)',supps:['Creatine monohydrate','Whey protein','Vitamin D3','Omega-3 (EPA/DHA)','Magnesium','Zinc','Ashwagandha (KSM-66)','L-Theanine','CoQ10 (Ubiquinol)','Vitamin K2 (MK-7)','B-complex (balanced)','Probiotics','Fibre (general dietary)','Rhodiola rosea','Curcumin (bioavailable form)','Citrulline malate','Beta-Alanine','HMB (\u03b2-Hydroxy-\u03b2-methylbutyrate)','Multivitamins (healthy adults)','Boswellia serrata','NMN / NAD+ precursors','Saffron (Crocus sativus)','Tart cherry (Montmorency)','EAAs (Essential amino acids)','Acetyl-L-Carnitine (ALCAR)','Glycine','Astaxanthin','Vitamin C (moderate dose)','Vitamin B12']},
  women_adult:{label:'Women (18\u201349)',supps:['Iron','Folate (5-MTHF)','Vitamin D3','Magnesium','Calcium','Omega-3 (EPA/DHA)','B-complex (balanced)','Collagen peptides','Probiotics','Vitamin K2 (MK-7)','Ashwagandha (KSM-66)','L-Theanine','Maca (Lepidium meyenii)','Vitex / Chasteberry (Vitex agnus-castus)','Curcumin (bioavailable form)','Zinc','Biotin (low-dose, deficiency)','Multivitamins (healthy adults)','Saffron (Crocus sativus)','CoQ10 (Ubiquinol)','Evening primrose oil (EPO)','Astaxanthin','Vitamin C (moderate dose)','Vitamin B12','Melatonin','Glycine','Whey protein','Creatine monohydrate','Rhodiola rosea']},
  men_50_64:{label:'Men (50–64)',supps:['Vitamin D3','Omega-3 (EPA/DHA)','Magnesium','Creatine monohydrate','Whey protein','CoQ10 (Ubiquinol)','Vitamin K2 (MK-7)','Zinc','Saw palmetto (Serenoa repens)','Curcumin (bioavailable form)','Boswellia serrata','Vitamin B12','Berberine','Fibre (general dietary)','Psyllium husk (Plantago ovata)','Probiotics','B-complex (balanced)','Multivitamins (healthy adults)','Astaxanthin','Collagen peptides']},
  women_50_64:{label:'Women (50–64)',supps:['Vitamin D3','Calcium','Magnesium','Omega-3 (EPA/DHA)','Vitamin K2 (MK-7)','Collagen peptides','Creatine monohydrate','Whey protein','CoQ10 (Ubiquinol)','Vitamin B12','Curcumin (bioavailable form)','Boswellia serrata','Iron','Black cohosh (Cimicifuga racemosa)','Soy isoflavones','Berberine','Probiotics','Fibre (general dietary)','B-complex (balanced)','Multivitamins (healthy adults)','Astaxanthin','Psyllium husk (Plantago ovata)']},
  pregnant:{label:'Pregnant',supps:['Folate (5-MTHF)','Folic acid (synthetic)','Iron','Iodine','Choline','Omega-3 (EPA/DHA)','Algal DHA (vegan omega-3)','Vitamin D3','Calcium','Magnesium','Vitamin B12','Probiotics']},
  breastfeeding:{label:'Breastfeeding',supps:['Vitamin D3','Omega-3 (EPA/DHA)','Algal DHA (vegan omega-3)','Iodine','Choline','Iron','Vitamin B12','Calcium','Magnesium','Fenugreek (Trigonella foenum-graecum)','Probiotics','Folate (5-MTHF)','B-complex (balanced)']},
  perimenopause:{label:'Peri / Menopause',supps:['Vitamin D3','Calcium','Magnesium','Vitamin K2 (MK-7)','Omega-3 (EPA/DHA)','Black cohosh (Cimicifuga racemosa)','Red clover (Trifolium pratense)','Soy isoflavones','Ashwagandha (KSM-66)','Collagen peptides','Maca (Lepidium meyenii)','Evening primrose oil (EPO)','DHEA (Dehydroepiandrosterone)','Dong quai (Angelica sinensis)','Vitex / Chasteberry (Vitex agnus-castus)','Saffron (Crocus sativus)','B-complex (balanced)','Iron','Rhodiola rosea','L-Theanine','Melatonin','CoQ10 (Ubiquinol)']},
  senior_men:{label:'Senior men (65+)',supps:['Vitamin D3','Vitamin B12','Omega-3 (EPA/DHA)','Creatine monohydrate','Whey protein','HMB (\u03b2-Hydroxy-\u03b2-methylbutyrate)','Magnesium','CoQ10 (Ubiquinol)','Vitamin K2 (MK-7)','Zinc','Saw palmetto (Serenoa repens)','Curcumin (bioavailable form)','Probiotics','Fibre (general dietary)','B-complex (balanced)','Calcium','Boswellia serrata','Collagen type II (undenatured, UC-II)','Multivitamins (healthy adults)','NMN / NAD+ precursors','Acetyl-L-Carnitine (ALCAR)','Astaxanthin','Psyllium husk (Plantago ovata)']},
  senior_women:{label:'Senior women (65+)',supps:['Vitamin D3','Calcium','Vitamin B12','Omega-3 (EPA/DHA)','Magnesium','Vitamin K2 (MK-7)','Collagen peptides','Creatine monohydrate','Whey protein','HMB (\u03b2-Hydroxy-\u03b2-methylbutyrate)','CoQ10 (Ubiquinol)','Curcumin (bioavailable form)','Probiotics','Fibre (general dietary)','B-complex (balanced)','Boswellia serrata','Collagen type II (undenatured, UC-II)','Multivitamins (healthy adults)','Astaxanthin','Psyllium husk (Plantago ovata)','Saffron (Crocus sativus)','Zinc','Melatonin']}
};
const POP_META={
  infant_toddler:{lead:'Nutritional support for the earliest years',desc:'Essential nutrients for brain and immune development from birth to age 3. Always consult a paediatrician before supplementing.',icon:'<circle cx="12" cy="10" r="2.5"/><path d="M15 6V4M9 6V4M6 10c0-3 2-5 6-5s6 2 6 5v7c0 2-2 3-6 3s-6-1-6-3v-7zM8 13s1.5 2 4 2 4-2 4-2"/>'},
  children:{lead:'Growing bodies and minds',desc:'Supplements that support growth, cognition, and immunity in school-age children, plus common deficiencies like iron and vitamin D.',icon:'<circle cx="12" cy="9" r="3.5"/><path d="M5 21v-2a7 7 0 0114 0v2"/><path d="M9.5 9h.01M14.5 9h.01M10.5 11s.5 1 1.5 1 1.5-1 1.5-1"/>'},
  teens:{lead:'Puberty, athletics, and academic stress',desc:'Nutrients to support growing bodies, iron for menstruating teens, and safe performance support for young athletes.',icon:'<path d="M22 10v6M2 10l10-5 10 5-10 5z"/><path d="M6 12v5c0 1 3 3 6 3s6-2 6-3v-5"/>'},
  men_adult:{lead:'Performance, recovery, and daily wellness',desc:'Commonly used by adult men for muscle, energy, cognition, cardiovascular health, and long-term prevention.',icon:'<circle cx="12" cy="8" r="4"/><path d="M4 22v-1a8 8 0 0116 0v1"/>'},
  women_adult:{lead:'Cycle, mood, energy, and bone health',desc:'Addresses iron needs for menstruating women, hormonal balance, skin and hair, and long-term bone and cardiovascular health.',icon:'<circle cx="12" cy="8" r="4"/><path d="M4 22v-1a8 8 0 0116 0v1"/><path d="M7 4c0-2 2-3 5-3s5 1 5 3"/>'},
  men_50_64:{lead:'Midlife maintenance and prevention',desc:'Supports muscle preservation, cardiometabolic and prostate health, joints, and bone as men move through their 50s and early 60s.',icon:'<circle cx="12" cy="8" r="4"/><path d="M4 22v-1a8 8 0 0116 0v1"/>'},
  women_50_64:{lead:'Midlife, bone, and heart health',desc:'Supports bone density, cardiometabolic health, muscle maintenance, and the menopausal transition for women in their 50s and early 60s.',icon:'<circle cx="12" cy="8" r="4"/><path d="M4 22v-1a8 8 0 0116 0v1"/><path d="M7 4c0-2 2-3 5-3s5 1 5 3"/>'},
  pregnant:{lead:'Prenatal support for mother and baby',desc:'Evidence-based nutrients shown to support fetal development and maternal health during pregnancy. Always take under medical supervision.',icon:'<circle cx="12" cy="5" r="3"/><path d="M8 22v-7c0-3 2-5 4-5s4 2 4 5v7"/><circle cx="15" cy="15" r="3"/>'},
  breastfeeding:{lead:'Postpartum recovery and milk quality',desc:'Nutrients that support maternal recovery, infant development through breast milk, and milk supply during lactation.',icon:'<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0016.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 002 8.5c0 2.3 1.5 4.05 3 5.5l7 7z"/>'},
  perimenopause:{lead:'Hormonal transition and bone support',desc:'Supplements that can ease hot flashes, mood shifts, and sleep issues while protecting bone and cardiovascular health during perimenopause and menopause.',icon:'<path d="M21 12.79A9 9 0 1111.21 3 7 7 0 0021 12.79z"/>'},
  senior_men:{lead:'Cognition, strength, and heart health',desc:'Addresses muscle loss, B12 absorption changes, bone density, and cardiovascular and cognitive health in men over 65.',icon:'<circle cx="9" cy="7" r="3.5"/><path d="M3 21v-2a6 6 0 0112 0v2"/><path d="M16 11l2 2 4-4"/>'},
  senior_women:{lead:'Bone, cognition, and longevity',desc:'Addresses post-menopausal bone health, B12 absorption, muscle maintenance, and cognitive function in women over 65.',icon:'<circle cx="9" cy="7" r="3.5"/><path d="M3 21v-2a6 6 0 0112 0v2"/><path d="M18 5l1 2 2 .3-1.5 1.5.3 2-1.8-1-1.8 1 .3-2L15 7.3 17 7z"/>'}
};
const CAT_META={
  'Performance':{lead:'Strength, power, and athletic output',desc:'Supplements shown to improve muscle strength, endurance, recovery, and athletic performance in training and competition.',icon:'<path d="M6.5 6.5l11 11M21 21l-1.5-1.5M3 3l1.5 1.5M18 22l4-4M6 2l-4 4M14.5 4l-2.5 2.5M7.5 14l-2.5 2.5"/>'},
  'Cognition':{lead:'Focus, memory, and mental clarity',desc:'Nutrients and compounds supporting memory, attention, processing speed, and long-term brain health.',icon:'<path d="M12 2a4 4 0 00-4 4v14a3 3 0 006 0v-3a3 3 0 013-3h1a4 4 0 000-8 4 4 0 00-4-4z"/>'},
  'Sleep':{lead:'Better rest and circadian rhythm',desc:'Supplements that support falling asleep faster, staying asleep longer, and aligning the body\u2019s natural sleep-wake cycle.',icon:'<path d="M21 12.79A9 9 0 1111.21 3 7 7 0 0021 12.79z"/>'},
  'Immunity':{lead:'Defense against infection and illness',desc:'Supports immune function, reduces severity and duration of common colds, and helps maintain baseline resilience.',icon:'<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="M9 12l2 2 4-4"/>'},
  'Cardiovascular':{lead:'Heart health and circulation',desc:'Supplements that support healthy cholesterol, blood pressure, vascular function, and reduce long-term cardiovascular risk.',icon:'<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0016.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 002 8.5c0 2.3 1.5 4.05 3 5.5l7 7z"/>'},
  'Joint':{lead:'Joint mobility and cartilage support',desc:'Supports joint function, reduces stiffness and pain, and may slow cartilage breakdown in osteoarthritis.',icon:'<circle cx="7" cy="7" r="3"/><circle cx="17" cy="17" r="3"/><path d="M9 9l6 6"/>'},
  'Mood':{lead:'Emotional balance and mental wellbeing',desc:'Supplements with evidence for supporting mood, reducing anxiety or depressive symptoms, and improving emotional regulation.',icon:'<circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2M9 9h.01M15 9h.01"/>'},
  'Gut':{lead:'Digestion and microbiome health',desc:'Supports healthy digestion, regularity, gut-barrier function, and a balanced microbiome.',icon:'<path d="M5 12c0-4 3-7 7-7s7 3 7 7-3 7-7 7c-3 0-5-2-5-5s1-4 3-4 3 1 3 2-.5 1.5-1 1.5"/>'},
  'Metabolic':{lead:'Blood sugar, energy, and metabolism',desc:'Supports glucose control, insulin sensitivity, and metabolic health \u2014 relevant for pre-diabetes, weight management, and energy.',icon:'<path d="M12 2v20M2 12h20M5 5l14 14M19 5L5 19"/>'},
  'Inflammation':{lead:'Reducing chronic inflammation',desc:'Compounds shown to lower systemic inflammation markers, relevant to joint, cardiovascular, and metabolic health.',icon:'<path d="M12 2.5s-6 8-6 12a6 6 0 0012 0c0-4-6-12-6-12z"/>'},
  'Skin':{lead:'Complexion, texture, and radiance',desc:'Supports skin elasticity, hydration, pigmentation, and overall appearance from the inside out.',icon:'<path d="M12 3l2 5 5 2-5 2-2 5-2-5-5-2 5-2z"/>'},
  'Bone':{lead:'Bone density and skeletal strength',desc:'Supports mineral deposition, reduces fracture risk, and helps maintain bone mass through life \u2014 especially critical post-menopause.',icon:'<path d="M17 10L8.5 1.5A4 4 0 002 6l.5.5a4 4 0 000 5.5L7 16.5a4 4 0 005.5 0l.5.5a4 4 0 005.5 0 4 4 0 000-5.5z"/>'},
  'Energy':{lead:'Sustained physical and mental energy',desc:'Supports mitochondrial function, reduces fatigue, and improves energy availability for both body and brain.',icon:'<path d="M13 2L3 14h7l-2 8L20 10h-7l2-8z"/>'},
  'Hormonal':{lead:'Hormone balance and regulation',desc:'Supplements that support healthy hormone production, regulation, and symptoms of hormonal imbalance.',icon:'<path d="M21 2v6h-6M3 12a9 9 0 0115-6.7L21 8M3 22v-6h6M21 12a9 9 0 01-15 6.7L3 16"/>'},
  'Neuropathy':{lead:'Nerve function and peripheral health',desc:'Supports nerve signaling, reduces symptoms of peripheral neuropathy, and maintains long-term nervous-system health.',icon:'<path d="M9 3v6a3 3 0 006 0V3M9 21v-6a3 3 0 016 0v6M3 9h6M15 9h6M3 15h6M15 15h6"/>'},
  'Antioxidant':{lead:'Cellular defense and oxidative stress',desc:'Compounds that neutralize free radicals, reduce oxidative damage, and support cellular resilience over time.',icon:'<path d="M11 20A7 7 0 014 13V8s3-3 7-3 7 3 7 3v5a7 7 0 01-7 7z"/>'},
  'Weight':{lead:'Appetite, fat loss, and body composition',desc:'Supplements with evidence for supporting appetite control, fat loss, or body-composition improvements alongside diet and exercise.',icon:'<path d="M12 3l8 4-8 4-8-4zM4 7v10l8 4 8-4V7"/>'},
  'UTI':{lead:'Urinary tract support',desc:'Supports bladder health and may reduce the frequency and severity of urinary-tract infections.',icon:'<path d="M12 2.5s-6 8-6 12a6 6 0 0012 0c0-4-6-12-6-12z"/>'},
  'Migraine':{lead:'Headache and migraine relief',desc:'Supplements with evidence for reducing migraine frequency, duration, or severity in people prone to chronic headaches.',icon:'<path d="M12 2a7 7 0 017 7c0 3-2 5-4 6v3h-6v-3c-2-1-4-3-4-6a7 7 0 017-7z"/>'},
  'Liver':{lead:'Liver detoxification and function',desc:'Supports liver enzyme function, reduces oxidative damage, and protects against diet- and alcohol-related liver stress.',icon:'<path d="M2 12c0-5 4-9 10-9s10 4 10 9c0 4-3 7-7 8l-3 2v-3c-6 0-10-3-10-7z"/>'},
  'Eye health':{lead:'Vision and eye protection',desc:'Supports retinal health, reduces macular degeneration risk, and protects against oxidative stress and blue light damage.',icon:'<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>'},
  'Pregnancy':{lead:'Maternal and fetal support',desc:'Supplements with evidence for supporting a healthy pregnancy, fetal development, and reducing complications.',icon:'<circle cx="12" cy="5" r="3"/><path d="M8 22v-7c0-3 2-5 4-5s4 2 4 5v7"/><circle cx="15" cy="15" r="3"/>'}
};
const TIER_META={
  t1:{lead:'Highest evidence \u00b7 proven benefits',desc:'Backed by consistent, high-quality randomised clinical trials and meta-analyses. Benefits are well-established in healthy populations.',icon:'<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="M9 12l2 2 4-4"/>'},
  t2:{lead:'Strong evidence \u00b7 consistent effects',desc:'Good evidence from multiple studies for specific, well-defined benefits. Less conclusive than Tier 1 but still reliable.',icon:'<circle cx="12" cy="12" r="10"/><path d="M9 12l2 2 4-4"/>'},
  t3:{lead:'Trending but evidence still limited',desc:'Popular, widely-discussed supplements where meaningful clinical evidence is still building or mixed. Use with caution.',icon:'<polyline points="22 7 13.5 15.5 8.5 10.5 2 17"/><polyline points="16 7 22 7 22 13"/>'},
  t4:{lead:'Ineffective or risky',desc:'Supplements where evidence does not support common claims, or where documented risks outweigh benefits.',icon:'<path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/><path d="M12 9v4M12 17h.01"/>'},
  unproven:{lead:'Evidence still unclear',desc:'Popular, widely-discussed supplements where meaningful clinical evidence is still building or mixed. Use with caution.',icon:'<circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 015.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/>'}
};
function _filterBanner(title,lead,desc,icon,accentKey){const cls=accentKey?' head-'+accentKey:'';return`<div class="pop-head${cls}"><div class="pop-head-ic"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${icon}</svg></div><div class="pop-head-mid"><div class="pop-head-lbl">${escHtml(lead)}</div><div class="pop-head-t">${title}</div><div class="pop-head-m">${escHtml(desc)}</div></div></div>`;}
var _DD_ICONS={
  'cat-filter':'<svg class="cdd-ico" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.1" fill="currentColor" stroke="none"/></svg>',
  'pop-filter':'<svg class="cdd-ico" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8.5" cy="7.5" r="3.5"/><path d="M2.5 20v-1.5a6 6 0 0 1 12 0V20"/><circle cx="17" cy="8.5" r="2.75"/><path d="M17.5 14a4.5 4.5 0 0 1 4 4.5V20"/></svg>',
  'sx-filter':'<svg class="cdd-ico" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>',
  'art-filter':'<svg class="cdd-ico" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 3h6M10 3v6.2L4.6 18.4A1.7 1.7 0 0 0 6.1 21h11.8a1.7 1.7 0 0 0 1.5-2.6L14 9.2V3"/><path d="M7.5 14.5h9"/></svg>'
};
var _DD_TILES={
  'cat-filter':{title:"What's your goal?",desc:'Find supplements for your goals.',action:'Choose a goal',menu:'Goal',examples:[['Sleep','cat','sleep'],['Focus','cat','focus'],['Joints','cat','joints']]},
  'pop-filter':{title:"Who's it for?",desc:'Narrow results to your life stage.',action:'Choose a group',menu:'Age & Sex',examples:[['Children','pop','children'],['Pregnancy','pop','pregnant'],['65+','open-pop','pop-filter']]},
  'art-filter':{title:'What do you want to read?',desc:'See what the research supports.',action:'Browse research',menu:'Research',examples:[['Guide','art','guide'],['Safety Alert','art','safety'],['Top 10','art','quickread']]}
};
function _ddExamples(tile){
  return tile.examples.map(function(ex,i){
    var sep=i?'<span class="cdd-dot" aria-hidden="true"> · </span>':'';
    return sep+'<button type="button" class="cdd-ex" onclick="event.stopPropagation();_ssPickShortcut(\''+ex[1]+'\',\''+ex[2]+'\')">'+ex[0]+'</button>';
  }).join('');
}
function _dd(id,label,desc,opts,onSelect){
  const icoHtml=_DD_ICONS[id]||'';
  const tile=_DD_TILES[id]||{title:label,desc:desc||'',action:label,menu:label,examples:[]};
  const safe=String(tile.menu||label).replace(/"/g,'&quot;');
  return`<div class="cdd" id="${id}-wrap">
    <div class="cdd-card">
      <div class="cdd-head"><span class="cdd-iconbox">${icoHtml}</span><span class="cdd-lbl">${tile.title}</span></div>
      <span class="cdd-desc">${tile.desc}</span>
      <div class="cdd-examples">${_ddExamples(tile)}</div>
      <button type="button" class="cdd-btn" aria-haspopup="menu" aria-expanded="false" aria-controls="${id}-menu" onclick="toggleDD('${id}')"><span class="cdd-action">${tile.action}</span><svg class="cdd-chev" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button>
    </div>
    <div class="cdd-menu" id="${id}-menu" role="menu" aria-label="${safe}">${opts.map(o=>`<div class="cdd-item" role="menuitem" tabindex="-1" data-val="${o.val}" onclick="${onSelect}('${o.val}');closeDD('${id}')">${o.label}</div>`).join('')}</div>
  </div>`;
}
function _ssPickShortcut(kind,val){
  if(kind==='open-pop'){
    if(typeof _allTabInit!=='undefined'&&_allTabInit&&typeof toggleDD==='function'){toggleDD('pop-filter');return;}
    window.__ssPendingFilter='pop-filter';
    if(typeof window.__ssLoadHome==='function')window.__ssLoadHome();
    return;
  }
  if(typeof _allTabInit==='undefined'||!_allTabInit){
    window.__ssPendingPick={kind:kind,val:val};
    if(typeof window.__ssLoadHome==='function')window.__ssLoadHome();
    return;
  }
  document.querySelectorAll('.cdd-menu.open').forEach(function(m){
    closeDD(m.id.replace(/-menu$/,''));
  });
  if(kind==='cat')_catPick(val);
  else if(kind==='pop')_popPick(val);
  else if(kind==='art')_artPick(val);
}
window._ssPickShortcut=_ssPickShortcut;
window.__ssPickShortcut=_ssPickShortcut;
function _ssApplyPendingPick(){
  var pending=window.__ssPendingPick;
  if(!pending||typeof _allTabInit==='undefined'||!_allTabInit)return;
  window.__ssPendingPick=null;
  _ssPickShortcut(pending.kind,pending.val);
}
window._ssApplyPendingPick=_ssApplyPendingPick;

function _cddPark(){}
function _cddUnpark(){}
function _cddFit(menu,wrap){
  if(!menu||!wrap||window.innerWidth<=600)return;
  menu.style.left='';
  menu.style.right='';
  var rect=menu.getBoundingClientRect();
  if(rect.right>window.innerWidth-8){menu.style.left='auto';menu.style.right='0';}
  rect=menu.getBoundingClientRect();
  if(rect.left<8){menu.style.left='0';menu.style.right='auto';}
}
function toggleDD(id){
  const m=document.getElementById(id+'-menu');
  if(!m)return;
  const wrap=document.getElementById(id+'-wrap');
  const open=!m.classList.contains('open');
  document.querySelectorAll('.cdd-menu.open').forEach(x=>{if(x.id!==id+'-menu'){x.classList.remove('open');_cddUnpark(x);}});
  document.querySelectorAll('.cdd.cdd-open').forEach(w=>{if(!wrap||w.id!==wrap.id)w.classList.remove('cdd-open');});
  document.querySelectorAll('.cdd-btn[aria-expanded="true"]').forEach(b=>{if(!wrap||!wrap.contains(b))b.setAttribute('aria-expanded','false');});
  m.classList.toggle('open',open);
  if(wrap)wrap.classList.toggle('cdd-open',open);
  const btn=wrap&&wrap.querySelector('.cdd-btn');
  if(btn)btn.setAttribute('aria-expanded',open?'true':'false');
  if(open){
    _cddPark(m,wrap);
    _cddFit(m,wrap);
    /* Leave every option unfocused. Focusing the first item painted
       Performance (and the first row of every other menu) as if it were
       already chosen. Arrow keys still move into the list from here. */
  }else{
    _cddUnpark(m);
  }
}
function closeDD(id){
  const m=document.getElementById(id+'-menu');
  const wrap=document.getElementById(id+'-wrap');
  if(m)m.classList.remove('open');
  if(wrap)wrap.classList.remove('cdd-open');
  const btn=wrap&&wrap.querySelector('.cdd-btn');
  if(btn){
    btn.setAttribute('aria-expanded','false');
    if(document.activeElement&&m&&(m.contains(document.activeElement)||wrap.contains(document.activeElement)))btn.focus();
  }
  _cddUnpark(m);
}
function _cddKey(e){
  const menu=document.querySelector('.cdd-menu.open');
  if(!menu)return;
  const items=Array.from(menu.querySelectorAll('.cdd-item'));
  if(!items.length)return;
  const i=items.indexOf(document.activeElement);
  if(e.key==='Escape'){
    e.preventDefault();
    closeDD(menu.id.replace(/-menu$/,''));
    return;
  }
  if(e.key==='ArrowDown'){e.preventDefault();items[i<0?0:Math.min(items.length-1,i+1)].focus();}
  else if(e.key==='ArrowUp'){e.preventDefault();items[i<=0?items.length-1:i-1].focus();}
  else if(e.key==='Home'){e.preventDefault();items[0].focus();}
  else if(e.key==='End'){e.preventDefault();items[items.length-1].focus();}
  else if((e.key==='Enter'||e.key===' ')&&i>=0){e.preventDefault();items[i].click();}
}
document.addEventListener('keydown',_cddKey);
function _ddLabel(id,txt){
  const wrap=document.getElementById(id+'-wrap');
  const lbl=wrap&&wrap.querySelector('.cdd-lbl');
  if(!lbl)return;
  const tile=_DD_TILES[id];
  lbl.textContent=tile?tile.title:txt;
}
function _ddActive(id){
  document.querySelectorAll('.cdd-btn').forEach(b=>b.classList.remove('on'));
  document.querySelectorAll('#sfbar-main .cdd').forEach(w=>w.classList.remove('cdd-on'));
  if(!id)return;
  const wrap=document.querySelector('#'+id+'-wrap');
  const btn=wrap&&wrap.querySelector('.cdd-btn');
  if(btn)btn.classList.add('on');
  if(wrap)wrap.classList.add('cdd-on');
}
function _closeCddOutside(e){
  if(e.target.closest&&(e.target.closest('.cdd')||e.target.closest('.cdd-menu')))return;
  document.querySelectorAll('.cdd-menu.open').forEach(m=>{
    m.classList.remove('open');
    const wrap=m._cddHome||m.parentElement;
    if(wrap)wrap.classList.remove('cdd-open');
    const btn=wrap&&wrap.querySelector&&wrap.querySelector('.cdd-btn');
    if(btn)btn.setAttribute('aria-expanded','false');
    _cddUnpark(m);
  });
}
document.addEventListener('click',_closeCddOutside);
document.addEventListener('touchend',_closeCddOutside,{passive:true});
/* bfcache can restore a menu that was open when the user left, which
   paints that segment teal on the way back. Close menus on restore.
   A real selection (.on) stays. */
window.addEventListener('pageshow',function(e){if(!e.persisted)return;document.querySelectorAll('.cdd-menu.open').forEach(m=>{m.classList.remove('open');var wrap=m._cddHome||m.parentElement;if(wrap&&wrap.classList)wrap.classList.remove('cdd-open');_cddUnpark(m);});if(document.activeElement&&document.activeElement.blur)document.activeElement.blur();});
/* Merged Goal menu. Each option is the union of the old Goal tag match
   and the old Symptom keyword match, so counts stay accurate and old
   names still resolve through GOAL_ALIASES. */
var FILTER_GOALS=[
  {id:'sleep',label:'Sleep',blurb:'Falling asleep and staying asleep',tags:['Sleep'],keywords:['sleep','insomnia']},
  {id:'focus',label:'Focus',blurb:'Memory, attention, and mental clarity',tags:['Cognition'],keywords:['cognit','memory','focus','nootropic','attention','brain']},
  {id:'mood',label:'Mood',blurb:'Mood, stress, and anxious feelings',tags:['Mood'],keywords:['mood','depress','antidepres','anxiety','stress','adapt']},
  {id:'energy',label:'Energy',blurb:'Daytime energy and less fatigue',tags:['Energy'],keywords:['energy','fatigu','endurance','stamina','vitality']},
  {id:'performance',label:'Performance',blurb:'Strength, muscle, and training output',tags:['Performance'],keywords:['performance','muscle','strength','recovery','sarcopen','hypertroph']},
  {id:'heart',label:'Heart',blurb:'Blood pressure, lipids, and circulation',tags:['Cardiovascular'],keywords:['cardiov','heart','blood pressure','cholesterol','lipid']},
  {id:'joints',label:'Joints',blurb:'Joint comfort, stiffness, and mobility',tags:['Joint'],keywords:['joint','pain','arthri','inflamm']},
  {id:'gut',label:'Gut',blurb:'Digestion, regularity, and gut comfort',tags:['Gut'],keywords:['gut','digest','probiotic','ibs','prebiot','fiber','fibre']},
  {id:'immunity',label:'Immunity',blurb:'Everyday immune support',tags:['Immunity'],keywords:['immun','cold','flu','antiviral']},
  {id:'blood-sugar',label:'Blood sugar',blurb:'Glucose, insulin, and metabolic health',tags:['Metabolic'],keywords:['glucose','insulin','metabolic','diabet','a1c']},
  {id:'weight',label:'Weight',blurb:'Appetite and body composition',tags:['Weight'],keywords:[]},
  {id:'skin',label:'Skin',blurb:'Skin, hair, and nails',tags:['Skin'],keywords:['skin','hair','nail','collag','derma']},
  {id:'bone',label:'Bone',blurb:'Bone density and skeletal strength',tags:['Bone'],keywords:['bone','osteo','fracture','calcium']},
  {id:'hormones',label:'Hormones',blurb:'Hormone balance across life stages',tags:['Hormonal'],keywords:['hormonal','testosterone','estrogen','menopau','pms','menstru','thyroid']},
  {id:'eyes',label:'Eyes',blurb:'Vision and eye protection',tags:['Eye health'],keywords:['eye','vision','macular','retina']},
  {id:'liver',label:'Liver',blurb:'Liver function and everyday liver support',tags:['Liver'],keywords:['liver','hepatic','detox','nafld']},
  {id:'inflammation',label:'Inflammation',blurb:'Everyday inflammatory balance',tags:['Inflammation'],keywords:[]},
  {id:'antioxidant',label:'Antioxidant',blurb:'Oxidative stress and cellular defense',tags:['Antioxidant'],keywords:[]},
  {id:'migraine',label:'Migraine',blurb:'Migraine frequency and headache support',tags:['Migraine'],keywords:[]},
  {id:'uti',label:'UTI',blurb:'Urinary tract support',tags:['UTI'],keywords:[]},
  {id:'nerves',label:'Nerves',blurb:'Nerve comfort and neuropathy support',tags:['Neuropathy'],keywords:[]},
  {id:'pregnancy',label:'Pregnancy',blurb:'Prenatal support for mother and baby',tags:['Pregnancy'],keywords:['pregnan','prenatal','fetal','fertili','reproduct']},
  {id:'kids',label:'Kids',blurb:'Doses and safety for children',tags:[],keywords:['kid','child','pediatric','infant']}
];
var GOAL_ALIASES={
  sleep:'sleep',insomnia:'sleep','poor sleep':'sleep',
  cognition:'focus',focus:'focus',
  mood:'mood',anxiety:'mood',stress:'mood',
  energy:'energy',fatigue:'energy',
  performance:'performance',
  cardiovascular:'heart',cardio:'heart',heart:'heart',
  joint:'joints',joints:'joints','joint pain':'joints',
  gut:'gut',digestion:'gut',bloating:'gut',
  immunity:'immunity',
  metabolic:'blood-sugar',glucose:'blood-sugar','blood sugar':'blood-sugar',
  weight:'weight',
  skin:'skin',
  bone:'bone',
  hormonal:'hormones',hormone:'hormones',hormones:'hormones',
  'eye health':'eyes',eye:'eyes',eyes:'eyes',
  liver:'liver',
  inflammation:'inflammation',
  antioxidant:'antioxidant',
  migraine:'migraine',
  uti:'uti',
  neuropathy:'nerves',nerves:'nerves',
  pregnancy:'pregnancy',
  kids:'kids'
};
function _goalById(id){
  for(var i=0;i<FILTER_GOALS.length;i++){if(FILTER_GOALS[i].id===id)return FILTER_GOALS[i];}
  return null;
}
function _resolveGoal(raw){
  if(!raw)return null;
  var key=String(raw).trim().toLowerCase().replace(/[_+]/g,' ').replace(/\s+/g,' ');
  var id=GOAL_ALIASES[key]||GOAL_ALIASES[key.replace(/-/g,' ')]||null;
  if(!id && _goalById(key)) id=key;
  return id?_goalById(id):null;
}
function _goalMatch(s,g){
  var tag=(s.tag||'').toLowerCase();
  if(g.tags&&g.tags.some(function(t){return tag.indexOf(String(t).toLowerCase())!==-1;}))return true;
  if(g.keywords&&g.keywords.length){
    if(s.t==='t4')return false;
    if(typeof calcScore==='function'&&calcScore(s)<65)return false;
    var hay=(tag+' '+(s.desc||'')).toLowerCase();
    return g.keywords.some(function(k){return hay.indexOf(k)!==-1;});
  }
  return false;
}
function _goalItems(id){
  var g=_goalById(id);
  if(!g||typeof S==='undefined')return [];
  return S.filter(function(s){return _goalMatch(s,g);});
}
function _ddItemHtml(name,count,blurb){
  var title=count?name+' ('+count+')':name;
  return '<span class="art-name">'+escHtml(title)+'</span>'+(blurb?'<span class="art-blurb">'+escHtml(blurb)+'</span>':'');
}
function _popMenuLabel(p){
  return String(p.label||'').replace(/\s*\(([^)]+)\)\s*$/,' $1').replace(/\s+/g,' ').trim();
}
function _popBlurb(key){
  return ({
    infant_toddler:'Ages 0–3',
    children:'Ages 4–12',
    teens:'Ages 13–17',
    men_adult:'Ages 18–49',
    women_adult:'Ages 18–49',
    men_50_64:'Ages 50–64',
    women_50_64:'Ages 50–64',
    pregnant:'Prenatal support',
    breastfeeding:'Nursing support',
    perimenopause:'Menopause transition',
    senior_men:'Ages 65+',
    senior_women:'Ages 65+'
  })[key]||'';
}
function _applyFilterFromUrl(){
  var params=new URLSearchParams(location.search||'');
  var raw=params.get('goal')||params.get('sx')||params.get('filter')||params.get('symptom')||params.get('pop')||'';
  var hash=(location.hash||'').replace(/^#/,'');
  if(!raw && hash){
    var m=hash.match(/^(?:goal|sx|filter|symptom|pop)=(.+)$/i);
    if(m) raw=decodeURIComponent(m[1].replace(/\+/g,' '));
    else {
      var head=hash.split('?')[0];
      if(!/^(research|about|profile|supplements|article-\d+|ss-popular-h)$/i.test(head)) raw=decodeURIComponent(head.replace(/\+/g,' '));
    }
  }
  if(!raw)return;
  var g=_resolveGoal(raw);
  if(g){_catPick(g.id,true);return;}
  if(typeof POPULATIONS!=='undefined'&&POPULATIONS[raw]){_popPick(raw,true);return;}
  var popKey=Object.keys(POPULATIONS||{}).find(function(k){return String(POPULATIONS[k].label).toLowerCase()===String(raw).toLowerCase()||_popMenuLabel(POPULATIONS[k]).toLowerCase()===String(raw).toLowerCase();});
  if(popKey)_popPick(popKey,true);
}
function initAllTab(){
  if(_allTabInit)return;
  const sfbar=document.getElementById('sfbar-main');
  if(!sfbar)return;
  if(typeof S==='undefined'||!S||!S.length)return;
  _allTabInit=true;
  var catOpts=FILTER_GOALS.map(function(g){
    var n=_goalItems(g.id).length;
    return {val:g.id,label:_ddItemHtml(g.label,n,g.blurb)};
  });
  var popOpts=Object.entries(POPULATIONS).map(function(entry){
    var k=entry[0],p=entry[1];
    return {val:k,label:_ddItemHtml(_popMenuLabel(p),p.supps.length,_popBlurb(k))};
  });
  var _artCardEls=document.querySelectorAll('#research-list-view .article-card');
  var _artCounts={all:_artCardEls.length};
  _artCardEls.forEach(function(c){
    var cat=(c.getAttribute('data-category')||'').trim();
    if(!cat)return;
    _artCounts[cat]=(_artCounts[cat]||0)+1;
  });
  window._artCounts=_artCounts;
  function _artItemHtml(id){
    var meta=(window.SS_RESEARCH_CATS||{})[id]||{};
    var label=meta.label||id;
    var n=_artCounts[id]||0;
    return _ddItemHtml(label,n,meta.blurb||'');
  }
  var artOpts=['quickread','guide','breakthrough','kids','myth','safety','condition','stack'].map(function(id){
    return {val:id,label:_artItemHtml(id)};
  });
  sfbar.innerHTML=_dd('cat-filter','Goal','Sleep, focus, joints, mood',catOpts,'_catPick')+_dd('pop-filter','Age & Sex','Kids, adults, 50+, pregnancy',popOpts,'_popPick')+_dd('art-filter','Research','Guides, top 10 lists, safety alerts',artOpts,'_artPick');
  _catPick('__trending__');
  _ddLabel('cat-filter',"What's your goal?");
  _ddActive(null);
  _initialLoad=false;
  _applyFilterFromUrl();
  if(window.__ssPendingFilter&&typeof toggleDD==='function'){
    toggleDD(window.__ssPendingFilter);
    window.__ssPendingFilter=null;
  }
  _ssApplyPendingPick();
}
window.addEventListener('hashchange',function(){
  if(typeof _allTabInit!=='undefined'&&_allTabInit)_applyFilterFromUrl();
});
var SX_KEYWORDS = {
  Sleep:['sleep','insomnia'],
  Anxiety:['anxiety','stress','adapt'],
  Mood:['mood','depress','antidepres'],
  Cognition:['cognit','memory','focus','nootropic','attention','brain'],
  Cardio:['cardiov','heart','blood pressure','cholesterol','lipid'],
  Glucose:['glucose','insulin','metabolic','diabet','a1c'],
  Joint:['joint','pain','arthri','inflamm'],
  Gut:['gut','digest','probiotic','ibs','prebiot','fiber','fibre'],
  Immunity:['immun','cold','flu','antiviral'],
  Skin:['skin','hair','nail','collag','derma'],
  Energy:['energy','fatigu','endurance','stamina','vitality'],
  Performance:['performance','muscle','strength','recovery','sarcopen','hypertroph'],
  Bone:['bone','osteo','fracture','calcium'],
  Hormone:['hormonal','testosterone','estrogen','menopau','pms','menstru','thyroid'],
  Liver:['liver','hepatic','detox','nafld'],
  Eye:['eye','vision','macular','retina'],
  Pregnancy:['pregnan','prenatal','fetal','fertili','reproduct'],
  Kids:['kid','child','pediatric','infant']
};
var SX_LABELS = {
  Sleep:'Sleep',Anxiety:'Anxiety',Mood:'Mood',Cognition:'Focus',
  Cardio:'Heart',Glucose:'Blood sugar',Joint:'Joints',Gut:'Gut',
  Immunity:'Immunity',Skin:'Skin',Energy:'Energy',Performance:'Performance',
  Bone:'Bone',Hormone:'Hormones',Liver:'Liver',Eye:'Eyes',
  Pregnancy:'Pregnancy',Kids:'Kids'
};
/* Per-symptom banner copy. Each entry feeds the filter banner: a one-line
   subtitle replaces the previous generic "Filtered to supplements with
   evidence..." placeholder so the description actually informs. */
var SX_META = {
  Sleep:{desc:'Supplements with trial evidence for falling asleep faster, staying asleep, or improving sleep architecture. Most useful when paired with consistent sleep hygiene — never a replacement for it.',icon:'<path d="M21 12.79A9 9 0 1111.21 3 7 7 0 0021 12.79z"/>'},
  Anxiety:{desc:'Adaptogens, amino acids, and minerals shown to lower subjective stress, salivary cortisol, or generalized anxiety symptoms. Effects are typically modest; persistent anxiety warrants clinical care.',icon:'<circle cx="12" cy="12" r="10"/><path d="M8 15s1.5-2 4-2 4 2 4 2M9 9h.01M15 9h.01"/>'},
  Mood:{desc:'Supplements with RCT evidence for reducing depressive symptoms or supporting day-to-day mood. Adjunct to therapy or medication, not a replacement — coordinate with your clinician.',icon:'<circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2M9 9h.01M15 9h.01"/>'},
  Cognition:{desc:'Nutrients and nootropics with measurable effects on attention, working memory, processing speed, or long-term cognitive resilience. Effects are modest; sleep, exercise, and cardiovascular health still dominate.',icon:'<path d="M12 2a4 4 0 00-4 4v14a3 3 0 006 0v-3a3 3 0 013-3h1a4 4 0 000-8 4 4 0 00-4-4z"/>'},
  Cardio:{desc:'Compounds shown to lower LDL cholesterol, blood pressure, triglycerides, or cardiovascular event risk. Several here carry an FDA-authorized health claim — rare for supplements.',icon:'<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0016.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 002 8.5c0 2.3 1.5 4.05 3 5.5l7 7z"/>'},
  Glucose:{desc:'Supplements with RCT evidence for lowering fasting glucose, post-meal spikes, or HbA1c. Most useful for prediabetes and metabolic syndrome — not a substitute for metformin or GLP-1 medications.',icon:'<path d="M5 6h14a2 2 0 012 2v12a2 2 0 01-2 2H5a2 2 0 01-2-2V8a2 2 0 012-2z"/><path d="M8 2v4M16 2v4M3 10h18"/><path d="M12 15s-2 0-2-2 2-2 2-4 2 2 2 4-2 2-2 2z"/>'},
  Joint:{desc:'Supplements that reduce stiffness, ease osteoarthritis pain, or slow cartilage breakdown. Effects are typically modest — best paired with progressive strength training.',icon:'<circle cx="7" cy="7" r="3"/><circle cx="17" cy="17" r="3"/><path d="M9 9l6 6"/>'},
  Gut:{desc:'Strain-specific probiotics, soluble and insoluble fibres, and digestive aids with evidence for IBS, regularity, gut-barrier function, or microbiome diversity. Strain matters — generic "probiotic" doesn\'t.',icon:'<path d="M5 12c0-4 3-7 7-7s7 3 7 7-3 7-7 7c-3 0-5-2-5-5s1-4 3-4 3 1 3 2-.5 1.5-1 1.5"/>'},
  Immunity:{desc:'Compounds shown to reduce the frequency, severity, or duration of upper respiratory infections — plus support baseline immune resilience. Vitamin D status matters more than any single supplement here.',icon:'<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="M9 12l2 2 4-4"/>'},
  Skin:{desc:'Nutrients and bioactives with evidence for skin elasticity, hydration, photoprotection, hair quality, and nail strength — from the inside out. Topical care still does most of the heavy lifting.',icon:'<path d="M12 3l2 5 5 2-5 2-2 5-2-5-5-2 5-2z"/>'},
  Energy:{desc:'Mitochondrial cofactors, B-vitamins, and adaptogens with evidence for reducing chronic fatigue and supporting sustained physical and mental energy. Rule out iron, B12, and thyroid deficiency first.',icon:'<path d="M13 2L3 14h7l-2 8L20 10h-7l2-8z"/>'},
  Performance:{desc:'The most-studied category in the database. Evidence-graded for muscle hypertrophy, strength gains, endurance, power output, and post-exercise recovery. Creatine leads the field.',icon:'<path d="M6.5 6.5l11 11M21 21l-1.5-1.5M3 3l1.5 1.5M18 22l4-4M6 2l-4 4M14.5 4l-2.5 2.5M7.5 14l-2.5 2.5"/>'},
  Bone:{desc:'Critical for post-menopausal women, older adults, and anyone with low bone density. Best paired with weight-bearing exercise and adequate dietary protein — supplements alone are not enough.',icon:'<path d="M17 10L8.5 1.5A4 4 0 002 6l.5.5a4 4 0 000 5.5L7 16.5a4 4 0 005.5 0l.5.5a4 4 0 005.5 0 4 4 0 000-5.5z"/>'},
  Hormone:{desc:'Adaptogens, herbs, and nutrients with evidence for testosterone, estrogen, thyroid, or HPA-axis regulation. Effects are modest and highly individual — get bloodwork before chasing symptoms.',icon:'<path d="M21 2v6h-6M3 12a9 9 0 0115-6.7L21 8M3 22v-6h6M21 12a9 9 0 01-15 6.7L3 16"/>'},
  Liver:{desc:'Compounds with evidence for protecting liver enzymes, supporting NAFLD, and reducing oxidative damage. Important caveat: several popular &ldquo;liver&rdquo; herbs are actually hepatotoxic — read safety notes carefully.',icon:'<path d="M2 12c0-5 4-9 10-9s10 4 10 9c0 4-3 7-7 8l-3 2v-3c-6 0-10-3-10-7z"/>'},
  Eye:{desc:'Carotenoids, omega-3s, and antioxidants with evidence for retinal health, macular degeneration prevention (AREDS-2 formula), and protection against oxidative damage to the lens.',icon:'<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>'},
  Pregnancy:{desc:'Evidence-graded supplements for fetal development, maternal nutrient status, and fertility. Always coordinate with an OB or reproductive endocrinologist before starting anything new — some common supplements are contraindicated.',icon:'<circle cx="12" cy="5" r="3"/><path d="M8 22v-7c0-3 2-5 4-5s4 2 4 5v7"/><circle cx="15" cy="15" r="3"/>'},
  Kids:{desc:'Supplements with pediatric safety data and dosing — covers common childhood deficiencies (iron, vitamin D), growth support, and developmental nutrients. Always consult a pediatrician before supplementing children.',icon:'<circle cx="12" cy="9" r="3.5"/><path d="M5 21v-2a7 7 0 0114 0v2"/>'}
};
function _sxPick(v, quiet){ _catPick(v, quiet); }
function _tierPick(v){_ddLabel('tier-filter',v==='unproven'?'Unproven':(TIERS.find(x=>x.id===v)||{}).badge||'Tier');document.querySelectorAll('.sfbtn').forEach(b=>b.className='sfbtn');_ddLabel('cat-filter','Goal');_ddLabel('az-filter','A\u2013Z');_ddLabel('pop-filter','Age & Sex');_ddLabel('art-filter','Research');_ddActive('tier-filter');af=v;renderAll();if(_initialLoad){_initialLoad=false;return;}const content=document.getElementById('s-content');if(content){const stickyH=document.querySelector('.sticky-bar');const offset=stickyH?stickyH.offsetHeight+76:120;const top=content.getBoundingClientRect().top+window.pageYOffset-offset;window.scrollTo({top:top,behavior:'smooth'});}}
function _azPick(v){_ddLabel('az-filter',v==='all'?'All A\u2013Z':v.charAt(0)+' & '+v.charAt(1));_ddActive(v==='all'?null:'az-filter');setAzFilter(v);}
function _catPick(v, quiet){
  if(v!=='__trending__' && !quiet){
    var g0=_resolveGoal(v);
    var label0=g0?g0.label:(_catLabel(v)||v);
    _ddLabel('cat-filter', label0);
    _ddActive('cat-filter');
    _ddLabel('pop-filter','Age & Sex');
    _ddLabel('art-filter','Research');
    _queueListLoad('Retrieving supplements best for '+label0+'...', function(){ _catPick(g0?g0.id:v, true); });
    return;
  }
  if(v==='__trending__'){
    _ddLabel('cat-filter','\u{1F4C8} Trending');_ddActive('cat-filter');
    _ddLabel('pop-filter','Age & Sex');_ddLabel('art-filter','Research');
    document.querySelectorAll('.sfbtn').forEach(b=>b.className='sfbtn');
    af='t3';
    const items=S.filter(s=>s.tr).sort((a,b)=>calcScore(b)-calcScore(a));
    const rowLimit=10;const hasMore=items.length>rowLimit;
    const shownN=Math.min(rowLimit,items.length);
    const m={desc:'A trending subset, ranked inside this list. It is not the highest scores on the site. Show more reveals the rest, 10 at a time.',icon:'<polyline points="22 7 13.5 15.5 8.5 10.5 2 17"/><polyline points="16 7 22 7 22 13"/>'};
    const banner=_filterBanner('Trending supplements','Showing '+shownN+' of '+items.length,m.desc,m.icon,'t3');
    document.getElementById('s-content').innerHTML=items.length?`<div class="tier-sec">${banner}<div class="scards">${items.map((s,i)=>renderCard(s,hasMore&&i>=rowLimit?' tier-hidden':'')).join('')}</div>${hasMore?_loadMoreBtn('t3',items.length,rowLimit,10):''}</div>`:'<div class="empty">No trending supplements found.</div>';
    return;
  }
  var g=_resolveGoal(v);
  if(!g){setCatFilter(v);return;}
  _ddLabel('cat-filter',g.label);_ddActive('cat-filter');
  _ddLabel('pop-filter','Age & Sex');_ddLabel('art-filter','Research');
  document.querySelectorAll('.sfbtn').forEach(b=>b.className='sfbtn');
  af='cat';
  var q=(document.getElementById('srch')||{}).value||'';
  var items=_goalItems(g.id).filter(function(s){return match(s,q);}).sort(function(a,b){return calcScore(b)-calcScore(a);});
  var rowLimit=20;var hasMore=items.length>20&&!q;
  var meta=CAT_META[g.tags&&g.tags[0]]||CAT_META[g.label]||{};
  var banner=items.length?_filterBanner('Best for '+escHtml(g.label),items.length+' supplement'+(items.length===1?'':'s'),meta.desc||g.blurb||'Supplements grouped by their primary benefit area.',meta.icon||'<circle cx="12" cy="12" r="10"/>'):'';
  var html=items.length?('<div class="tier-sec">'+banner+'<div class="scards">'+items.map(function(s,i){return renderCard(s,hasMore&&i>=rowLimit?' tier-hidden':'');}).join('')+'</div>'+(hasMore?_loadMoreBtn('cat',items.length,rowLimit):'')+'</div>'):'<div class="empty">No supplements found for this category.</div>';
  document.getElementById('s-content').innerHTML=html;
  var content=document.getElementById('s-content');
  if(content){var stickyH=document.querySelector('.sticky-bar');var offset=stickyH?stickyH.getBoundingClientRect().bottom+12:128;var top=content.getBoundingClientRect().top+window.pageYOffset-offset;if(!_initialLoad)_scrollListAfterLoad(top);}
}
function _popPick(v, quiet){const p=POPULATIONS[v];if(!p)return;var shown=_popMenuLabel(p);if(!quiet){_ddLabel('pop-filter',shown);_ddActive('pop-filter');_ddLabel('cat-filter','Goal');_ddLabel('art-filter','Research');_queueListLoad('Retrieving supplements for '+String(shown).toLowerCase()+'...', function(){ _popPick(v, true); });return;}_ddLabel('pop-filter',shown);_ddActive('pop-filter');setPopFilter(v);}
/* 2026-05-21 — Articles pill picker.
   Swaps #s-content (the supplements list) for an article-card list filtered to
   the chosen category, OR shows all articles when 'all' is picked. Article
   cards are sourced from the existing #research-list-view nodes — those are
   already rendered in the DOM (hidden inside #research-view) and tagged with
   data-category. We clone (not move) their outerHTML so the Research view
   stays intact and re-clicking Goal / Age & Sex / Symptom restores the
   supplements list via renderAll() in setCatFilter / setPopFilter etc.
   Article-card click handlers are preserved because the clone retains the
   inline `onclick="showArticle(n)"` and the `href` attributes from the
   originals. */
function _artPick(v, quiet){
  if(!quiet){
    var artMeta=(window.SS_RESEARCH_CATS||{})[v]||{};
    var artName=artMeta.label||'Research';
    _ddLabel('cat-filter','Goal');
    _ddLabel('pop-filter','Age & Sex');
        _ddLabel('art-filter','Research');
    document.querySelectorAll('.sfbtn').forEach(function(b){b.className='sfbtn';});
    _ddActive('art-filter');
    _queueListLoad('Retrieving '+artName+'...', function(){ _artPick(v, true); });
    return;
  }
  /* Wait for deferred homepage cards when the research list is still slim
     (TOP_MIX-only). Re-enter once SS_ARTICLE_CARDS_READY resolves. */
  var list=document.querySelector('.article-list');
  var n=document.querySelectorAll('#research-list-view .article-card').length;
  if(list && list.dataset.deferredLoaded!=='1' && n<50 && window.SS_ARTICLE_CARDS_READY){
    window.SS_ARTICLE_CARDS_READY.then(function(){ _artPick(v, true); });
    return;
  }
  const CAT_LABELS={all:'Research',quickread:'Top 10 Lists',guide:'Guide',breakthrough:'Breakthrough',kids:'Kids',myth:'Reality Check',safety:'Safety Alert',condition:'Condition',stack:'Stack'};
  const lbl=CAT_LABELS[v]||'Research';
  /* The Research segment keeps its name. Teal shows it is the active
     filter; the list heading carries the category (lbl). */
  _ddLabel('cat-filter','Goal');
  _ddLabel('pop-filter','Age & Sex');
    _ddLabel('art-filter','Research');
  document.querySelectorAll('.sfbtn').forEach(b=>b.className='sfbtn');
  _ddActive('art-filter');
  af='art';

  const src=document.querySelectorAll('#research-list-view .article-card');
  let matched=Array.from(src).filter(card=>{
    if(v==='all')return true;
    return (card.getAttribute('data-category')||'')===v;
  });

  const m={
    all:{title:'Research',desc:'Every entry in the Research library, freshest first.'},
    quickread:{title:'Top 10 Lists',desc:'Curated countdown lists — the best, the worst, the most-hyped, the most-evidenced.'},
    guide:{title:'Guides',desc:'Deeper how-to articles for choosing, dosing, and stacking supplements.'},
    breakthrough:{title:'Breakthroughs',desc:'New science changing what we know about a supplement or pathway.'},
    kids:{title:'For Kids',desc:'Pediatric-specific evidence, dosing, and safety considerations.'},
    myth:{title:'Reality Check',desc:'Popular claims vs. what the trials actually show.'},
    safety:{title:'Safety Alerts',desc:'Warnings, interactions, recalls, and supplements to avoid.'},
    condition:{title:'Condition',desc:'Evidence-based supplement protocols for specific health conditions.'},
    stack:{title:'Stack',desc:'Goal-based supplement stacks — layered, evidence-tiered combinations built around a single outcome.'}
  }[v]||{title:lbl,desc:''};

  const icon='<path d="M4 4h13a3 3 0 013 3v10a3 3 0 01-3 3H8l-4 3z"/><line x1="8" y1="9" x2="16" y2="9"/><line x1="8" y1="13" x2="13" y2="13"/>';
  const banner=_filterBanner(escHtml(m.title),matched.length+' article'+(matched.length===1?'':'s'),m.desc,icon);

  /* Render each clone in a light grid wrapper so the article-card CSS layouts
     work even though we're outside the Research view. The .articles-grid +
     .article-card styles live in styles.css and are not scoped to the
     #research-view ancestor, so they apply here too.

     2026-05-24: lazy-load — show first 20 cards, hide the rest behind a
     "Load more" button (loadMoreArt reveals 20 more per click). The hide class
     `art-pill-hidden` is dedicated to this view so the article-hidden strip
     below doesn't clobber it. */
  const ART_PAGE_SIZE=20;
  const hasMoreArt=matched.length>ART_PAGE_SIZE;
  const cards=matched.map((c,i)=>{
    const clone=c.cloneNode(true);
    // Strip helper classes that hide the card inside the Research view:
    //   tier-hidden        — supplements-list lazy-load helper
    //   article-hidden     — articles-list lazy-load helper (display:none !important)
    // Both must come off, otherwise the cloned cards render zero-height in #s-content.
    clone.classList.remove('tier-hidden');
    clone.classList.remove('article-hidden');
    clone.style.display='';
    if(hasMoreArt&&i>=ART_PAGE_SIZE)clone.classList.add('art-pill-hidden');
    return clone.outerHTML;
  }).join('');

  const html=matched.length
    ? '<div class="tier-sec art-pill-sec">'+banner+'<div class="articles-grid art-pill-list">'+cards+'</div>'+(hasMoreArt?_loadMoreArtBtn(matched.length,ART_PAGE_SIZE):'')+'</div>'
    : '<div class="empty">No articles found in this category.</div>';

  const content=document.getElementById('s-content');
  if(content){
    content.innerHTML=html;
    const stickyH=document.querySelector('.sticky-bar');
    const offset=stickyH?stickyH.getBoundingClientRect().bottom+12:128;
    const top=content.getBoundingClientRect().top+window.pageYOffset-offset;
    if(!_initialLoad)_scrollListAfterLoad(top);
  }
}
function setPopFilter(key){const p=POPULATIONS[key];if(!p)return;_ddLabel('cat-filter','Goal');_ddLabel('art-filter','Research');_ddLabel('tier-filter','Tier\u2026');_ddLabel('az-filter','A\u2013Z');document.querySelectorAll('.sfbtn').forEach(b=>b.className='sfbtn');af='pop';const q=(document.getElementById('srch')||{}).value||'';const rowLimit=20;const wanted=new Set(p.supps);let items=S.filter(s=>wanted.has(s.n)&&match(s,q));items.sort((a,b)=>calcScore(b)-calcScore(a));const hasMore=items.length>20&&!q;const m=POP_META[key]||{};const shown=_popMenuLabel(p);const banner=_filterBanner('For '+escHtml(shown),items.length+' supplement'+(items.length===1?'':'s'),m.desc||'Supplements selected for this group based on clinical relevance and safety. Always consult a clinician for personalised guidance.',m.icon||'<circle cx="12" cy="12" r="10"/>');const html=items.length?`<div class="tier-sec">${banner}<div class="scards">${items.map((s,i)=>renderCard(s,hasMore&&i>=rowLimit?' tier-hidden':'')).join('')}</div>${hasMore?_loadMoreBtn('pop',items.length,rowLimit):''}</div>`:'<div class="empty">No supplements found for this group.</div>';document.getElementById('s-content').innerHTML=html;const content=document.getElementById('s-content');if(content){const stickyH=document.querySelector('.sticky-bar');const offset=stickyH?stickyH.getBoundingClientRect().bottom+12:128;const top=content.getBoundingClientRect().top+window.pageYOffset-offset;_scrollListAfterLoad(top);}}
function sw(n){const p1=document.getElementById('p1'),p2=document.getElementById('p2');if(p1)p1.style.display=n===1?'block':'none';if(p2)p2.style.display=n===2?'block':'none';const tb1=document.getElementById('tb1'),tb2=document.getElementById('tb2');if(tb1){tb1.classList.toggle('active',n===1);tb1.setAttribute('aria-pressed',n===1);}if(tb2){tb2.classList.toggle('active',n===2);tb2.setAttribute('aria-pressed',n===2);}if(n===2&&typeof initAllTab==='function')initAllTab();/* Round-8: toggle a body class so the recently-viewed strip can be hidden via CSS whenever the profile view is active. */document.body.classList.toggle('on-profile',n===1);}
let selectedConds=new Set();
/* 2026-04-28 UX simplification (v2): surface ALL supplement-relevant conditions as
   selectable pills — typeahead removed. Order is roughly by population prevalence so
   the most common chips render first. Anything in CONDITIONS but missing from this
   list still gets appended below by renderCondChips so we never silently drop a key. */
const TOP_CONDS=['bp','cholesterol','anxiety','gut','inflammation','diabetes','thyroid','depression','allergy','bone','migraine','iron_def','eye','hair','liver','menopause','prostate','pcos','uti'];
/* Round-4 fix: group conditions by `category` so Step 4 isn't a wall of 50+ chips.
   Each category gets its own collapsible group; default to "show top 5" per group.
   Synthetic conditions (like 'pregnant') are excluded — they're auto-injected. */
const _COND_CATEGORY_LABELS = {
  cardiometabolic: 'Cardiometabolic',
  neuropsych: 'Neuropsychiatric',
  gi: 'Gut & Liver',
  endocrine: 'Endocrine',
  reproductive: 'Reproductive',
  musculoskeletal: 'Joints & Bones',
  renal: 'Kidney',
  immune: 'Immune & Allergy',
  respiratory: 'Respiratory',
  derm: 'Skin & Hair',
  cognitive: 'Cognitive',
  other: 'Other'
};
const _COND_CATEGORY_ORDER = ['cardiometabolic','neuropsych','gi','endocrine','reproductive','musculoskeletal','renal','immune','respiratory','derm','cognitive','other'];
let _condGroupExpanded = Object.create(null); // category -> bool
function _toggleCondGroup(cat){
  _condGroupExpanded[cat] = !_condGroupExpanded[cat];
  renderCondChips();
}
function renderCondChips(){
  const el=document.getElementById('cond-chips');if(!el)return;
  /* Build category-grouped index, but skip the auto-injected synthetic 'pregnant' entry. */
  const groups = {};
  Object.keys(CONDITIONS).forEach(function(k){
    if(k==='pregnant')return; /* synthetic, never user-selectable */
    const cat = (CONDITIONS[k] && CONDITIONS[k].category) || 'other';
    if(!groups[cat]) groups[cat] = [];
    groups[cat].push(k);
  });
  /* Order keys within each category: TOP_CONDS first (preserves prior priority),
     then alphabetical. */
  Object.keys(groups).forEach(function(cat){
    groups[cat].sort(function(a,b){
      const ai = TOP_CONDS.indexOf(a), bi = TOP_CONDS.indexOf(b);
      if(ai !== -1 && bi !== -1) return ai - bi;
      if(ai !== -1) return -1;
      if(bi !== -1) return 1;
      return (CONDITIONS[a].label || a).localeCompare(CONDITIONS[b].label || b);
    });
  });
  /* Round-7: show only the most-common 3 per group by default (was 5).
     The +N more affordance is now a real button-style chip so it's obviously
     tappable, and pulls in the rest including the user's already-selected
     items in the hidden tail. */
  const _COND_TOP_VISIBLE = 3;
  const html = _COND_CATEGORY_ORDER
    .filter(function(cat){ return groups[cat] && groups[cat].length; })
    .map(function(cat){
      const keys = groups[cat];
      const expanded = !!_condGroupExpanded[cat];
      /* Make sure any selected-but-hidden chip pulls itself into the visible
         set so the user can still see what they picked without expanding. */
      let visibleKeys;
      if(expanded || keys.length <= _COND_TOP_VISIBLE){
        visibleKeys = keys;
      } else {
        const top = keys.slice(0, _COND_TOP_VISIBLE);
        const selectedTail = keys.slice(_COND_TOP_VISIBLE).filter(function(k){ return selectedConds.has(k); });
        visibleKeys = top.concat(selectedTail);
      }
      const selectedInGroup = keys.filter(function(k){ return selectedConds.has(k); }).length;
      const chipsHtml = visibleKeys.map(function(k){
        const c = CONDITIONS[k];
        return '<div class="med-chip cond-chip ' + (selectedConds.has(k)?'on':'') + '" role="checkbox" tabindex="0" aria-checked="' + (selectedConds.has(k)?'true':'false') + '" onclick="toggleCond(\'' + escAttrJs(k) + '\')" onkeydown="_chipKeydown(event)">' + escHtml(c.label) + '</div>';
      }).join('');
      const hiddenCount = keys.length - visibleKeys.length;
      const moreLink = (keys.length > _COND_TOP_VISIBLE)
        ? '<button type="button" class="cond-group-more-btn" onclick="_toggleCondGroup(\'' + cat + '\')">' + (expanded ? '− Show fewer' : '+ ' + hiddenCount + ' more') + '</button>'
        : '';
      return '<div class="cond-group">' +
        '<div class="cond-group-h">' +
          '<span class="cond-group-name">' + escHtml(_COND_CATEGORY_LABELS[cat] || cat) + '</span>' +
          '<span class="cond-group-count">' + (selectedInGroup ? selectedInGroup + ' selected · ' : '') + keys.length + ' total</span>' +
        '</div>' +
        '<div class="cond-group-body">' + chipsHtml + moreLink + '</div>' +
      '</div>';
    }).join('');
  el.innerHTML = html;
  renderCondExtras();
}
/* Show selected conditions that AREN'T in TOP_CONDS as removable chips below the typeahead. */
function renderCondExtras(){
  const wrap=document.getElementById('cond-chips-extra');if(!wrap)return;
  const extras=Array.from(selectedConds||[]).filter(k=>!TOP_CONDS.includes(k)&&CONDITIONS[k]);
  if(!extras.length){wrap.innerHTML='';wrap.style.display='none';return;}
  wrap.style.display='flex';
  wrap.innerHTML=extras.map(k=>{
    const c=CONDITIONS[k];
    return '<span class="drug-chip" title="Click to remove"><span class="drug-chip-name">'+escHtml(c.label)+'</span><button type="button" class="drug-chip-remove" aria-label="Remove '+escAttr(c.label)+'" onclick="toggleCond(\''+escAttrJs(k)+'\')">×</button></span>';
  }).join('');
}
function toggleCond(k){selectedConds.has(k)?selectedConds.delete(k):selectedConds.add(k);renderCondChips();updatePfCounts();}
/* Phase 4 — typeahead for searching the full CONDITIONS list (19+ conditions) so
   users can find any condition not in the TOP_CONDS chips. Mirrors the drug typeahead. */
let _condTaIdx=-1;
function _condSuggestions(q){
  q=String(q||'').trim().toLowerCase();
  if(q.length<1)return[];
  const out=[];
  for(const[k,c]of Object.entries(CONDITIONS)){
    if(selectedConds.has(k))continue;
    if(TOP_CONDS.includes(k))continue;
    if(c.label.toLowerCase().includes(q)||k.toLowerCase().includes(q)){
      out.push({key:k,label:c.label});
    }
    if(out.length>=8)break;
  }
  return out;
}
function onCondTypeaheadInput(ev){
  const input=ev&&ev.target?ev.target:document.getElementById('cond-typeahead-input');
  if(!input)return;
  const q=String(input.value||'').trim();
  const list=document.getElementById('cond-typeahead-list');if(!list)return;
  _condTaIdx=-1;
  // Empty input on focus → show 8 popular non-top-tier conditions as suggestions.
  if(q.length<1){
    const popular=Object.entries(CONDITIONS||{}).filter(([k])=>!(selectedConds.has(k)||TOP_CONDS.includes(k))).slice(0,8);
    if(!popular.length){list.style.display='none';list.innerHTML='';return;}
    list.style.display='block';
    list.innerHTML='<div class="drug-typeahead-hdr">More conditions</div>'+popular.map(([k,c],i)=>'<div class="drug-typeahead-item" role="option" data-key="'+escAttr(k)+'" data-idx="'+i+'" onclick="addSelectedCondition(\''+escAttrJs(k)+'\')"><span class="drug-ta-name">'+escHtml(c.label)+'</span></div>').join('');
    return;
  }
  const sugs=_condSuggestions(q);
  if(!sugs.length){list.style.display='none';list.innerHTML='';return;}
  list.style.display='block';
  list.innerHTML=sugs.map((s,i)=>'<div class="drug-typeahead-item" role="option" data-key="'+escAttr(s.key)+'" data-idx="'+i+'" onclick="addSelectedCondition(\''+escAttrJs(s.key)+'\')"><span class="drug-ta-name">'+escHtml(s.label)+'</span></div>').join('');
}
function onCondTypeaheadKey(ev){
  const list=document.getElementById('cond-typeahead-list');
  if(!list||list.style.display==='none')return;
  const items=list.querySelectorAll('.drug-typeahead-item');
  if(!items.length)return;
  if(ev.key==='ArrowDown'){ev.preventDefault();_condTaIdx=Math.min(items.length-1,_condTaIdx+1);items.forEach((el,i)=>el.classList.toggle('drug-ta-active',i===_condTaIdx));}
  else if(ev.key==='ArrowUp'){ev.preventDefault();_condTaIdx=Math.max(0,_condTaIdx-1);items.forEach((el,i)=>el.classList.toggle('drug-ta-active',i===_condTaIdx));}
  else if(ev.key==='Enter'){ev.preventDefault();const idx=_condTaIdx>=0?_condTaIdx:0;const k=items[idx].getAttribute('data-key');if(k)addSelectedCondition(k);}
  else if(ev.key==='Escape'){list.style.display='none';list.innerHTML='';_condTaIdx=-1;}
}
function addSelectedCondition(key){
  if(!key||!CONDITIONS[key])return;
  selectedConds.add(key);
  const input=document.getElementById('cond-typeahead-input');if(input)input.value='';
  const list=document.getElementById('cond-typeahead-list');if(list){list.style.display='none';list.innerHTML='';}
  renderCondChips();
  updatePfCounts&&updatePfCounts();
}
/* Close the condition typeahead suggestion list when the user clicks outside it. */
document.addEventListener('click',function(ev){
  if(!ev.target.closest('#cond-typeahead-input')&&!ev.target.closest('#cond-typeahead-list')){
    const list=document.getElementById('cond-typeahead-list');if(list){list.style.display='none';list.innerHTML='';_condTaIdx=-1;}
  }
});
function getCondSupps(){const s=new Set();selectedConds.forEach(k=>{const c=CONDITIONS[k];if(c&&Array.isArray(c.supps))c.supps.forEach(n=>s.add(n));});return s;}

/* ── Goals ── */
const GOALS={
  muscle:{label:'Muscle',supps:['Creatine monohydrate','Whey protein','EAAs (Essential amino acids)','HMB (β-Hydroxy-β-methylbutyrate)','Citrulline malate','Beta-Alanine']},
  weight_loss:{label:'Weight',supps:['Glucomannan (konjac root)','Berberine','Psyllium husk (Plantago ovata)','Fibre (general dietary)']},
  cognition:{label:'Cognition',supps:['Creatine monohydrate','Citicoline (CDP-Choline)','Bacopa monnieri','Alpha-GPC','Phosphatidylserine',"Lion's mane mushroom"]},
  energy:{label:'Energy',supps:['Creatine monohydrate','Rhodiola rosea','CoQ10 (Ubiquinol)','Acetyl-L-Carnitine (ALCAR)']},
  sleep:{label:'Sleep',supps:['Magnesium','L-Theanine','Glycine','Melatonin','Tart cherry (Montmorency)','Ashwagandha (KSM-66)']},
  mood:{label:'Mood',supps:['Saffron (Crocus sativus)','Omega-3 (EPA/DHA)','S-Adenosylmethionine (SAMe)','Vitamin D3','Folate (5-MTHF)']},
  immunity:{label:'Immunity',supps:['Vitamin D3','Zinc','Vitamin C (moderate dose)','Elderberry (Sambucus nigra)','Probiotics']},
  skin:{label:'Skin',supps:['Collagen peptides','Omega-3 (EPA/DHA)','Astaxanthin','Vitamin C (moderate dose)']},
  longevity:{label:'Anti-Aging',supps:['Creatine monohydrate','Omega-3 (EPA/DHA)','Vitamin D3','Magnesium','CoQ10 (Ubiquinol)','Glycine']},
  gut:{label:'Gut Health',supps:['Probiotics','Psyllium husk (Plantago ovata)','Fibre (general dietary)','Saccharomyces boulardii']},
  joints:{label:'Joints',supps:['Boswellia serrata','Collagen peptides','Curcumin (bioavailable form)','Omega-3 (EPA/DHA)']},
  recovery:{label:'Recovery',supps:['Tart cherry (Montmorency)','Curcumin (bioavailable form)','Magnesium','Omega-3 (EPA/DHA)','Collagen peptides','Glycine']},
  libido:{label:'Libido',supps:['Maca (Lepidium meyenii)','Tongkat ali (Eurycoma longifolia, standardised)','Ashwagandha (KSM-66)','Zinc','Citrulline (L-citrulline, pure form)']},
  heart:{label:'Heart',supps:['Omega-3 (EPA/DHA)','Vitamin K2 (MK-7)','CoQ10 (Ubiquinol)','Magnesium','Berberine']},
  hormonal:{label:'Hormonal',supps:['Ashwagandha (KSM-66)','Zinc','Magnesium','Selenium','Vitex / Chasteberry (Vitex agnus-castus)','Myo-inositol']},
  hair:{label:'Hair',supps:['Biotin (low-dose, deficiency)','Zinc','Iron','Omega-3 (EPA/DHA)','Collagen peptides','Saw palmetto (Serenoa repens)']}
};
let selectedGoals=new Set();
function renderGoalChips(){const el=document.getElementById('goal-chips');if(!el)return;el.innerHTML=Object.entries(GOALS).map(([k,g])=>`<div class="med-chip ${selectedGoals.has(k)?'on':''}" onclick="toggleGoal('${escAttrJs(k)}')">${escHtml(g.label)}</div>`).join('');}
function toggleGoal(k){selectedGoals.has(k)?selectedGoals.delete(k):selectedGoals.add(k);renderGoalChips();updatePfCounts();}
function getGoalSupps(){const s=new Set();selectedGoals.forEach(k=>{const g=GOALS[k];if(g&&Array.isArray(g.supps))g.supps.forEach(n=>s.add(n));});return s;}

/* ══════════════════════════════════════════════════════════════════════════
   7-STEP PROFILE WIZARD
   Maps UI goal cards to engine GOALS keys. Multi-select supported — each
   wizard goal can activate multiple engine GOALS keys simultaneously.
   ══════════════════════════════════════════════════════════════════════════ */

const WIZARD_GOALS = {
  sleep:      {label:'Sleep',             desc:'Fall asleep faster, stay asleep longer',         goals:['sleep'],                followup:{q:"What's your main sleep issue?",  opts:["Falling asleep","Staying asleep","Both","Daytime fatigue"]}},
  energy:     {label:'Energy & Focus',    desc:'Sharper mind, sustained energy through the day', goals:['energy','cognition'],    followup:{q:"What do you want most?",           opts:["Sustained energy","Mental clarity & focus","Both"]}},
  mood:       {label:'Mood & Stress',     desc:'Calm anxiety, manage stress, lift mood',          goals:['mood'],                 followup:{q:"What's your main concern?",      opts:["Anxiety & worry","Stress & burnout","Low mood","All of the above"]}},
  joints:     {label:'Joints & Recovery', desc:'Reduce pain, rebuild cartilage, recover faster', goals:['joints','recovery'],     followup:{q:"What's your main concern?",      opts:["Joint pain","Post-workout recovery","Cartilage & mobility"]}},
  heart:      {label:'Heart & Metabolic', desc:'Blood pressure, cholesterol, blood sugar',       goals:['heart'],                 followup:{q:"What are you focusing on?",       opts:["Blood pressure","Cholesterol","Blood sugar"]}},
  gut:        {label:'Gut Health',        desc:'Digestion, IBS, microbiome support',             goals:['gut'],                   followup:{q:"What's your main symptom?",      opts:["Bloating / gas","Irregular digestion","Microbiome support","General gut health"]}},
  hormonal:   {label:'Hormonal Balance',  desc:'Menopause, PCOS, thyroid, testosterone',         goals:['hormonal'],              followup:{q:"What applies to you?",            opts:["Menopause / perimenopause","PCOS","Thyroid support","Testosterone & vitality"]}},
  skin_hair:  {label:'Skin, Hair & Nails',desc:'Strengthen, restore, protect from within',      goals:['skin','hair'],           followup:{q:"What's your priority?",           opts:["Hair loss / thinning","Skin health & glow","Nail strength","All three"]}},
  healthspan: {label:'General Healthspan',desc:'Longevity, immunity, healthy aging',             goals:['longevity','immunity'],  followup:{q:"What matters most to you?",       opts:["Longevity & healthy aging","Immune support","Cognitive health"]}}
};

/* Wizard state */
let wizStep = 1;
const WIZ_TOTAL = 7;
/* Round-9: no pre-select. User must explicitly pick a plan style on Step 2.
   When still null, applyWizPlanStyleLimit() falls through and the engine
   shows the full ranked list (same as the Elaborate path). */
let wizPlanStyle = null;
let wizSelectedGoals = new Set(); // WIZARD_GOALS keys
/* Round-4 fix: track the highest step the user has reached so editP() can route
   them back to that step instead of always restarting at 1. */
let wizMaxReached = 1;

/* Toggle a wizard goal card — updates both wizard UI and engine selectedGoals Set */
function wizToggleGoal(key) {
  const wg = WIZARD_GOALS[key];
  if (!wg) return;
  if (wizSelectedGoals.has(key)) {
    wizSelectedGoals.delete(key);
    wg.goals.forEach(g => selectedGoals.delete(g));
  } else {
    wizSelectedGoals.add(key);
    wg.goals.forEach(g => selectedGoals.add(g));
  }
  _wizRenderGoalCards();
  updatePfCounts&&updatePfCounts();
}

function _wizRenderGoalCards() {
  document.querySelectorAll('.wiz-goal-card').forEach(function(card) {
    const key = card.dataset.goal;
    const sel = wizSelectedGoals.has(key);
    card.classList.toggle('wiz-goal-sel', sel);
    /* Round-4 a11y: keep aria-pressed in sync with visible state. */
    card.setAttribute('aria-pressed', sel ? 'true' : 'false');
    const fup = document.getElementById('wiz-fup-' + key);
    if (fup) fup.style.display = sel ? 'block' : 'none';
  });
}

/* Round-4 fix: persist follow-up choices (multi-select) so the engine can read them.
   wizFollowups is keyed by WIZARD_GOALS key → array of answer strings.
   Engine consumers: applyFollowupAdjustments() boosts/demotes specific supplements
   based on the union of rules across all selected answers per goal. */
let wizFollowups = Object.create(null);
function wizSelectFollowup(el) {
  const opts = el.closest('.wiz-followup-opts');
  if (!opts) return;
  /* Round-4 update: multi-select. Tap toggles the chip on/off; multiple per goal allowed. */
  const fupBlock = el.closest('.wiz-goal-followup');
  if (!fupBlock || !fupBlock.id || fupBlock.id.indexOf('wiz-fup-') !== 0) return;
  const goalKey = fupBlock.id.slice('wiz-fup-'.length);
  const answer = (el.textContent || '').trim();
  if (!goalKey || !answer) return;
  if (!Array.isArray(wizFollowups[goalKey])) wizFollowups[goalKey] = [];
  const arr = wizFollowups[goalKey];
  const idx = arr.indexOf(answer);
  if (idx >= 0) {
    arr.splice(idx, 1);
    el.classList.remove('sel');
    el.setAttribute('aria-checked','false');
  } else {
    arr.push(answer);
    el.classList.add('sel');
    el.setAttribute('aria-checked','true');
  }
  if (arr.length === 0) delete wizFollowups[goalKey];
}

/* Map (goalKey, follow-up answer) → { boost: [supp names], demote: [supp names] }.
   Read by applyFollowupAdjustments() after the main scoring pass. */
const FOLLOWUP_RULES = {
  sleep: {
    'Falling asleep':     { boost: ['L-Theanine','Glycine','Magnesium','Tart cherry (Montmorency)'], demote: [] },
    'Staying asleep':     { boost: ['Magnesium','Glycine','Tart cherry (Montmorency)'], demote: ['Melatonin'] },
    'Both':               { boost: ['Magnesium','Glycine','L-Theanine'], demote: [] },
    'Daytime fatigue':    { boost: ['Vitamin D3','Iron','Vitamin B12','CoQ10 (Ubiquinol)'], demote: ['Melatonin'] }
  },
  energy: {
    'Sustained energy':       { boost: ['CoQ10 (Ubiquinol)','Iron','Vitamin B12','Creatine monohydrate'], demote: [] },
    'Mental clarity & focus': { boost: ['L-Theanine','L-Theanine + caffeine (cognitive stack)','Bacopa monnieri','Citicoline (CDP-Choline)'], demote: [] },
    'Both':                   { boost: ['L-Theanine','CoQ10 (Ubiquinol)','Vitamin B12'], demote: [] }
  },
  mood: {
    'Anxiety & worry':     { boost: ['L-Theanine','Ashwagandha (KSM-66)','Magnesium'], demote: [] },
    'Stress & burnout':    { boost: ['Ashwagandha (KSM-66)','Rhodiola rosea','Magnesium'], demote: [] },
    'Low mood':            { boost: ['Saffron (Crocus sativus)','Omega-3 (EPA/DHA)','Vitamin D3','Folate (5-MTHF)'], demote: [] },
    'All of the above':    { boost: ['Ashwagandha (KSM-66)','Magnesium','Omega-3 (EPA/DHA)'], demote: [] }
  },
  joints: {
    'Joint pain':                { boost: ['Curcumin (bioavailable form)','Boswellia serrata','Omega-3 (EPA/DHA)'], demote: [] },
    'Post-workout recovery':     { boost: ['Tart cherry (Montmorency)','Curcumin (bioavailable form)','Magnesium'], demote: [] },
    'Cartilage & mobility':      { boost: ['Collagen peptides','Glucosamine / Chondroitin','Methylsulfonylmethane (MSM)'], demote: [] }
  },
  heart: {
    'Blood pressure':   { boost: ['Magnesium','CoQ10 (Ubiquinol)','Dietary Nitrate / Beetroot'], demote: [] },
    'Cholesterol':      { boost: ['Omega-3 (EPA/DHA)','Berberine','Psyllium husk (Plantago ovata)'], demote: [] },
    'Blood sugar':      { boost: ['Berberine','Cinnamon extract (Ceylon)','Chromium picolinate','Alpha-Lipoic Acid (ALA)'], demote: [] }
  },
  gut: {
    'Bloating / gas':         { boost: ['Probiotics','Saccharomyces boulardii','Peppermint oil (enteric-coated)'], demote: [] },
    'Irregular digestion':    { boost: ['Psyllium husk (Plantago ovata)','Probiotics','Fibre (general dietary)'], demote: [] },
    'Microbiome support':     { boost: ['Probiotics','Saccharomyces boulardii','Fibre (general dietary)'], demote: [] },
    'General gut health':     { boost: ['Probiotics','Psyllium husk (Plantago ovata)'], demote: [] }
  },
  hormonal: {
    'Menopause / perimenopause': { boost: ['Vitamin D3','Magnesium','Black cohosh (Cimicifuga racemosa)','Soy isoflavones'], demote: [] },
    'PCOS':                       { boost: ['Myo-inositol','Vitamin D3','Berberine'], demote: [] },
    'Thyroid support':            { boost: ['Selenium','Zinc','Iodine'], demote: [] },
    'Testosterone & vitality':    { boost: ['Ashwagandha (KSM-66)','Zinc','Vitamin D3','Tongkat ali (Eurycoma longifolia, standardised)'], demote: [] }
  },
  skin_hair: {
    'Hair loss / thinning':       { boost: ['Iron','Zinc','Saw palmetto (Serenoa repens)','Biotin (low-dose, deficiency)'], demote: [] },
    'Skin health & glow':         { boost: ['Collagen peptides','Astaxanthin','Vitamin C (moderate dose)','Omega-3 (EPA/DHA)'], demote: [] },
    'Nail strength':              { boost: ['Biotin (low-dose, deficiency)','Collagen peptides','Zinc'], demote: [] },
    'All three':                  { boost: ['Collagen peptides','Biotin (low-dose, deficiency)','Omega-3 (EPA/DHA)'], demote: [] }
  },
  healthspan: {
    'Longevity & healthy aging':  { boost: ['Creatine monohydrate','Omega-3 (EPA/DHA)','Vitamin D3','CoQ10 (Ubiquinol)','NMN / NAD+ precursors'], demote: [] },
    'Immune support':             { boost: ['Vitamin D3','Zinc','Vitamin C (moderate dose)'], demote: [] },
    'Cognitive health':           { boost: ['Omega-3 (EPA/DHA)','Citicoline (CDP-Choline)','Bacopa monnieri','Creatine monohydrate'], demote: [] }
  }
};

/* Dev-time integrity check (2026-05-29): every supplement a follow-up rule can
   boost/demote MUST resolve to a registered supplement in _suppByName, or the
   rule silently no-ops (the Pass-2 add guard requires _suppByName.has(n)).
   Logs once to the console; never throws, so it can't break a production load. */
(function _assertFollowupNames(){
  try{
    if(typeof _suppByName === 'undefined' || typeof FOLLOWUP_RULES === 'undefined') return;
    const missing = new Set();
    Object.keys(FOLLOWUP_RULES).forEach(function(g){
      Object.keys(FOLLOWUP_RULES[g]).forEach(function(ans){
        const rule = FOLLOWUP_RULES[g][ans] || {};
        (rule.boost||[]).concat(rule.demote||[]).forEach(function(n){
          if(!_suppByName.has(n)) missing.add(n);
        });
      });
    });
    if(missing.size){
      console.warn('[SupplementScore] FOLLOWUP_RULES references '+missing.size+' unregistered supplement name(s) — these boosts/demotes silently no-op:', [...missing]);
    }
  }catch(e){ /* dev assertion must never break load */ }
})();

/* Apply follow-up boosts/demotes after main scoring. Mutates `recs` in place.
   Boost = move higher in tier-equal sort (small +5 fit nudge); demote = small -5 nudge. */
/* BUGFIX (audit): the previous body referenced r.fit, which is never set on
   rec objects, so the boost/demote arithmetic was a no-op. The user was told
   follow-ups change rankings — they didn't. Now:
     - Boosted supp NOT in recs → push it in as a 'consider' goal-extra
       (skipping anything blocked by the user's mi.avoid / hiddenSupps).
     - Boosted supp already in recs at 'consider' tier → promote to
       'recommended' so it surfaces above the score-filter cutoff.
     - Demoted supp at 'consider' tier → drop from recs entirely.
     - Demoted supp at 'essential' / 'recommended' → bump down one tier. */
function applyFollowupAdjustments(recs) {
  if (!recs) return recs;
  const boosts = new Set(), demotes = new Set();
  Object.keys(wizFollowups).forEach(function(goalKey) {
    const ansList = wizFollowups[goalKey];
    if (!Array.isArray(ansList)) return;
    ansList.forEach(function(ans) {
      const rules = FOLLOWUP_RULES[goalKey] && FOLLOWUP_RULES[goalKey][ans];
      if (!rules) return;
      (rules.boost || []).forEach(function(n) { boosts.add(n); });
      (rules.demote || []).forEach(function(n) { demotes.add(n); });
    });
  });
  if (!boosts.size && !demotes.size) return recs;
  /* Avoid blocked names: profileAugmentationPass already trimmed mi.avoid /
     allergy / drug-pair-avoid items from recs, but we need to re-check before
     ADDING anything new from a boost rule. */
  const blockedNames = new Set();
  if (typeof hiddenSupps !== 'undefined' && hiddenSupps && hiddenSupps.size) {
    hiddenSupps.forEach(function(n){ blockedNames.add(n); });
  }
  if (typeof window !== 'undefined' && Array.isArray(window._profileBlocked)) {
    window._profileBlocked.forEach(function(b){ if(b && b.n) blockedNames.add(b.n); });
  }
  /* Pass 1: in-place mutation for items already in recs. */
  for (let i = recs.length - 1; i >= 0; i--) {
    const r = recs[i];
    if (boosts.has(r.n)) {
      r._followupBoost = true;
      if (r.p === 'consider') r.p = 'recommended';
    }
    if (demotes.has(r.n)) {
      r._followupDemote = true;
      if (r.p === 'consider') {
        recs.splice(i, 1);
      } else if (r.p === 'recommended') {
        r.p = 'consider';
      } else if (r.p === 'essential') {
        r.p = 'recommended';
      }
    }
  }
  /* Pass 2: add boosted supps that aren't on the plan yet. */
  const recNames = new Set(recs.map(function(x){ return x.n; }));
  boosts.forEach(function(n) {
    if (recNames.has(n)) return;
    if (blockedNames.has(n)) return;
    if (typeof _suppByName === 'undefined' || !_suppByName.has(n)) return;
    const s = _suppByName.get(n);
    recs.push({
      n: s.n, p: 'consider', tier: s.t, tf: false,
      e: s.e, s: s.s, why: 'Added because of your goal follow-up answer.',
      dose: s.dose, _goalExtra: true, _followupBoost: true
    });
  });
  return recs;
}

/* Select plan style (called from plan card clicks) */
function wizSelectPlan(style) {
  wizPlanStyle = style;
  document.querySelectorAll('.wiz-plan-card').forEach(card => {
    card.classList.toggle('wiz-plan-sel', card.dataset.style === style);
  });
}

/* Navigation */
function _cancelInflightLoader() {
  /* Round-4 fix: cancel any in-flight loader RAF on wizard navigation,
     so an Edit-back doesn't let a stale render fall through to _showRecs(). */
  if (typeof _genRecsRaf !== 'undefined' && _genRecsRaf) {
    cancelAnimationFrame(_genRecsRaf);
    _genRecsRaf = null;
  }
  const lo = document.getElementById('v-loading');
  if (lo) lo.classList.remove('vis');
  const btn = document.getElementById('wiz-next-btn');
  if (btn) btn.disabled = false;
}
function wizNext() {
  _cancelInflightLoader();
  if (wizStep >= WIZ_TOTAL) { genRecs(); return; }
  // Step 1 soft nudge: if no goals selected, briefly show an informational note before continuing
  if (wizStep === 1 && wizSelectedGoals.size === 0) {
    const existing = document.getElementById('wiz-no-goal-note');
    if (!existing) {
      const note = document.createElement('div');
      note.id = 'wiz-no-goal-note';
      note.style.cssText = 'font-size:12px;color:#D97706;background:rgba(217,119,6,.07);border:1px solid rgba(217,119,6,.18);border-radius:8px;padding:8px 12px;margin-top:4px;margin-bottom:2px;animation:wizIn .2s ease';
      note.textContent = 'No goal selected — your plan will be based on your age & sex. You can always add goals later by editing your profile.';
      const nav = document.querySelector('.wiz-nav');
      if (nav) nav.parentNode.insertBefore(note, nav);
      setTimeout(() => { if (note.parentNode) note.parentNode.removeChild(note); }, 4000);
    }
  }
  wizStep++;
  _wizShowStep(wizStep);
}
function wizBack() {
  if (wizStep <= 1) return;
  wizStep--;
  _wizShowStep(wizStep);
}
function _wizShowStep(n, silent) {
  document.querySelectorAll('.wiz-step').forEach(el => el.classList.remove('wiz-active'));
  const el = document.getElementById('wiz-step-' + n);
  if (el) el.classList.add('wiz-active');
  if (n > wizMaxReached) wizMaxReached = n;
  /* Round-4: paint the jump-rail (if rendered) so the active dot matches current step. */
  if (typeof _wizPaintJumpRail === 'function') _wizPaintJumpRail();
  const pct = Math.round((n / WIZ_TOTAL) * 100);
  const fill = document.getElementById('wiz-prog-fill');
  if (fill) fill.style.width = pct + '%';
  /* Round-4 a11y: keep aria-valuenow in sync with the visible progress. */
  const track = document.getElementById('wiz-prog-track');
  if (track) track.setAttribute('aria-valuenow', String(pct));
  const lbl = document.getElementById('wiz-step-label');
  if (lbl) lbl.textContent = 'Step ' + n + ' of ' + WIZ_TOTAL;
  const pctEl = document.getElementById('wiz-step-pct');
  if (pctEl) pctEl.textContent = pct + '%';
  const backBtn = document.getElementById('wiz-back-btn');
  if (backBtn) backBtn.style.display = n === 1 ? 'none' : 'flex';
  const nextBtn = document.getElementById('wiz-next-btn');
  /* Round-16: shortened "Generate my plan →" to "Generate Plan →" so the button
     fits cleanly on narrow phone viewports without ellipsing. */
  if (nextBtn) nextBtn.textContent = n === WIZ_TOTAL ? 'Generate Plan →' : 'Next →';
  // Lazy renders when steps become visible
  if (n === 4) renderCondChips&&renderCondChips();
  if (n === 6) { renderDietChips&&renderDietChips(); renderAllergyChips&&renderAllergyChips(); }
  // Scroll step top into view when the reader advances. The boot call
  // passes silent so a refresh does not scrollIntoView the hidden wizard.
  if (silent) return;
  const wrap = document.getElementById('wiz-step-' + n);
  if (wrap) { try { wrap.scrollIntoView({behavior:'smooth', block:'nearest'}); } catch(e){} }
}

/* Add medication combo shortcuts (searches DRUG_INTERACTIONS.drugs by name substring) */
function wizAddMedCombo(names) {
  names.forEach(function(name) {
    if (typeof _drugSuggestions === 'function') {
      const matches = _drugSuggestions(name);
      if (matches.length > 0 && typeof addSelectedDrug === 'function') {
        addSelectedDrug(matches[0].key);
      }
    }
  });
}

/* After _showRecs renders cards, trim to top 4 if wizPlanStyle === 'simple' */
function applyWizPlanStyleLimit() {
  if (wizPlanStyle !== 'simple') return;
  let shown = 0;
  // Support both old (.supp-card) and new (.rn-card) card classes
  const allCards = document.querySelectorAll('#supp-cards-container .supp-card, #supp-cards-container .rn-card');
  allCards.forEach(function(card) {
    const keep = shown < 4;
    card.style.display = keep ? '' : 'none';
    if (keep) shown++;
  });
  // Hide tier group headers whose cards are all hidden (both old and new class names)
  document.querySelectorAll('#supp-cards-container .tier-sec-hdr, #supp-cards-container .rn-tier-hdr').forEach(function(hdr) {
    // New design: cards are direct siblings of the header, not wrapped in a group div
    let sibling = hdr.nextElementSibling;
    let hasVisible = false;
    while (sibling && (sibling.classList.contains('rn-card') || sibling.classList.contains('supp-card') || sibling.classList.contains('supp-cards'))) {
      if (sibling.classList.contains('supp-cards')) {
        hasVisible = hasVisible || [...sibling.querySelectorAll('.supp-card')].some(c => c.style.display !== 'none');
      } else {
        hasVisible = hasVisible || sibling.style.display !== 'none';
      }
      sibling = sibling.nextElementSibling;
    }
    hdr.style.display = hasVisible ? '' : 'none';
  });
}

/* Render the 9 wizard goal cards into #wiz-goal-cards, each with its own inline follow-up */
function wizInit() {
  const container = document.getElementById('wiz-goal-cards');
  if (!container) return;
  container.innerHTML = Object.entries(WIZARD_GOALS).map(function([k, wg]) {
    /* Round-4 update: follow-ups are multi-select. Use role="group" + aria-checked
       on each option (semantically a checkbox set, not a radio set). */
    const fupHtml = wg.followup
      ? '<div class="wiz-goal-followup" id="wiz-fup-' + escAttr(k) + '" style="display:none">' +
          '<div class="wiz-followup" role="group" aria-label="' + escAttr(wg.followup.q) + '">' +
            '<div class="wiz-followup-label">' + escHtml(wg.followup.q) + ' <span class="wiz-followup-hint">(pick any that apply)</span></div>' +
            '<div class="wiz-followup-opts">' +
              wg.followup.opts.map(function(o){ return '<div class="wiz-fopt" role="checkbox" tabindex="0" aria-checked="false" onclick="wizSelectFollowup(this)" onkeydown="if(event.key===\'Enter\'||event.key===\' \'){event.preventDefault();wizSelectFollowup(this);}">' + escHtml(o) + '</div>'; }).join('') +
            '</div>' +
          '</div>' +
        '</div>'
      : '';
    return '<div class="wiz-goal-card-wrap">' +
      /* Round-4 a11y: card is a button; supports keyboard activation. */
      '<div class="wiz-goal-card" data-goal="' + escAttr(k) + '" role="button" tabindex="0" aria-pressed="false" aria-label="' + escAttr(wg.label) + '" onclick="wizToggleGoal(\'' + escAttrJs(k) + '\')" onkeydown="if(event.key===\'Enter\'||event.key===\' \'){event.preventDefault();wizToggleGoal(\'' + escAttrJs(k) + '\');}">' +
        '<div><div class="wiz-goal-label">' + escHtml(wg.label) + '</div><div class="wiz-goal-desc">' + escHtml(wg.desc) + '</div></div>' +
        '<div class="wiz-goal-check"><svg width="10" height="10" viewBox="0 0 12 12" fill="none"><polyline points="2,6 5,9 10,3" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></div>' +
      '</div>' +
      fupHtml +
    '</div>';
  }).join('');
  /* Round-9: no pre-selection on Step 2 — user must pick.
     silent: the wizard is display:none on first paint. scrollIntoView
     here still ran on every homepage load. */
  _wizShowStep(1, true);
}

/* ──────────────────────────────────────────────────────────────────────────
   Plan B1 — Health Status inputs (kidney function, liver function, allergies,
   smoking). These feed profileAugmentationPass to filter/demote recs.
   Persisted via saveProfile / loadProfile on existing localStorage keys.
   ────────────────────────────────────────────────────────────────────────── */
const ALLERGY_OPTIONS = [
  {key:'fish', label:'Fish'},
  {key:'shellfish', label:'Shellfish'},
  {key:'soy', label:'Soy'},
  {key:'dairy', label:'Dairy / lactose'},
  {key:'gluten', label:'Gluten / wheat'},
  {key:'eggs', label:'Eggs'},
  {key:'tree_nuts', label:'Tree nuts'},
  {key:'mushroom', label:'Mushroom'},
  {key:'bee', label:'Bee products (royal jelly, propolis)'}
];
let selectedAllergies = new Set();

// Plan B1 round 2 — Diet pattern (multi-select)
const DIET_OPTIONS = [
  {key:'vegan', label:'Vegan'},
  {key:'vegetarian', label:'Vegetarian'},
  {key:'pescatarian', label:'Pescatarian'},
  {key:'keto', label:'Keto / low-carb'},
  {key:'low_fodmap', label:'Low-FODMAP'},
  {key:'halal', label:'Halal'},
  {key:'kosher', label:'Kosher'},
  {key:'mediterranean', label:'Mediterranean'}
];
let selectedDiets = new Set();
function renderDietChips(){
  const el=document.getElementById('diet-chips');
  if(!el)return;
  el.innerHTML = DIET_OPTIONS.map(d => `<div class="med-chip ${selectedDiets.has(d.key)?'on':''}" role="checkbox" tabindex="0" aria-checked="${selectedDiets.has(d.key)?'true':'false'}" onclick="toggleDiet('${escAttrJs(d.key)}')" onkeydown="_chipKeydown(event)">${escHtml(d.label)}</div>`).join('');
}
function toggleDiet(k){
  selectedDiets.has(k) ? selectedDiets.delete(k) : selectedDiets.add(k);
  renderDietChips();
  updatePfCounts();
  onHealthChange();
}

// Diet → supplement-name patterns. Used by profileAugmentationPass to filter
// or demote based on user's diet selection.
const DIET_TO_SUPP_PATTERNS = {
  vegan: {
    avoid: [
      /^cod liver oil/i, /^krill oil/i, /^calamari oil/i, /^fish oil/i,
      /^omega-3 \(EPA\/DHA\)|^omega-3 \(high dose\)|^omega-3 DHA-dominant|^omega-3 triglyceride/i,
      /^whey protein|^casein protein|^colostrum \(bovine\)|bovine colostrum|^bone broth protein/i,
      /^beef organ|^desiccated beef/i,
      /^royal jelly|^bee pollen|^bee propolis|^propolis/i,
      /^pancreatin|porcine|gelatin/i,
      /^lactoferrin/i,
      /^collagen peptides|^collagen for muscle|^collagen type|^collagen \+/i
    ],
    reason: 'animal-derived'
  },
  vegetarian: {
    avoid: [
      /^cod liver oil/i, /^krill oil/i, /^calamari oil/i, /^fish oil/i,
      /^omega-3 \(EPA\/DHA\)|^omega-3 \(high dose\)|^omega-3 DHA-dominant|^omega-3 triglyceride/i,
      /^pancreatin|porcine/i
    ],
    reason: 'fish/animal-derived'
  },
  low_fodmap: {
    avoid: [
      /^inulin \/ FOS|^FOS$|^inulin/i,
      /^GOS|^galacto-oligosaccharide/i,
      /^XOS|^xylo-oligosaccharide/i,
      /^acacia fiber/i  // soluble but mild fermentation
    ],
    reason: 'high-FODMAP / fermentable'
  },
  keto: {
    /* Round-4 fix: keto used to be a no-op even though it's listed as a diet option.
       Now boosts MCT, electrolytes, magnesium, sodium — the supplements known to
       prevent the "keto flu". No avoid list. */
    boost: [
      /^MCT oil/i,
      /^electrolytes? /i, /^electrolyte (?:salts?|powder|blend)/i,
      /^sodium /i, /^potassium /i,
      /^magnesium /i,
      /^carnitine|^L-carnitine|^acetyl-L-carnitine/i
    ],
    reason: 'keto / low-carb context'
  },
  pescatarian: {
    /* Round-4 fix: was listed as an option but pattern was never defined.
       Removes land-animal collagen but keeps fish-derived omega-3s. */
    avoid: [
      /^bovine colostrum|^colostrum \(bovine\)|^beef organ|^desiccated beef/i,
      /^bone broth protein/i,
      /^pancreatin|porcine|gelatin/i,
      /^collagen peptides \(bovine\)|^collagen for muscle \(bovine\)/i
    ],
    reason: 'land-animal-derived'
  },
  mediterranean: {
    /* Round-4 fix: additive context — boost the supplements that underwrite
       the Mediterranean diet's evidence base (omega-3, polyphenols, olive-oil
       antioxidants). No avoid list — diet is permissive. */
    boost: [
      /^omega-3 \(EPA\/DHA\)|^omega-3 \(high dose\)/i,
      /^extra-virgin olive oil|^olive (?:leaf|polyphenol)/i,
      /^resveratrol|^pomegranate|^quercetin/i,
      /^vitamin D3/i
    ],
    reason: 'Mediterranean diet context'
  },
  halal: {
    avoid: [
      /gelatin|porcine|pancreatin/i
    ],
    reason: 'pork-derived / gelatin (non-halal)'
  },
  kosher: {
    avoid: [
      /porcine|pancreatin/i
    ],
    reason: 'pork-derived (non-kosher)'
  }
};
function renderAllergyChips(){
  const el=document.getElementById('allergy-chips');
  if(!el)return;
  el.innerHTML = ALLERGY_OPTIONS.map(a => `<div class="med-chip ${selectedAllergies.has(a.key)?'on':''}" role="checkbox" tabindex="0" aria-checked="${selectedAllergies.has(a.key)?'true':'false'}" onclick="toggleAllergy('${escAttrJs(a.key)}')" onkeydown="_chipKeydown(event)">${escHtml(a.label)}</div>`).join('');
}
function toggleAllergy(k){
  selectedAllergies.has(k) ? selectedAllergies.delete(k) : selectedAllergies.add(k);
  renderAllergyChips();
  updatePfCounts();
  onHealthChange();
}
function onHealthChange(){
  // Hook for save-on-change. The actual augmentation reads the DOM at recommendation time.
  if(typeof saveProfile === 'function') try{saveProfile();}catch(_){}
}

// Allergen → supplement-name heuristics. Used by profileAugmentationPass.
/* Round-4 fix: fish-allergy pattern was previously a strict subset of the vegan
   diet pattern, letting through DHA-only oil, anchovy/sardine/bonito-derived
   products, and triglyceride-form omega-3s. Broadened to catch the full fish/
   marine-derived set. (Algal DHA is plant-derived → safe.) */
const ALLERGY_TO_SUPP_PATTERNS = {
  fish: [/cod liver|krill|calamari|fish oil|sardine|anchovy|bonito|sprat|mackerel|salmon oil|herring|^omega-3 \(EPA\/DHA\)|^omega-3 \(high dose\)|^omega-3 dha|omega-3 triglyceride|omega-3 (?:re-)?esterified/i],
  shellfish: [/krill|^glucosamine \(sulfate, shellfish|chitosan/i],
  soy: [/^soy isoflavones|tocotrienol.*annatto/i],  // most soy lecithin is fine
  dairy: [/whey protein|casein protein|colostrum|dairy|lactoferrin/i],
  gluten: [/wheatgrass|barley grass/i],
  eggs: [/egg(?:shell|white|yolk)/i],
  tree_nuts: [/walnut|almond|hazelnut|pecan|pistachio|cashew/i],
  mushroom: [/reishi|cordyceps|chaga|maitake|shiitake|turkey tail|psk|psp|ahcc|tremella|lion'?s mane|mushroom/i],
  bee: [/royal jelly|bee pollen|bee propolis|propolis/i]
};

function getHealthStatus(){
  return {
    kidney: (typeof document!=='undefined' && document.getElementById('kidney-fn')?.value) || 'normal',
    liver: (typeof document!=='undefined' && document.getElementById('liver-fn')?.value) || 'normal',
    smoking: (typeof document!=='undefined' && document.getElementById('smoking-status')?.value) || 'never',
    allergies: [...selectedAllergies],
    diets: typeof selectedDiets !== 'undefined' ? [...selectedDiets] : []
  };
}

/* ── BMI calculator ── */
/* Round-5 fix: previously _clampInt mutated the input value on every oninput
   event, so a user typing "175" had their input rewritten to "70" the moment
   they typed the first digit "1" (1 < 70 → clamped). Now we read the value
   without mutating during typing — bail silently on out-of-range — and only
   snap to bounds on blur (see _clampOnBlur, wired via onblur in the inputs). */
function _readInt(el, min, max){
  if(!el || el.value === '' || el.value == null) return null;
  const n = parseInt(el.value, 10);
  if(isNaN(n)) return null;
  if(n < min || n > max) return null;
  return n;
}
function _clampOnBlur(el, min, max){
  if(!el || el.value === '' || el.value == null) return;
  let n = parseInt(el.value, 10);
  if(isNaN(n)){ el.value = ''; return; }
  if(n < min){ n = min; el.value = String(n); }
  if(n > max){ n = max; el.value = String(n); }
  /* Recompute BMI now that the value is in range. */
  if(typeof calcBMI === 'function') calcBMI();
}
/* Round-11 (2026-05-29): metric (cm/kg) support. Non-US users couldn't enter
   accurate body data, silently disabling every weight-based dose. A unit toggle
   on the Height & Weight step switches between imperial and metric input rows;
   _readBodyMetrics() is the single source both calcBMI and getPersonalizedDose
   read, so doses and BMI stay unit-correct. Internals remain in kg + metres. */
function _bodyUnit(){ return (typeof window!=='undefined' && window._ssBodyUnit==='metric') ? 'metric' : 'imperial'; }
function setBodyUnit(unit){
  unit = (unit==='metric') ? 'metric' : 'imperial';
  if(typeof window!=='undefined') window._ssBodyUnit = unit;
  const imp=document.getElementById('hw-imperial'), met=document.getElementById('hw-metric');
  if(imp) imp.style.display = (unit==='imperial') ? 'flex' : 'none';
  if(met) met.style.display = (unit==='metric') ? 'flex' : 'none';
  const bi=document.getElementById('hw-unit-imperial'), bm=document.getElementById('hw-unit-metric');
  if(bi){ bi.classList.toggle('on', unit==='imperial'); bi.setAttribute('aria-pressed', unit==='imperial'?'true':'false'); }
  if(bm){ bm.classList.toggle('on', unit==='metric'); bm.setAttribute('aria-pressed', unit==='metric'?'true':'false'); }
  if(typeof calcBMI==='function') calcBMI();
}
/* Returns {wtKg, htM, bmi} from whichever unit is active; 0 for empty/out-of-range
   (matches the per-field clamps) so mid-typing shows no BMI and disables doses. */
function _readBodyMetrics(){
  if(_bodyUnit()==='metric'){
    const cm=parseFloat(document.getElementById('prof-height-cm')?.value)||0;
    const kg=parseFloat(document.getElementById('prof-weight-kg')?.value)||0;
    const wtKg=(kg>=30 && kg<=270)?kg:0;
    const htM=(cm>=90 && cm<=250)?cm/100:0;
    return {wtKg, htM, bmi:(wtKg>0 && htM>0)?(wtKg/(htM*htM)):0};
  }
  const wt=parseFloat(document.getElementById('prof-weight')?.value)||0;
  const ft=parseInt(document.getElementById('prof-height-ft')?.value)||0;
  const inch=parseInt(document.getElementById('prof-height-in')?.value)||0;
  const totalIn=(ft*12)+inch;
  const wtKg=(wt>=70 && wt<=600)?wt*0.453592:0;
  const htM=(ft>=3 && ft<=7)?totalIn*0.0254:0;
  return {wtKg, htM, bmi:(wtKg>0 && htM>0)?(wtKg/(htM*htM)):0};
}
function calcBMI(){
  const el=document.getElementById('bmi-display');
  if(!el)return;
  /* Read without mutating; empty / out-of-range → no BMI shown (user is mid-typing). */
  const m=_readBodyMetrics();
  if(!(m.wtKg>0)||!(m.htM>0)){el.innerHTML='';return;}
  const bmi=m.bmi;
  if(bmi<10||bmi>80){el.innerHTML='<span style="color:var(--color-text-tertiary)">Check height/weight — values look unusual.</span>';return;}
  /* Round-7: dropped the (Underweight/Healthy/Overweight/Obese) parenthetical
     since users found it judgmental and unnecessary. Color-code the number itself. */
  const clr=bmi<18.5?'#D97706':bmi<25?'#16A34A':bmi<30?'#D97706':'#DC2626';
  el.innerHTML='BMI&nbsp;<b style="color:'+clr+'">'+bmi.toFixed(1)+'</b>';
}

/* ── Profile persistence: localStorage + URL + email ── */
function saveProfile(){
  const profile={age:document.getElementById('asl').value,sex:sex,meds:[...selectedMeds],
    /* Persist the typeahead-picked specific drugs too. Without this,
       'Your last profile has been restored' would show '1 selected' but
       no removable chip — the drug was internally remembered (selectedMeds
       class) but the specific drug name was lost. */
    drugs:(typeof selectedDrugs!=='undefined')?[...selectedDrugs]:[],
    conds:[...selectedConds],goals:[...selectedGoals],
    wizGoals:[...wizSelectedGoals],wizPlanStyle:wizPlanStyle,
    wizFollowups:Object.assign({},wizFollowups),
    heightFt:document.getElementById('prof-height-ft')?.value||'',heightIn:document.getElementById('prof-height-in')?.value||'',weight:document.getElementById('prof-weight')?.value||'',
    bodyUnit:(typeof _bodyUnit==='function')?_bodyUnit():'imperial',heightCm:document.getElementById('prof-height-cm')?.value||'',weightKg:document.getElementById('prof-weight-kg')?.value||'',
    bloodWork:Object.keys(bloodWork).length>0?bloodWork:undefined,
    // Plan B1 — Health Status fields
    pregnantOrBf:pregnantOrBf,
    kidney_fn:document.getElementById('kidney-fn')?.value||'normal',
    liver_fn:document.getElementById('liver-fn')?.value||'normal',
    smoking:document.getElementById('smoking-status')?.value||'never',
    allergies:[...selectedAllergies],
    diets:[...selectedDiets]};
  lsSet('ss-profile',JSON.stringify(profile));
}

/* ── PDF generation ──
   jspdf (~366KB CDN) is lazy-loaded on first Download click via loadJsPDF().
   generatePDF lives in pdf-export.js (still loaded with the plan page). */
function loadJsPDF(){
  return new Promise((resolve,reject)=>{
    if(window.jspdf)return resolve();
    const s=document.createElement('script');
    s.src='https://unpkg.com/jspdf@2.5.2/dist/jspdf.umd.min.js';
    s.onload=resolve;s.onerror=reject;document.head.appendChild(s);
  });
}

/* Round-10: tiny email-prompt before triggering downloadPDF. Email is optional
   and stored locally only — the engine reads it later to notify the user if
   their plan can be optimized based on new research. */
function openDownloadPrompt(){
  const m = document.getElementById('dl-prompt');
  if(!m){ downloadPDF(); return; }
  /* Pre-fill if we already have an email saved. */
  try{
    const saved = lsGet('ss-plan-notify-email');
    const inp = document.getElementById('dl-prompt-email');
    if(inp && saved) inp.value = saved;
  }catch(_){}
  m.style.display = 'flex';
  document.body.style.overflow = 'hidden';
  setTimeout(function(){
    const inp = document.getElementById('dl-prompt-email');
    if(inp) try{inp.focus();}catch(_){}
  }, 30);
  /* Esc closes; Enter on the input commits. */
  document.addEventListener('keydown', _dlPromptKey);
}
function closeDownloadPrompt(){
  const m = document.getElementById('dl-prompt');
  if(m) m.style.display = 'none';
  document.body.style.overflow = '';
  document.removeEventListener('keydown', _dlPromptKey);
}
function _dlPromptKey(e){
  if(e.key === 'Escape'){ e.preventDefault(); closeDownloadPrompt(); return; }
  if(e.key === 'Enter' && document.activeElement && document.activeElement.id === 'dl-prompt-email'){
    e.preventDefault(); confirmDownloadPrompt(false); return;
  }
  /* a11y (2026-05-29): trap Tab within the dialog so focus can't leak to the
     page behind the overlay while it's open. */
  if(e.key === 'Tab'){
    const m = document.getElementById('dl-prompt');
    if(!m || m.style.display === 'none') return;
    const f = m.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
    if(!f.length) return;
    const first = f[0], last = f[f.length - 1];
    if(e.shiftKey && document.activeElement === first){ e.preventDefault(); last.focus(); }
    else if(!e.shiftKey && document.activeElement === last){ e.preventDefault(); first.focus(); }
  }
}
function confirmDownloadPrompt(skip){
  const inp = document.getElementById('dl-prompt-email');
  const email = inp ? String(inp.value || '').trim() : '';
  if(!skip && email && email.indexOf('@') > 0){
    try{ lsSet('ss-plan-notify-email', email); }catch(_){}
  }
  closeDownloadPrompt();
  /* Fire the actual download. */
  if(typeof downloadPDF === 'function') downloadPDF();
}

async function downloadPDF(){
  try{await loadJsPDF();}catch(e){console.error('PDF library failed to load:',e);alert('Could not generate PDF — please check your internet connection and try again.');return;}
  const age=document.getElementById('asl').value;
  /* Round-11: only the Summary Card PDF is generated for now. The Full Guide
     is on hold while the summary layout is being polished — uncomment the
     two lines below to bring it back. */
  const summaryDoc=generatePDF('summary');
  if(summaryDoc)summaryDoc.save('SupplementScore-'+age+'yo-SummaryCard.pdf');
  // const fullDoc=generatePDF('full');
  // if(fullDoc)fullDoc.save('SupplementScore-'+age+'yo-FullGuide.pdf');
}

function loadProfile(){
  try{
    const saved=lsGet('ss-profile');
    if(!saved)return false;
    const p=JSON.parse(saved);
    if(p.age){const asl=document.getElementById('asl');if(asl){asl.value=p.age;updAge(p.age);}}
    // Validate sex against the known set; an invalid value silently falls through to
    // sex==='' default elsewhere, which was previously the source of subtle "looks like
    // female by default" bugs after a tampered or stale localStorage payload.
    if(p.sex==='fp'){pickSex('f');setPregnantOrBf(true);}
    else if(p.sex==='m'||p.sex==='f'){
      pickSex(p.sex);
      if(p.pregnantOrBf===true)setPregnantOrBf(true);
      else if(p.pregnantOrBf===false)setPregnantOrBf(false);
      else{pregnantOrBf=null;_paintSex();}
    }
    // Filter persisted Set members against the live key tables. A previous session may
    // have saved a med/condition/goal key that has since been removed from data.js;
    // without this filter, downstream code would do MEDS[k].avoid.forEach(...) and crash.
    if(Array.isArray(p.meds)){selectedMeds=new Set(p.meds.filter(k=>MEDS&&MEDS[k]));renderMedChips();}
    /* Restore typeahead-picked specific drugs + render their X-removable
       chips. Filter against the live drug catalogue so a stale payload
       can't reference a drug key that no longer exists. */
    if(Array.isArray(p.drugs) && typeof selectedDrugs!=='undefined'){
      var _drugCat = (typeof DRUG_INTERACTIONS!=='undefined' && DRUG_INTERACTIONS.drugs) ? DRUG_INTERACTIONS.drugs : {};
      selectedDrugs = new Set(p.drugs.filter(function(k){return _drugCat[k];}));
      if(typeof renderDrugChips==='function') renderDrugChips();
    }
    if(Array.isArray(p.conds)){selectedConds=new Set(p.conds.filter(k=>CONDITIONS&&CONDITIONS[k]));renderCondChips();}
    if(Array.isArray(p.goals)){selectedGoals=new Set(p.goals.filter(k=>GOALS&&GOALS[k]));renderGoalChips();}
    if(Array.isArray(p.wizGoals)){wizSelectedGoals=new Set(p.wizGoals.filter(k=>WIZARD_GOALS&&WIZARD_GOALS[k]));_wizRenderGoalCards&&_wizRenderGoalCards();}
    /* Round-4 fix: restore Step-1 follow-up answers (multi-select), validating
       against live FOLLOWUP_RULES. Accepts both legacy string shape (single
       answer) and the new array shape — coerces to array on read. */
    if(p.wizFollowups && typeof p.wizFollowups==='object'){
      wizFollowups = Object.create(null);
      Object.keys(p.wizFollowups).forEach(function(k){
        if(!WIZARD_GOALS[k] || !FOLLOWUP_RULES[k]) return;
        let v = p.wizFollowups[k];
        if (typeof v === 'string') v = [v];
        if (!Array.isArray(v)) return;
        const valid = v.filter(function(s){ return typeof s==='string' && FOLLOWUP_RULES[k][s]; });
        if (valid.length) wizFollowups[k] = valid;
      });
      // Re-paint .sel state on any visible follow-up chips for the answers.
      Object.keys(wizFollowups).forEach(function(k){
        const block=document.getElementById('wiz-fup-'+k);
        if(!block)return;
        const set = new Set(wizFollowups[k]);
        block.querySelectorAll('.wiz-fopt').forEach(function(el){
          if(set.has((el.textContent||'').trim())){
            el.classList.add('sel');
            el.setAttribute('aria-checked','true');
          }
        });
      });
    }
    /* Round-10: don't restore plan-style — user has to re-pick on Step 2 each
       visit. Persisting it caused "Selected" to appear pre-checked. */
    // Plan B1 — restore Health Status
    if(p.kidney_fn){const el=document.getElementById('kidney-fn');if(el)el.value=p.kidney_fn;}
    if(p.liver_fn){const el=document.getElementById('liver-fn');if(el)el.value=p.liver_fn;}
    if(p.smoking){const el=document.getElementById('smoking-status');if(el)el.value=p.smoking;}
    if(Array.isArray(p.allergies)){
      const validKeys=new Set(ALLERGY_OPTIONS.map(a=>a.key));
      selectedAllergies=new Set(p.allergies.filter(k=>validKeys.has(k)));
      renderAllergyChips();
    }
    if(Array.isArray(p.diets)){
      const validDiets=new Set(DIET_OPTIONS.map(d=>d.key));
      selectedDiets=new Set(p.diets.filter(k=>validDiets.has(k)));
      renderDietChips();
    }
    if(p.heightFt){const el=document.getElementById('prof-height-ft');if(el)el.value=p.heightFt;}
    if(p.heightIn){const el=document.getElementById('prof-height-in');if(el)el.value=p.heightIn;}
    if(p.weight){const el=document.getElementById('prof-weight');if(el)el.value=p.weight;}
    if(p.heightCm){const el=document.getElementById('prof-height-cm');if(el)el.value=p.heightCm;}
    if(p.weightKg){const el=document.getElementById('prof-weight-kg');if(el)el.value=p.weightKg;}
    if(typeof setBodyUnit==='function') setBodyUnit(p.bodyUnit==='metric'?'metric':'imperial');
    if(p.bloodWork&&typeof p.bloodWork==='object'){
      bloodWork={};
      for(const[key,val]of Object.entries(p.bloodWork)){
        // Only restore numeric values for known biomarkers; discard anything unexpected
        if(BIOMARKERS[key]){
          const num=parseFloat(val);
          if(!isNaN(num)){
            bloodWork[key]=num;
            const input=document.getElementById('bw-'+key);
            if(input){input.value=num;updateBwRow(key,String(num));}
          }
        }
      }
    }
    calcBMI();
    updatePfCounts();
    return true;
  }catch(e){console.warn('loadProfile: failed to restore saved profile',e);return false;}
}
function clearProfile(){
  lsRemove('ss-profile');
  const asl=document.getElementById('asl');if(asl){asl.value=35;updAge(35);}
  sex=null;
  pregnantOrBf=null;
  _paintSex();
  selectedMeds=new Set();renderMedChips();
  selectedConds=new Set();renderCondChips();
  selectedGoals=new Set();renderGoalChips();
  // Reset typeahead drugs
  if(typeof selectedDrugs!=='undefined')selectedDrugs=new Set();
  if(typeof renderDrugChips==='function')renderDrugChips();
  const dti=document.getElementById('drug-typeahead-input');if(dti)dti.value='';
  // Reset health-status chips
  if(typeof selectedAllergies!=='undefined')selectedAllergies=new Set();
  if(typeof renderAllergyChips==='function')renderAllergyChips();
  if(typeof selectedDiets!=='undefined')selectedDiets=new Set();
  if(typeof renderDietChips==='function')renderDietChips();
  // Reset health status selects
  ['kidney-fn','liver-fn','smoking-status'].forEach(id=>{const el=document.getElementById(id);if(el)el.selectedIndex=0;});
  // Reset wizard state fully
  if(typeof wizSelectedGoals!=='undefined')wizSelectedGoals=new Set();
  if(typeof wizFollowups!=='undefined')wizFollowups=Object.create(null);
  document.querySelectorAll('.wiz-fopt.sel').forEach(function(el){el.classList.remove('sel');});
  if(typeof _wizRenderGoalCards==='function')_wizRenderGoalCards();
  /* Round-9: clear plan-style selection too. */
  wizPlanStyle=null;
  document.querySelectorAll('.wiz-plan-card.wiz-plan-sel').forEach(function(el){el.classList.remove('wiz-plan-sel');});
  wizStep=1;
  if(typeof _wizShowStep==='function')_wizShowStep(1);
  // Reset shortcut cards visual state
  document.querySelectorAll('.wiz-sc-card.wiz-sc-sel').forEach(c=>c.classList.remove('wiz-sc-sel'));
  ['prof-height-ft','prof-height-in','prof-weight'].forEach(id=>{const el=document.getElementById(id);if(el)el.value='';});
  bloodWork={};renderBwGrid();clearBwUpload();
  const bmi=document.getElementById('bmi-display');if(bmi)bmi.textContent='';
  const wb=document.getElementById('welcome-back');if(wb)wb.style.display='none';
  const vres=document.getElementById('v-res');if(vres)vres.style.display='none';
  const vin=document.getElementById('v-input');if(vin)vin.style.display='block';
}
function getShareUrl(){
  const ageEl=document.getElementById('asl');
  const age=ageEl?ageEl.value:'';
  const params=new URLSearchParams();
  params.set('age',age);
  if(sex)params.set('sex',sex);
  if(pregnantOrBf===true)params.set('preg','1');
  else if(pregnantOrBf===false)params.set('preg','0');
  if(selectedMeds.size)params.set('meds',[...selectedMeds].join(','));
  if(selectedConds.size)params.set('conds',[...selectedConds].join(','));
  if(selectedGoals.size)params.set('goals',[...selectedGoals].join(','));
  if(Object.keys(bloodWork).length>0)params.set('bw',Object.entries(bloodWork).filter(([,v])=>Number.isFinite(v)).map(([k,v])=>k+':'+v).join(','));
  return window.location.origin+window.location.pathname+'?'+params.toString();
}
function loadFromUrl(){
  const params=new URLSearchParams(window.location.search);
  if(!params.has('age')&&!params.has('sex'))return false;
  const age=params.get('age')||'35';
  const asl=document.getElementById('asl');if(asl){asl.value=age;updAge(age);}
  // Validate sex against the allowed set so a tampered URL like ?sex=foo can't
  // leave the app in an inconsistent state where downstream code assumes 'm'|'f'|'fp'.
  const s=params.get('sex');
  if(s==='fp'){pickSex('f');setPregnantOrBf(true);}
  else if(s==='m'||s==='f')pickSex(s);
  if(params.get('preg')==='1')setPregnantOrBf(true);
  if(params.get('preg')==='0')setPregnantOrBf(false);
  // Filter URL-supplied Set keys against the live tables. A bookmarked URL or shared
  // link may reference a med/condition/goal that has since been renamed or removed;
  // without filtering, downstream MEDS[k].avoid.forEach(...) calls would throw.
  const meds=params.get('meds');if(meds){selectedMeds=new Set(meds.split(',').filter(k=>MEDS&&MEDS[k]));renderMedChips();}
  const conds=params.get('conds');if(conds){selectedConds=new Set(conds.split(',').filter(k=>CONDITIONS&&CONDITIONS[k]));renderCondChips();}
  const goals=params.get('goals');if(goals){selectedGoals=new Set(goals.split(',').filter(k=>GOALS&&GOALS[k]));renderGoalChips();}
  const bw=params.get('bw');if(bw){const _allowedBwKeys=(typeof BIOMARKERS==='object'&&BIOMARKERS)?Object.keys(BIOMARKERS):[];bw.split(',').forEach(pair=>{const[k,v]=pair.split(':');if(k&&v&&_allowedBwKeys.indexOf(k)!==-1){const parsed=parseFloat(v);if(isFinite(parsed)){bloodWork[k]=parsed;const input=document.getElementById('bw-'+k);if(input){input.value=v;updateBwRow(k,v);}}}});}
  updatePfCounts();
  return true;
}
function shareProfile(){
  const url=getShareUrl();
  const btn=document.getElementById('share-btn');
  const fallback=()=>{try{prompt('Copy this link:',url);}catch(_){}};
  if(!navigator.clipboard||typeof navigator.clipboard.writeText!=='function'){fallback();return;}
  navigator.clipboard.writeText(url).then(()=>{
    if(!btn)return;
    const orig=btn.textContent;btn.textContent='Copied!';
    setTimeout(()=>{btn.textContent=orig;},2000);
  }).catch(fallback);
}
function showEmailReport(){
  const box=document.getElementById('email-report-box');
  if(!box)return;
  // Initial display may come from CSS rather than inline; fall back to computed.
  const computed=box.style.display||getComputedStyle(box).display;
  box.style.display=computed==='none'?'flex':'none';
}
function sendEmailReport(){
  const inp=document.getElementById('report-email');
  if(!inp)return;
  const email=inp.value.trim();
  if(!email||!email.includes('@'))return;
  const btn=document.getElementById('send-report-btn');
  if(!btn)return;
  btn.textContent='Sending...';btn.disabled=true;
  // Safety net: re-enable the button if the network call never settles.
  const hangGuard=setTimeout(()=>{if(btn.disabled){btn.textContent='Try again';btn.disabled=false;}},15000);
  const ageEl=document.getElementById('asl');
  const age=ageEl?ageEl.value:'';
  const sexLabel=profileSexLabel('adj');
  let summary='SupplementScore Recommendations\n';
  summary+='Profile: '+age+' year old '+sexLabel+'\n';
  if(selectedMeds.size)summary+='Medications: '+[...selectedMeds].map(k=>MEDS[k]?.label||k).join(', ')+'\n';
  if(selectedConds.size)summary+='Conditions: '+[...selectedConds].map(k=>CONDITIONS[k]?.label||k).join(', ')+'\n';
  const recs=_allRecs();
  const selRecs=recs.filter(r=>selectedSupps.has(r.n));
  const addedSel=selRecs.filter(r=>r.p==='added');
  if(addedSel.length){summary+='\n--- Added by you ---\n';addedSel.forEach(r=>{summary+=r.n+' — '+r.dose.split(';')[0]+'\n';});}
  summary+='\n--- Essential ---\n';
  selRecs.filter(r=>r.p==='essential').forEach(r=>{summary+=r.n+' — '+r.dose.split(';')[0]+'\n';});
  summary+='\n--- Recommended ---\n';
  selRecs.filter(r=>r.p==='recommended').forEach(r=>{summary+=r.n+' — '+r.dose.split(';')[0]+'\n';});
  summary+='\n--- Worth Considering ---\n';
  selRecs.filter(r=>r.p==='consider').forEach(r=>{summary+=r.n+' — '+r.dose.split(';')[0]+'\n';});
  summary+='\nView full details: '+getShareUrl()+'\n';
  summary+='\nGenerated by SupplementScore.org';
  fetch('https://formspree.io/f/mnjoylkz',{method:'POST',headers:{'Content-Type':'application/json','Accept':'application/json'},body:JSON.stringify({email:email,subject:'Your SupplementScore Recommendations',message:summary,source:'email-report',date:new Date().toISOString()})}).then(r=>{
    clearTimeout(hangGuard);
    if(r.ok){btn.textContent='Sent!';setTimeout(()=>{const box=document.getElementById('email-report-box');if(box)box.style.display='none';btn.textContent='Send';btn.disabled=false;},2000);}
    else{btn.textContent='Try again';btn.disabled=false;}
  }).catch(()=>{clearTimeout(hangGuard);btn.textContent='Try again';btn.disabled=false;});
}

/* ── Profile accordion toggle ── */
function pfToggle(btn){if(!btn)return;const sec=btn.closest('.pf-section');if(sec)sec.classList.toggle('pf-open');}
function updatePfCounts(){
  const gc=document.getElementById('pf-count-goals'),cc=document.getElementById('pf-count-conds'),mc=document.getElementById('pf-count-meds'),bc=document.getElementById('pf-count-bw');
  if(gc){const n=selectedGoals.size;gc.textContent=n?n+' selected':'';gc.classList.toggle('has-count',n>0);}
  if(cc){const n=selectedConds.size;cc.textContent=n?n+' selected':'';cc.classList.toggle('has-count',n>0);}
  if(mc){const n=selectedMeds.size;mc.textContent=n?n+' selected':'';mc.classList.toggle('has-count',n>0);}
  if(bc){const n=Object.keys(bloodWork).length;bc.textContent=n?n+' entered':'optional';bc.style.color='';bc.style.background='';bc.classList.toggle('has-count',n>0);}
}

/* ── Init: load profile from URL or localStorage ── */
renderMedChips();
renderCondChips();
renderGoalChips();
renderAllergyChips();   // Plan B1
renderDietChips();      // Plan B1 round 2
renderBwGrid();
updatePfCounts();
wizInit();              // 7-step wizard
['prof-height-ft','prof-height-in','prof-weight'].forEach(id=>{const el=document.getElementById(id);if(el)el.addEventListener('input',calcBMI);});
initAllTab();

(function(){
  // Reader mode: ?article=N opens a clean article-only view in a separate window
  const artMatch = window.location.search.match(/[?&]article=(\d+)/);
  if(artMatch){
    const artId = parseInt(artMatch[1], 10);
    document.body.classList.add('reader-mode');
    document.title = 'Article · SupplementScore';
    // Show research view container (articles live inside it)
    const rv = document.getElementById('research-view');
    if(rv) rv.style.display = '';
    const sv = document.getElementById('supplements-view');
    if(sv) sv.style.display = 'none';
    // Inject floating close button (no sticky nav = no content clip)
    const readerFab = document.createElement('button');
    readerFab.className = 'reader-close-fab';
    readerFab.setAttribute('onclick', 'readerClose()');
    readerFab.setAttribute('aria-label', 'Close article');
    readerFab.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
    document.body.appendChild(readerFab);
    // Render the article
    if(typeof _renderArticleInline === 'function'){
      _renderArticleInline(artId);
    }
    return; // skip normal init
  }
  if(loadFromUrl()){
    // URL params present — switch to profile tab and auto-generate
    sw(1);genRecs();
    window.history.replaceState({},'',window.location.pathname);
  }else if(loadProfile()){
    // Restored from localStorage — stay on profile tab, profile fields pre-filled
    const wb=document.getElementById('welcome-back');if(wb)wb.style.display='flex';
  }else{
    // First visit — start fresh
    selectedGoals=new Set();renderGoalChips();
    selectedConds=new Set();renderCondChips();
    selectedMeds=new Set();renderMedChips();
    bloodWork={};
    updatePfCounts();
  }
})();

/* Ensure SVG title attributes show as native tooltips */
document.querySelectorAll('svg.logo-icon[title]').forEach(function(svg){
  const wrapper=document.createElement('span');
  wrapper.title=svg.getAttribute('title');
  wrapper.style.display='inline-block';
  svg.parentNode.insertBefore(wrapper,svg);
  wrapper.appendChild(svg);
});

/* Tab switching: Supplements / Profile / Articles / About */
function switchTab(tab){
  const views={supplements:document.getElementById('supplements-view'),research:document.getElementById('research-view'),about:document.getElementById('about-view')};
  const tabs={supplements:document.getElementById('tab-supplements'),profile:document.getElementById('tab-profile'),research:document.getElementById('tab-research'),about:document.getElementById('tab-about')};
  // Show/hide main views
  Object.keys(views).forEach(k=>{if(views[k])views[k].style.display=k===tab?'':'none';});
  // Reset articles to list view when switching to articles tab
  if(tab==='research'&&typeof showArticleList==='function')showArticleList();
  // Profile is inside supplements-view as p1, so handle specially
  const setDisp=(id,v)=>{const el=document.getElementById(id);if(el)el.style.display=v;};
  const ixHero=document.querySelector('.ix-hero');
  if(tab==='profile'){
    if(views.supplements)views.supplements.style.display='';
    setDisp('p2','none');
    setDisp('main-sticky','none');
    if(ixHero)ixHero.style.display='none';
    // Hide header and stats on profile page
    const hdr=document.querySelector('.page-header');if(hdr)hdr.style.display='none';
    const evCard=document.querySelector('.ev-card');if(evCard)evCard.style.display='none';
    // Show gate or real profile
    if(profileUnlocked){
      setDisp('profile-gate','none');
      setDisp('p1','block');
    }else{
      setDisp('p1','none');
      setDisp('profile-gate','block');
    }
    /* Round-8: hide the recently-viewed strip on the profile flow. */
    document.body.classList.add('on-profile');
  }else if(tab==='supplements'){
    setDisp('profile-gate','none');
    setDisp('p1','none');
    setDisp('p2','block');
    if(ixHero)ixHero.style.display='';
    // Show header and stats on supplements page
    const hdr=document.querySelector('.page-header');if(hdr)hdr.style.display='';
    const evCard=document.querySelector('.ev-card');if(evCard)evCard.style.display='';
    setDisp('main-sticky','');
    /* Round-8: re-enable the strip when leaving the profile. */
    document.body.classList.remove('on-profile');
  }else{
    document.body.classList.remove('on-profile');
  }
  // Update active tab
  Object.keys(tabs).forEach(k=>{if(tabs[k])tabs[k].classList.toggle('active',k===tab);});
  /* Reflect the active tab as a body class so mobile CSS can scope
     things like the sticky-search/filter chrome (which only exists
     on the supplements tab) and the body padding-top that reserves
     space for them. Without this, body:has(#ix-sticky-bar) matches
     on every tab even when the bars are hidden, leaving 92px of
     empty space at the top. */
  try {
    document.body.className = document.body.className
      .replace(/\btab-(supplements|research|profile|about)\b/g, '').trim();
    document.body.classList.add('tab-' + tab);
    document.documentElement.classList.remove('tab-supplements', 'tab-research', 'tab-profile', 'tab-about');
    document.documentElement.classList.add('tab-' + tab);
  } catch(_){}
  if(tab==='about'){
    const src=document.getElementById('about-content-inline');
    const tgt=document.getElementById('about-content-target');
    if(src&&tgt&&!tgt.children.length){tgt.appendChild(src);src.style.display='';}
  }
  /* Only scroll to top on USER-initiated tab switches.
     On initial page load (and on history.back()/forward navigation), respect
     the browser's restored scroll position so the user lands where they were.
     Callers pass `true` from click handlers; the page-init applyHash() call
     omits the arg and we keep the existing scroll. */
  if (window._tabSwitchByUser === true) {
    window.scrollTo({top:0,behavior:'smooth'});
  }
}

/* Profile gate: beta — clicking the CTA unlocks the wizard directly.
   Previously this was an email-waitlist gate (collected addresses to a
   Formspree endpoint). The product is now in beta with no waitlist, so
   we just unlock and reveal #p1 immediately. */
function handleGateSubmit(e){
  if(e&&e.preventDefault)e.preventDefault();
  profileUnlocked=true;
  const gate=document.getElementById('profile-gate');if(gate)gate.style.display='none';
  const p1=document.getElementById('p1');if(p1)p1.style.display='block';
  return false;
}

/* Keyboard handling for supplement cards is merged into the consolidated handler below. */

/* Logo strip: show only what fits in a single row based on viewport */
function fitLogoStrip(){
  var strips=document.querySelectorAll('.logo-strip');
  strips.forEach(function(strip){
    var icons=strip.querySelectorAll('.logo-icon');
    if(!icons.length)return;
    // Reset: reveal all first so we can measure widths
    icons.forEach(function(i){i.classList.remove('logo-hidden');});
    // Measure available width and cumulative widths
    var available=strip.clientWidth;
    if(!available)return;
    var gapPx=parseFloat(getComputedStyle(strip).gap)||6;
    var used=0,kept=0;
    icons.forEach(function(ic,idx){
      var w=ic.getBoundingClientRect().width;
      var next=used+w+(idx>0?gapPx:0);
      if(next<=available){used=next;kept++;}
      else{ic.classList.add('logo-hidden');}
    });
  });
}
window.addEventListener('resize',function(){clearTimeout(window.__fitLST);window.__fitLST=setTimeout(fitLogoStrip,80);});
if(document.readyState==='complete')fitLogoStrip();
else{window.addEventListener('load',fitLogoStrip);document.addEventListener('DOMContentLoaded',fitLogoStrip);}

/* A11y: make hero slides (clickable divs) keyboard-navigable via a single delegated handler.
   Adds role="link" + tabindex=0 once on load, and routes Enter/Space to their native click. */
function _heroSlideA11y(){
  document.querySelectorAll('.hero-slide').forEach(function(el){
    if(!el.hasAttribute('role'))el.setAttribute('role','link');
    if(!el.hasAttribute('tabindex'))el.setAttribute('tabindex','0');
    if(!el.hasAttribute('aria-label')){
      var t=el.querySelector('.hero-slide-title,.hero-title,h2,h3');
      if(t)el.setAttribute('aria-label',t.textContent.trim());
    }
  });
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',_heroSlideA11y);else _heroSlideA11y();
/* Consolidated global keydown handler — merges prior plan-modal, article-modal,
   supplement-card, and hero-slide listeners. */
document.addEventListener('keydown',function(e){
  var target=e.target;
  var isFormElement=target&&target.matches&&target.matches('input,textarea,select');

  if(e.key==='Escape'){
    // Close modals in priority order, bailing after the first match.
    // (Round-6's #plan-overlay was removed; its dead Esc branch deleted 2026-05-29.)
    var suppModal=document.getElementById('supp-modal');
    if(suppModal&&suppModal.classList.contains('open')){closeSuppModal();return;}
    var artModal=document.getElementById('art-modal');
    if(artModal&&artModal.classList.contains('open')){closeArtModal();return;}
    var srcModal=document.getElementById('sources-modal');
    if(srcModal&&srcModal.classList.contains('open')){srcModal.classList.remove('open');return;}
    var fbModal=document.getElementById('fb-modal');
    if(fbModal&&fbModal.classList.contains('open')){closeFeedback();return;}
  }

  // Article modal: left/right arrow navigation (ignored while typing).
  var artModal2=document.getElementById('art-modal');
  if(artModal2&&artModal2.classList.contains('open')&&!isFormElement){
    if(e.key==='ArrowLeft'){e.preventDefault();artNavPrev();return;}
    if(e.key==='ArrowRight'){e.preventDefault();artNavNext();return;}
  }

  // Enter/Space activation for keyboard-accessible click surfaces.
  if(e.key==='Enter'||e.key===' '){
    if(target&&target.classList){
      if(target.classList.contains('sc')){
        e.preventDefault();
        var btn=target.querySelector('.sc-toggle');
        if(btn)toggleCard(btn);
        return;
      }
      if(target.classList.contains('hero-slide')){
        e.preventDefault();
        target.click();
        return;
      }
    }
  }
});
