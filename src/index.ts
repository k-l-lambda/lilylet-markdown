/**
 * Lilylet Markdown-it Plugin
 *
 * Renders Lilylet music notation in fenced code blocks.
 *
 * Usage:
 * ```lilylet
 * c'4 d' e' f' | g'1
 * ```
 *
 * Or with alias:
 * ```lyl
 * c'4 d' e' f' | g'1
 * ```
 */

import type MarkdownIt from 'markdown-it';
import type { RenderRule } from 'markdown-it/lib/renderer.mjs';
import { parseCode, meiEncoder } from '@k-l-lambda/lilylet';

/**
 * Verovio toolkit interface
 */
export interface VerovioToolkit {
  loadData(data: string): boolean;
  renderToSVG(page?: number, options?: object): string;
  getLog(): string;
  setOptions?(options: object): void;
}

/**
 * Plugin options
 */
export interface LilyletPluginOptions {
  /**
   * Initialized Verovio toolkit instance.
   * If not provided, MEI output will be wrapped in a data attribute for client-side rendering.
   */
  verovioToolkit?: VerovioToolkit;

  /**
   * Verovio rendering options
   */
  verovioOptions?: {
    scale?: number;
    pageWidth?: number;
    pageHeight?: number;
    adjustPageHeight?: boolean;
    /** Horizontal page margins, in the same units as pageWidth. */
    pageMarginLeft?: number;
    pageMarginRight?: number;
    border?: number;
    [key: string]: unknown;
  };

  /**
   * Language aliases that trigger lilylet rendering.
   * Default: ['lilylet', 'lyl']
   */
  langAliases?: string[];

  /**
   * CSS class for the container div.
   * Default: 'lilylet-container'
   */
  containerClass?: string;

  /**
   * CSS class for error display.
   * Default: 'lilylet-error'
   */
  errorClass?: string;

  /**
   * Whether to include the source code as a data attribute.
   * Default: true
   */
  includeSource?: boolean;
}

const DEFAULT_OPTIONS: Required<LilyletPluginOptions> = {
  verovioToolkit: undefined as unknown as VerovioToolkit,
  verovioOptions: {
    scale: 40,
    adjustPageHeight: true,
    pageWidth: 2000,
    // A reasonable horizontal page margin so the music keeps breathing room from
    // the container edges (5% of pageWidth on each side).
    pageMarginLeft: 100,
    pageMarginRight: 100,
  },
  langAliases: ['lilylet', 'lyl'],
  containerClass: 'lilylet-container',
  errorClass: 'lilylet-error',
  includeSource: true,
};

/**
 * Check if language tag indicates playable mode
 * e.g., "lyl.play", "lilylet.play"
 */
function parseLanguageTag(info: string, aliases: string[]): { isLilylet: boolean; isPlayable: boolean } {
  const lower = info.toLowerCase();

  // Check for .play suffix
  if (lower.endsWith('.play')) {
    const base = lower.slice(0, -5); // Remove ".play"
    return { isLilylet: aliases.includes(base), isPlayable: true };
  }

  return { isLilylet: aliases.includes(lower), isPlayable: false };
}

/**
 * Escape HTML special characters
 */
function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

/**
 * Trim and center a score that Verovio laid out as a single system narrower than
 * the page ("less than one line").
 *
 * Verovio left-aligns such a system and pads the right with empty space, so in a
 * block container the music clings to the left edge. When the whole score is one
 * system that does not fill the page, trim the right-hand whitespace down to match
 * the left page margin and center the (now narrow) SVG, so a short snippet sits in
 * the middle at its natural size. Multi-system scores — which already fill the
 * width — are returned unchanged.
 *
 * Operates on the SVG string (no DOM): a single system renders as one outer
 * `<svg width="Wpx">` wrapping one `<svg class="definition-scale" viewBox="x y w h">`,
 * whose `<g class="page-margin" transform="translate(mLeft, mTop)">` offsets the
 * content; staff lines run from local x=0 to the system's right edge.
 */
