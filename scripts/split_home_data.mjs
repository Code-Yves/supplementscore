/* Split the article maps out of data.js for the homepage boot path.
   Other pages keep loading the full data.js. The homepage loads data-home.js
   first, then data-articles.js before app.js so search still sees every article.

   node scripts/split_home_data.mjs
*/
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = fs.readFileSync(path.join(REPO, 'data.js'), 'utf8');

const mapStart = src.indexOf('const ARTICLE_MAP=');
const articlesStart = src.indexOf('const ARTICLES_BY_ID=');
const lastReview = src.indexOf('const LAST_REVIEW_DEFAULT=');
if (mapStart < 0 || articlesStart < 0 || lastReview < 0 || !(mapStart < articlesStart && articlesStart < lastReview)) {
  throw new Error('Could not find ARTICLE_MAP / ARTICLES_BY_ID / LAST_REVIEW_DEFAULT in data.js');
}

const articleMaps = src.slice(mapStart, lastReview).trim() + '\n';
const home = src.slice(0, mapStart) + 'const ARTICLE_MAP={};\nconst ARTICLES_BY_ID={};\n' + src.slice(lastReview);

const articlesFile = `/* Article maps for the homepage. Loaded after data-home.js.
   Mutates the empty ARTICLE_MAP / ARTICLES_BY_ID bindings from data-home.js. */
(function () {
  var maps = (function () {
    ${articleMaps.replace(/^const ARTICLE_MAP=/, 'var ARTICLE_MAP=').replace(/^const ARTICLES_BY_ID=/m, 'var ARTICLES_BY_ID=')}
    return { ARTICLE_MAP: ARTICLE_MAP, ARTICLES_BY_ID: ARTICLES_BY_ID };
  })();
  if (typeof ARTICLE_MAP !== 'undefined') {
    Object.keys(ARTICLE_MAP).forEach(function (k) { delete ARTICLE_MAP[k]; });
    Object.keys(maps.ARTICLE_MAP).forEach(function (k) { ARTICLE_MAP[k] = maps.ARTICLE_MAP[k]; });
  }
  if (typeof ARTICLES_BY_ID !== 'undefined') {
    Object.keys(ARTICLES_BY_ID).forEach(function (k) { delete ARTICLES_BY_ID[k]; });
    Object.keys(maps.ARTICLES_BY_ID).forEach(function (k) { ARTICLES_BY_ID[k] = maps.ARTICLES_BY_ID[k]; });
  }
})();
`;

fs.writeFileSync(path.join(REPO, 'data-home.js'), home);
fs.writeFileSync(path.join(REPO, 'data-articles.js'), articlesFile);
console.log('Wrote data-home.js', home.length, 'bytes and data-articles.js', articlesFile.length, 'bytes');
