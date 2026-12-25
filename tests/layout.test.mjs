import assert from 'node:assert/strict';
import {test} from 'node:test';
import MarkdownIt from 'markdown-it';
import plugin, {prerender, initVerovio} from '@k-l-lambda/lilylet-markdown';

// viewBox units are pageWidth × 10; the default pageWidth is 2000.
const FULL_PAGE_UNITS = 2000 * 10;

const renderSvg = async (toolkit, src, pluginOptions = {}) => {
  const md = new MarkdownIt().use(plugin, {verovioToolkit: toolkit, ...pluginOptions});
  const block = '```lilylet\n' + src + '\n```';
  await prerender(md, block);
  const html = md.render(block);
  return html.slice(html.indexOf('<svg'), html.indexOf('</div>'));
};

const outerTag = (svg) => svg.match(/<svg\b[^>]*>/)[0];
const viewBox = (svg) => svg.match(/class="definition-scale"[^>]*viewBox="(-?[\d.]+) (-?[\d.]+) ([\d.]+) ([\d.]+)"/)
  .slice(1).map(Number); // [x, y, w, h]
const systemCount = (svg) => (svg.match(/class="system"/g) || []).length;
// Verovio emits one horizontal staff-line path per measure segment, so the
// system's right edge is the furthest right endpoint across all segments.
const contentRight = (svg) => Math.max(...[...svg.matchAll(/<path d="M-?[\d.]+ (-?[\d.]+) L([\d.]+) (-?[\d.]+)"[^>]*?\bstroke-width="13"/g)]
  .filter((m) => m[1] === m[3]).map((m) => Number(m[2])));

test('a short single-system score is trimmed and centered', {timeout: 30000}, async () => {
  const toolkit = await initVerovio();
  try {
    const svg = await renderSvg(toolkit, '\\time 4/4 c4 d e f |');
    assert.equal(systemCount(svg), 1, 'lays out as one system');

    const outer = outerTag(svg);
    assert.match(outer, /style="display:block;margin-left:auto;margin-right:auto"/, 'centers the SVG');

    const [, , vbW, vbH] = viewBox(svg);
    assert.ok(vbW < FULL_PAGE_UNITS, `viewBox width ${vbW} is trimmed below the full page (${FULL_PAGE_UNITS})`);

    // No distortion: the outer pixel box tracks the viewBox on both axes.
    const wPx = Number(outer.match(/width="([\d.]+)px"/)[1]);
    const hPx = Number(outer.match(/height="([\d.]+)px"/)[1]);
    assert.ok(Math.abs(wPx / vbW - hPx / vbH) < 1e-6, 'width/height scale uniformly (no squish)');

    // Symmetric horizontal margin: left pad (page-margin x) equals the right pad
    // (viewBox width − content right edge).
    const leftPad = Number(svg.match(/class="page-margin" transform="translate\((-?[\d.]+),/)[1]);
    const rightPad = vbW - (leftPad + contentRight(svg));
    assert.ok(Math.abs(leftPad - rightPad) < 1, `left pad ${leftPad} ≈ right pad ${rightPad}`);
  } finally {toolkit.destroy();}
});

test('a multi-measure single system is not cropped to its first measure', {timeout: 30000}, async () => {
  const toolkit = await initVerovio();
  try {
    // Staff lines are emitted as one path segment per measure; cropping to the
    // first segment used to hide measures 2–5 of a single-system score.
    const svg = await renderSvg(toolkit, '\\time 4/4 c4 d e f | g4 a b c | c4 d e f | g4 a b c | c4 d e f |');
    assert.equal(systemCount(svg), 1, 'lays out as one system');

    const [, , vbW] = viewBox(svg);
    const leftPad = Number(svg.match(/class="page-margin" transform="translate\((-?[\d.]+),/)[1]);
    const right = contentRight(svg);
    assert.ok(right > 4000, `detects the full multi-measure system width (${right})`);
    assert.ok(vbW >= leftPad + right, `viewBox width ${vbW} includes content right edge ${right}`);
    if (vbW < FULL_PAGE_UNITS) {
      assert.ok(Math.abs(vbW - (leftPad + right) - leftPad) < 1, 'keeps symmetric margins when trimmed');
    }
  } finally {toolkit.destroy();}
});

test('a wide, multi-system score keeps the full page width and is not force-centered', {timeout: 30000}, async () => {
  const toolkit = await initVerovio();
  try {
    const src = '\\time 4/4 ' + Array.from({length: 8}, () => 'c4 d e f |').join(' ');
    const svg = await renderSvg(toolkit, src);
    assert.ok(systemCount(svg) >= 2, 'wraps onto multiple systems');

    const [, , vbW] = viewBox(svg);
    assert.equal(vbW, FULL_PAGE_UNITS, 'keeps the full page width');
    assert.doesNotMatch(outerTag(svg), /margin-left:auto/, 'is left as-is, not centered');
  } finally {toolkit.destroy();}
});

test('the horizontal page margin is applied and configurable', {timeout: 30000}, async () => {
  const toolkit = await initVerovio();
  try {
    // Default margin: 100 units → 1000 viewBox units of left offset.
    const def = await renderSvg(toolkit, '\\time 4/4 c4 d e f |');
    assert.match(def, /class="page-margin" transform="translate\(1000,/, 'default 100-unit margin');

    // Override through verovioOptions.
    const wide = await renderSvg(toolkit, '\\time 4/4 c4 d e f |', {verovioOptions: {pageMarginLeft: 250, pageMarginRight: 250}});
    assert.match(wide, /class="page-margin" transform="translate\(2500,/, 'overridden 250-unit margin');
  } finally {toolkit.destroy();}
});