function centerShortSystem(svg: string): string {
  // Only a single-system layout can be "less than one line".
  if ((svg.match(/class="system"/g) || []).length !== 1) return svg;

  // Engraving viewBox width of the inner definition-scale <svg>.
  const vb = svg.match(/<svg\b[^>]*class="definition-scale"[^>]*\bviewBox="-?[\d.]+ -?[\d.]+ ([\d.]+) [\d.]+"/);
  if (!vb) return svg;
  const vbW = parseFloat(vb[1]);

  // Left page margin (engraving units) = the page-margin group's x translation.
  const pm = svg.match(/<g class="page-margin" transform="translate\((-?[\d.]+),\s*-?[\d.]+\)"/);
  if (!pm) return svg;
  const leftMargin = parseFloat(pm[1]);

  // System width = rightmost staff-line endpoint. Verovio draws staff lines per
  // measure segment (M0→L{w1}, M{w1}→L{w2}, …), so the system ends at the furthest
  // right end, not the end of the segment starting at x=0 (that is only the first
  // measure). Staff lines are horizontal paths with stroke-width 13; match any
  // horizontal segment and keep its right endpoint.
  const staffRights = [...svg.matchAll(/<path d="M-?[\d.]+ (-?[\d.]+) L([\d.]+) (-?[\d.]+)"[^>]*?\bstroke-width="13"/g)]
    .filter(m => m[1] === m[3])
    .map(m => parseFloat(m[2]));
  if (!staffRights.length) return svg;
  const systemWidth = Math.max(...staffRights);

  // A full line fills (viewBox − both margins, assumed symmetric); leave it alone.
  if (systemWidth >= vbW - leftMargin * 2 - 1) return svg;

  // The content starts leftMargin in from x=0, so a crop width of
  // systemWidth + 2·leftMargin keeps the right pad equal to the left. The viewBox
  // origin and height stay put, so nothing needs re-positioning.
  const cropW = systemWidth + leftMargin * 2;

  // Scale the outer pixel width by the same factor (units-per-pixel unchanged → no
  // distortion) and center the now-narrow SVG regardless of the container's CSS.
  let out = svg.replace(
    /<svg\b[^>]*?\bwidth="([\d.]+)px"/,
    (m, w) => {
      const scaled = +(parseFloat(w) * cropW / vbW).toFixed(2);
      return m.replace(`width="${w}px"`, `width="${scaled}px" style="display:block;margin-left:auto;margin-right:auto"`);
    }
  );
  // Shrink the engraving viewBox width (x, y and height unchanged).
  out = out.replace(
    /(<svg\b[^>]*class="definition-scale"[^>]*\bviewBox="-?[\d.]+ -?[\d.]+ )[\d.]+( [\d.]+")/,
    `$1${cropW}$2`,
  );
  return out;
}

/**
 * Render lilylet code to HTML
 */
async function renderLilylet(
  code: string,
  options: Required<LilyletPluginOptions>,
  playable = false
): Promise<string> {
  const { verovioToolkit, verovioOptions, containerClass, errorClass, includeSource } = options;

  try {
    // Parse lilylet code
    const doc = await parseCode(code);

    // Encode to MEI
    const mei = meiEncoder.encode(doc);

    // Build data attributes
    const sourceAttr = includeSource ? ` data-source="${escapeHtml(code)}"` : '';
    const playableAttr = playable ? ' data-playable' : '';
    const meiAttr = ` data-mei="${escapeHtml(mei)}"`;

    // If no Verovio toolkit, return MEI for client-side rendering
    if (!verovioToolkit) {
      return `<div class="${containerClass}" data-lilylet${playableAttr}${sourceAttr}${meiAttr}></div>`;
    }

    // Calculate pageHeight based on measure count and staff count
    const measureCount = doc.measures?.length || 1;
    // Calculate total staff count
    let staffCount = 1;
    if (doc.measures && doc.measures.length > 0) {
      const firstMeasure = doc.measures[0];
      staffCount = firstMeasure.parts.reduce((total: number, part: any) => {
        const maxStaff = part.voices.reduce((max: number, voice: any) => Math.max(max, voice.staff || 1), 1);
        return total + maxStaff;
      }, 0) || 1;
    }
    const basePageHeight = 2000;
    const measuresPerPage = 20;
    const pageHeight = Math.max(basePageHeight, Math.ceil(measureCount / measuresPerPage) * basePageHeight) * 2 * staffCount;

    // Set Verovio options with dynamic pageHeight
    if (verovioToolkit.setOptions) {
      verovioToolkit.setOptions({
        ...verovioOptions,
        pageHeight,
      });
    }

    // Load MEI data
    const loaded = verovioToolkit.loadData(mei);
    if (!loaded) {
      const log = verovioToolkit.getLog();
      throw new Error(`Verovio failed to load MEI: ${log}`);
    }

    // Render to SVG
    const svg = centerShortSystem(verovioToolkit.renderToSVG(1));

    return `<div class="${containerClass}" data-lilylet${playableAttr}${sourceAttr}${meiAttr}>${svg}</div>`;

  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    return `<div class="${errorClass}" data-lilylet-error><pre>${escapeHtml(errorMessage)}</pre><pre>${escapeHtml(code)}</pre></div>`;
  }
}

