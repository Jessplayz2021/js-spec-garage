// Small checks on the page's own files, for layout rules the browser tests can't run here.
import './fixtures/no-real-apps.mjs'; // never a real app or the internet
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const css = await fs.readFile(path.join(ROOT, 'public', 'app.css'), 'utf8');
const js = await fs.readFile(path.join(ROOT, 'public', 'app.js'), 'utf8');

/** The body of the last `@media (max-width: 560px)` block. */
function phoneRules() {
  const at = css.lastIndexOf('@media (max-width: 560px)');
  assert.ok(at >= 0, 'there is a phone breakpoint');
  let depth = 0;
  for (let i = css.indexOf('{', at); i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}' && --depth === 0) return css.slice(at, i);
  }
  throw new Error('unclosed @media block');
}

test('About the model on a phone: the adjustments table stacks with its column names', () => {
  const phone = phoneRules();
  assert.match(js, /class: 'adj-table adj-stack'/);
  assert.match(js, /'data-label': \['What', 'Effect on time', 'Why'\]\[i\]/);
  assert.match(phone, /\.adj-stack, \.adj-stack tbody, \.adj-stack tr, \.adj-stack td \{ display: block;/);
  assert.match(phone, /\.adj-stack td\.mono \{ white-space: normal;/);
  assert.match(phone, /content: attr\(data-label\)/);
});

test('About the model on a phone: chart labels are drawn big enough to read', () => {
  const phone = phoneRules();
  // The chart is 760 units wide and about 330px on a 390px phone, so 24 units is about 10px.
  const size = Number(/\.chart \.axis text \{ font-size: (\d+)px; \}/.exec(phone)?.[1]);
  assert.ok(size * (330 / 760) >= 10, `axis labels render at ${(size * 330 / 760).toFixed(1)}px`);
  assert.match(phone, /\.chart \.axis text\.minor \{ display: none; \}/);
});
