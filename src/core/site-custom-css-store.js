import { isEligibleSiteInsightsHostname } from './site-insights-store.js';

export const SITE_CUSTOM_CSS_STORAGE_KEY = 'localcache.next.siteCustomCss.v1';
export const SITE_CUSTOM_CSS_SCHEMA_VERSION = 1;
export const MAX_SITE_CUSTOM_CSS_SITES = 50;
export const MAX_SITE_CUSTOM_CSS_LENGTH = 12_000;
export const MAX_SITE_CUSTOM_CSS_RULES = 40;

const ALLOWED_PROPERTIES = new Set([
  'color', 'background-color', 'font-family', 'font-size', 'font-weight', 'font-style',
  'line-height', 'letter-spacing', 'word-spacing', 'text-align', 'text-decoration',
  'border', 'border-color', 'border-width', 'border-style', 'border-radius', 'box-shadow',
  'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
  'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'width', 'min-width', 'max-width', 'height', 'min-height', 'max-height',
  'display', 'visibility', 'opacity', 'outline', 'outline-color', 'outline-width', 'outline-style'
]);
const FORBIDDEN_CSS = /@|url\s*\(|expression\s*\(|javascript\s*:|-moz-binding|behavior\s*:|\/\*|\\[\r\n]/i;
const VALUE_FORBIDDEN = /url\s*\(|expression\s*\(|javascript\s*:|-moz-binding|behavior\s*:|[<>]/i;

function normalizeHostname(value) {
  if (typeof value !== 'string' || value.length > 253 || /[\s/:?#@*]/.test(value)) return null;
  try {
    const normalized = new URL(`http://${value}`).hostname.toLowerCase().replace(/\.$/, '');
    return normalized === value.toLowerCase().replace(/\.$/, '') ? normalized : null;
  } catch {
    return null;
  }
}

export function validateSiteCustomCss(hostname, css) {
  const normalizedHostname = normalizeHostname(hostname);
  if (!normalizedHostname || !isEligibleSiteInsightsHostname(normalizedHostname)) {
    return { ok: false, error: 'Custom CSS is available only for eligible public website hostnames.' };
  }
  if (typeof css !== 'string') return { ok: false, error: 'Custom CSS must be plain text.' };
  if (css.length > MAX_SITE_CUSTOM_CSS_LENGTH) return { ok: false, error: `Custom CSS must be ${MAX_SITE_CUSTOM_CSS_LENGTH.toLocaleString()} characters or fewer.` };
  const value = css.trim();
  if (!value) return { ok: true, hostname: normalizedHostname, css: '', ruleCount: 0 };
  if (FORBIDDEN_CSS.test(value)) {
    return { ok: false, error: 'Custom CSS cannot load remote resources, use at-rules, or contain executable CSS features.' };
  }

  const rules = [];
  let remaining = value;
  const rulePattern = /([^{}]+)\{([^{}]*)\}/g;
  let match;
  while ((match = rulePattern.exec(value)) !== null) {
    rules.push({ selector: match[1].trim(), declarations: match[2].trim() });
    remaining = remaining.replace(match[0], ' ');
  }
  if (remaining.trim() || rules.length === 0 || rules.length > MAX_SITE_CUSTOM_CSS_RULES) {
    return { ok: false, error: `Use between 1 and ${MAX_SITE_CUSTOM_CSS_RULES} simple CSS rules. Nested blocks and at-rules are not supported.` };
  }

  const safeRules = [];
  for (const rule of rules) {
    if (!rule.selector || rule.selector.length > 400 || /[<>\u0000-\u001f]/.test(rule.selector)
      || /:has\s*\(/i.test(rule.selector)) {
      return { ok: false, error: 'A selector is empty, too long, or too complex for safe local styling.' };
    }
    const declarations = [];
    for (const declaration of rule.declarations.split(';').map((part) => part.trim()).filter(Boolean)) {
      const separator = declaration.indexOf(':');
      if (separator <= 0) return { ok: false, error: 'Each CSS declaration must use property: value syntax.' };
      const property = declaration.slice(0, separator).trim().toLowerCase();
      const propertyValue = declaration.slice(separator + 1).trim();
      if (!ALLOWED_PROPERTIES.has(property) || !propertyValue || propertyValue.length > 300
        || VALUE_FORBIDDEN.test(propertyValue) || /[{};]/.test(propertyValue)) {
        return { ok: false, error: `The CSS declaration for “${property || 'unknown'}” is not allowed in this safety-limited editor.` };
      }
      declarations.push(`${property}: ${propertyValue}`);
    }
    if (declarations.length === 0) return { ok: false, error: 'Each CSS rule must contain at least one supported declaration.' };
    safeRules.push(`${rule.selector} { ${declarations.join('; ')}; }`);
  }
  return { ok: true, hostname: normalizedHostname, css: safeRules.join('\n'), ruleCount: safeRules.length };
}

function createDefaultState() {
  return { schemaVersion: SITE_CUSTOM_CSS_SCHEMA_VERSION, sites: [], updatedAt: new Date().toISOString() };
}

function sanitizeState(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || input.schemaVersion !== SITE_CUSTOM_CSS_SCHEMA_VERSION
    || !Array.isArray(input.sites)) return createDefaultState();
  const sites = [];
  for (const item of input.sites) {
    const valid = validateSiteCustomCss(item?.hostname, item?.css);
    if (!valid.ok || !valid.css || sites.some((site) => site.hostname === valid.hostname)) continue;
    sites.push({ hostname: valid.hostname, css: valid.css, updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt.slice(0, 40) : new Date().toISOString() });
    if (sites.length >= MAX_SITE_CUSTOM_CSS_SITES) break;
  }
  return { schemaVersion: SITE_CUSTOM_CSS_SCHEMA_VERSION, sites, updatedAt: new Date().toISOString() };
}

export class SiteCustomCssStore {
  constructor(storageArea) {
    if (!storageArea?.get || !storageArea?.set) throw new Error('Site custom CSS storage is unavailable.');
    this.storageArea = storageArea;
    this.queue = Promise.resolve();
  }

  async read() {
    const values = await this.storageArea.get(SITE_CUSTOM_CSS_STORAGE_KEY);
    return sanitizeState(values?.[SITE_CUSTOM_CSS_STORAGE_KEY]);
  }

  async get(hostname) {
    const normalized = normalizeHostname(hostname);
    if (!normalized || !isEligibleSiteInsightsHostname(normalized)) return '';
    const state = await this.read();
    return state.sites.find((site) => site.hostname === normalized)?.css ?? '';
  }

  async set(hostname, css) {
    const valid = validateSiteCustomCss(hostname, css);
    if (!valid.ok) throw new Error(valid.error);
    return this.#update((state) => {
      const sites = state.sites.filter((site) => site.hostname !== valid.hostname);
      if (valid.css) {
        if (sites.length >= MAX_SITE_CUSTOM_CSS_SITES) throw new Error(`Custom CSS is limited to ${MAX_SITE_CUSTOM_CSS_SITES} websites.`);
        sites.push({ hostname: valid.hostname, css: valid.css, updatedAt: new Date().toISOString() });
      }
      return { ...state, sites, updatedAt: new Date().toISOString() };
    });
  }

  async remove(hostname) {
    const normalized = normalizeHostname(hostname);
    if (!normalized || !isEligibleSiteInsightsHostname(normalized)) throw new Error('A valid eligible website is required.');
    return this.#update((state) => ({ ...state, sites: state.sites.filter((site) => site.hostname !== normalized), updatedAt: new Date().toISOString() }));
  }

  #update(mutator) {
    const operation = this.queue.then(async () => {
      const state = await this.read();
      const next = sanitizeState(mutator(state));
      await this.storageArea.set({ [SITE_CUSTOM_CSS_STORAGE_KEY]: next });
      return next;
    });
    this.queue = operation.then(() => undefined, () => undefined);
    return operation;
  }
}