/**
 * Synchronous render (for immediate use, returns placeholder if no toolkit)
 */
function renderLilyletSync(
  code: string,
  options: Required<LilyletPluginOptions>,
  cache: Map<string, string>,
  playable: boolean = false
): string {
  // Check cache first (include playable flag in cache key)
  const cacheKey = playable ? `play:${code}` : code;
  const cached = cache.get(cacheKey);
  if (cached !== undefined) {
    return cached;
  }

  const { containerClass, includeSource } = options;
  const sourceAttr = includeSource ? ` data-source="${escapeHtml(code)}"` : '';
  const playableAttr = playable ? ' data-playable' : '';

  // Return placeholder for async rendering
  return `<div class="${containerClass}" data-lilylet-pending${playableAttr}${sourceAttr}><code>${escapeHtml(code)}</code></div>`;
}

/**
 * Create the markdown-it plugin
 */
export function lilyletPlugin(md: MarkdownIt, options: LilyletPluginOptions = {}): void {
  const opts: Required<LilyletPluginOptions> = {
    ...DEFAULT_OPTIONS,
    ...options,
    verovioOptions: { ...DEFAULT_OPTIONS.verovioOptions, ...options.verovioOptions },
  };

  // Cache for pre-rendered content
  const renderCache = new Map<string, string>();

  // Store original fence renderer
  const originalFence: RenderRule = md.renderer.rules.fence || function(tokens, idx, options, env, self) {
    return self.renderToken(tokens, idx, options);
  };

  // Override fence renderer
  md.renderer.rules.fence = function(tokens, idx, mdOptions, env, self) {
    const token = tokens[idx];
    const info = token.info.trim();
    const code = token.content.trim();

    // Check if this is a lilylet block (with optional .play suffix)
    const { isLilylet, isPlayable } = parseLanguageTag(info, opts.langAliases);
    if (isLilylet) {
      return renderLilyletSync(code, opts, renderCache, isPlayable);
    }

    // Fall back to original renderer
    return originalFence(tokens, idx, mdOptions, env, self);
  };

  // Expose async render method for pre-rendering
  (md as MarkdownIt & { lilylet: { prerenderCode: (code: string, playable?: boolean) => Promise<string> } }).lilylet = {
    prerenderCode: async function(code: string, playable = false): Promise<string> {
      const result = await renderLilylet(code, opts, playable);
      renderCache.set(playable ? `play:${code}` : code, result);
      return result;
    }
  };
}

/**
 * Pre-render all lilylet blocks in markdown content.
 * Call this before md.render() for async rendering.
 */
export async function prerender(
  md: MarkdownIt,
  content: string,
  options: LilyletPluginOptions = {}
): Promise<void> {
  const opts: Required<LilyletPluginOptions> = {
    ...DEFAULT_OPTIONS,
    ...options,
    verovioOptions: { ...DEFAULT_OPTIONS.verovioOptions, ...options.verovioOptions },
  };

  // Parse to find all lilylet blocks
  const tokens = md.parse(content, {});

  for (const token of tokens) {
    if (token.type === 'fence') {
      const { isLilylet, isPlayable } = parseLanguageTag(token.info.trim(), opts.langAliases);
      if (isLilylet) {
        const code = token.content.trim();
        const lilyletExt = (md as MarkdownIt & { lilylet?: { prerenderCode: (code: string, playable?: boolean) => Promise<string> } }).lilylet;
        if (lilyletExt) {
          await lilyletExt.prerenderCode(code, isPlayable);
        }
      }
    }
  }
}

/**
 * Initialize Verovio toolkit (helper function)
 */
export async function initVerovio(): Promise<VerovioToolkit> {
  // The factory resolves after WASM initialization, including repeated calls.
  // Avoid the legacy singleton's onRuntimeInitialized callback race.
  const [{ default: createModule }, { VerovioToolkit: Toolkit }] = await Promise.all([
    import('verovio/wasm'),
    import('verovio/esm'),
  ]);
  return new Toolkit(await createModule()) as unknown as VerovioToolkit;
}

// Default export
export default lilyletPlugin;
