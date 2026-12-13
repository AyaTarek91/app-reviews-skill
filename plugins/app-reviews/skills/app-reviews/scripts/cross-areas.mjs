// Cross-tabulate two area files against the same reviews.
//
//   node cross-areas.mjs                                    # problem type x product area
//   node cross-areas.mjs areas.json areas-product-areas.json
//
// Why this exists. probe-reviews.mjs answers "how big is X?" for one list of
// areas. That is one axis. But "800 reliability complaints" and "600 login
// complaints" are answers to different questions, and the useful question sits
// where they cross: *which part of the app* is generating *which kind of
// trouble*. A crash in login is a different repair from a crash in payment.
//
// Both axes are searched, never clustered, so a review can sit in two rows or
// none. That is correct and it is why the margins do not add to the total —
// printed on every output so the table is never mistaken for a partition.
//
// The normalisation and matcher below are copied verbatim from
// probe-reviews.mjs, the same way probe-reviews.mjs copies them from
// cluster-reviews.mjs. If they ever drift, a review could match an area here
// and not there, and the two outputs would quietly contradict each other.
// Change one, change all three.

import fs from 'node:fs/promises';
import path from 'node:path';
import { OUT, WORK, widestCombinedFile } from './workdir.mjs';

const args = process.argv.slice(2);
const MIN_BODY_CHARS = 30;
const ROOT = WORK;

// --- Copied verbatim from probe-reviews.mjs --------------------------------
const DIACRITICS = /[ً-ْٰٟـ]/g;

function normalize(text) {
  return String(text ?? '')
    .replace(DIACRITICS, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

const AFFIX_PREFIX = '(?:وال|فال|بال|كال|لل|ال|و|ف|ب|ك|ل)?';
const AFFIX_SUFFIX = '(?:كم|هم|ها|نا|ين|ون|ات|ان|يه|ه|ي|ك)?';
const ESCAPE = /[.*+?^${}()|[\]\\]/g;

function buildMatcher(rawTerm) {
  const term = String(rawTerm).trim();
  if (term.startsWith('re:')) return { source: term, re: new RegExp(term.slice(3), 'iu') };
  let body = normalize(term);
  const wildcard = body.endsWith('*');
  if (wildcard) body = body.slice(0, -1).trim();
  if (/^ال./u.test(body) && body.length > 4) body = body.slice(2);
  const escaped = body.replace(ESCAPE, '\\$&');
  const tail = wildcard ? '[\\p{L}]*' : '';
  const re = /[؀-ۿ]/u.test(body)
    ? new RegExp(`(?<![\\p{L}\\p{N}])${AFFIX_PREFIX}${escaped}${tail}${AFFIX_SUFFIX}(?![\\p{L}\\p{N}])`, 'iu')
    : new RegExp(`(?<![\\p{L}\\p{N}])${escaped}${tail}(?![\\p{L}\\p{N}])`, 'iu');
  return { source: term, re };
}
// --- end copied block ------------------------------------------------------

function compile(config) {
  return config.areas.map((a) => ({
    name: a.name,
    kind: a.kind ?? 'area',
    matchers: a.terms.map(buildMatcher),
    excludes: (a.exclude ?? []).map(buildMatcher),
  }));
}

const hits = (area, norm) =>
  !area.excludes.some((e) => e.re.test(norm)) && area.matchers.some((m) => m.re.test(norm));

// --- Load ------------------------------------------------------------------
const [rowFile = 'areas.json', colFile = 'areas-product-areas.json'] = args.filter((a) => a.endsWith('.json'));
const rowCfg = JSON.parse(await fs.readFile(path.join(ROOT, rowFile), 'utf8'));
const colCfg = JSON.parse(await fs.readFile(path.join(ROOT, colFile), 'utf8'));

const source = await widestCombinedFile();

const docs = JSON.parse(await fs.readFile(path.join(OUT, source), 'utf8'))
  .map((r) => ({ ...r, text: `${r.title ?? ''} ${r.body ?? ''}`.trim() }))
  .filter((r) => r.text.length > MIN_BODY_CHARS)
  .map((r) => ({ rating: r.rating, norm: normalize(r.text) }));

// Only real areas cross-tab. A "cross" or "small" area is by definition not a
// place in the app, so putting it on the product axis would invent a column.
const rows = compile(rowCfg).filter((a) => a.kind === 'area');
const cols = compile(colCfg).filter((a) => a.kind === 'area');

// --- Tabulate ---------------------------------------------------------------
const cell = new Map();
const key = (r, c) => `${r}\u0000${c}`;
const rowTotal = new Map();
const colTotal = new Map();
let neither = 0;

for (const d of docs) {
  const r = rows.filter((a) => hits(a, d.norm));
  const c = cols.filter((a) => hits(a, d.norm));
  if (!r.length && !c.length) neither++;
  for (const a of r) rowTotal.set(a.name, (rowTotal.get(a.name) ?? 0) + 1);
  for (const b of c) colTotal.set(b.name, (colTotal.get(b.name) ?? 0) + 1);
  for (const a of r)
    for (const b of c) {
      const k = key(a.name, b.name);
      const v = cell.get(k) ?? { n: 0, sum: 0, one: 0 };
      v.n++;
      v.sum += d.rating;
      if (d.rating === 1) v.one++;
      cell.set(k, v);
    }
}

const table = {
  generated: new Date().toISOString(),
  source,
  rowAxis: { file: rowFile, areas: rows.map((r) => r.name) },
  colAxis: { file: colFile, areas: cols.map((c) => c.name) },
  substantive: docs.length,
  matchedNeitherAxis: neither,
  caveat:
    'Both axes are searches, so a review can appear in several cells or in none. Row and column totals do not sum to the corpus and cells must never be added together.',
  cells: [...cell.entries()].map(([k, v]) => {
    const [row, col] = k.split('\u0000');
    return { row, col, reviews: v.n, avgRating: +(v.sum / v.n).toFixed(2), oneStarPct: +((100 * v.one) / v.n).toFixed(1) };
  }),
};

await fs.writeFile(path.join(OUT, 'cross-areas.json'), JSON.stringify(table, null, 2));

// --- Report -----------------------------------------------------------------
const W = 30;
const pad = (s, n) => String(s).slice(0, n - 1).padEnd(n);
console.log(`Source: ${source}`);
console.log(`Rows: ${rowFile}   Columns: ${colFile}`);
console.log(`${docs.length} substantive reviews; ${neither} matched neither axis\n`);

const short = (s) => s.replace(/ *[&(].*$/, '').trim().slice(0, 9);
console.log(pad('problem type \\ product area', W) + cols.map((c) => short(c.name).padStart(10)).join('') + '     TOTAL');
console.log('-'.repeat(W + 10 * cols.length + 10));
for (const r of rows) {
  const line = cols
    .map((c) => {
      const v = cell.get(key(r.name, c.name));
      return (v ? String(v.n) : '·').padStart(10);
    })
    .join('');
  console.log(pad(r.name, W) + line + String(rowTotal.get(r.name) ?? 0).padStart(10));
}
console.log('-'.repeat(W + 10 * cols.length + 10));
console.log(pad('TOTAL', W) + cols.map((c) => String(colTotal.get(c.name) ?? 0).padStart(10)).join(''));

console.log(`\n${table.caveat}`);
console.log('Wrote out/cross-areas.json');
