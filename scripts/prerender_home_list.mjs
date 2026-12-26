/* Bake the default trending list into the homepage so the directory is
   visible before data-home.js and app.js load.
   node scripts/prerender_home_list.mjs
*/
import fs from 'fs';
import path from 'path';
import vm from 'vm';
import { fileURLToPath } from 'url';
import { slugify } from './slug.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadData() {
  const sandbox = { console };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  const src = fs.readFileSync(path.join(REPO, 'data.js'), 'utf8').replace(/^\s*const\s+/gm, 'var ');
  vm.runInContext(src, sandbox, { filename: 'data.js' });
  return sandbox;
}

function calcScore(s) {
  const rd = s.r || 1, so = s.o || 1, sco = s.c || 1, sd = s.d || 1;
  return Math.round(s.e * 7 + s.s * 4 + rd * 3 + so * 2 + sco * 2 + sd * 2);
}

function eTier(s) {
  const sc = calcScore(s);
  if (sc >= 72) return 't1';
  if (sc >= 60) return 't2';
  if (sc >= 40) return 't3';
  return 't4';
}

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const { S, MEDS } = loadData();
const interact = {};
for (const med of Object.values(MEDS || {})) {
  for (const name of med.avoid || []) {
    if (!interact[name]) interact[name] = [];
    interact[name].push({ med: med.label, type: 'avoid' });
  }
  for (const name of med.caution || []) {
    if (!interact[name]) interact[name] = [];
    interact[name].push({ med: med.label, type: 'caution' });
  }
}

function caution(s, tier, ints) {
  if (tier === 't4') return 'Tier 4 risk profile';
  if (!ints.length) return '';
  if (ints.length === 1) return (ints[0].med && ints[0].med.length <= 50) ? ints[0].med : '1 drug interaction';
  const avoid = ints.filter((i) => i.type === 'avoid').length;
  if (avoid && avoid === ints.length) return ints.length + ' avoid';
  return ints.length + ' drug interactions';
}

function card(s, hidden) {
  const sc = calcScore(s);
  const et = eTier(s);
  const full = slugify(s.n);
  const short = slugify(String(s.n).replace(/\s*\([^)]*\)\s*/g, ' ').trim());
  const slug = fs.existsSync(path.join(REPO, 'supplement', short + '.html')) ? short : full;
  const href = fs.existsSync(path.join(REPO, 'supplement', slug + '.html'))
    ? '/supplement/' + slug + '.html'
    : '/supplement.html?slug=' + encodeURIComponent(full);
  const ints = interact[s.n] || [];
  const cau = caution(s, et, ints);
  const cauText = cau ? (et === 't4' ? cau : ('Interacts: ' + cau)) : '';
  const cauHtml = cauText ? '<span class="lc-cau">' + esc(cauText) + '</span>' : '';
  return '<a class="sc ' + et + (hidden || '') + '" href="' + href + '" data-tier="' + et + '">'
    + '<div class="lc-score"><div class="lc-score-num">' + sc + '</div></div>'
    + '<div class="lc-mid">'
    + '<div class="lc-row1"><span class="lc-name">' + esc(s.n) + '</span><span class="lc-cats">' + esc(s.tag || '') + '</span></div>'
    + '<div class="lc-row2"><span class="lc-desc">' + esc(s.desc || '') + '</span>' + cauHtml + '</div>'
    + '</div>'
    + '<div class="lc-arr">›</div>'
    + '</a>';
}

const items = S.filter((s) => s.tr).sort((a, b) => calcScore(b) - calcScore(a));
const rowLimit = 10;
const shownN = Math.min(rowLimit, items.length);
const banner = `<div class="pop-head head-t3"><div class="pop-head-ic"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 7 13.5 15.5 8.5 10.5 2 17"/><polyline points="16 7 22 7 22 13"/></svg></div><div class="pop-head-mid"><div class="pop-head-lbl">Showing ${shownN} of ${items.length}</div><div class="pop-head-t">Trending supplements</div><div class="pop-head-m">A trending subset, ranked inside this list. It is not the highest scores on the site. Show more reveals the rest, 10 at a time.</div></div></div>`;
const html = items.length
  ? `<div class="tier-sec">${banner}<div class="scards">${items.map((s, i) => card(s, items.length > rowLimit && i >= rowLimit ? ' tier-hidden' : '')).join('')}</div></div>`
  : '<div class="empty">No trending supplements found.</div>';

const file = path.join(REPO, 'index.html');
let page = fs.readFileSync(file, 'utf8');
const open = '<div id="s-content">';
const start = page.indexOf(open);
if (start < 0) throw new Error('homepage list target missing');
const end = page.indexOf('</div>', start);
if (end < 0) throw new Error('homepage list close missing');
// The baked list contains nested divs, so replace from the opening tag through
// the matching close by scanning depth rather than the first </div>.
let depth = 0;
let i = start;
for (; i < page.length; i++) {
  if (page.startsWith('<div', i)) depth++;
  if (page.startsWith('</div>', i)) {
    depth--;
    if (depth === 0) {
      i += 6;
      break;
    }
  }
}
page = page.slice(0, start) + open + html + '</div>' + page.slice(i);
fs.writeFileSync(file, page);
console.log('Prerendered', shownN, 'of', items.length, 'trending supplements');
