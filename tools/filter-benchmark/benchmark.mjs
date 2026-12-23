import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { parseFilterList } from '../../src/protection/filter-engine/parser.js';
import { compileFilterListToDnr } from '../../src/protection/filter-engine/dnr-compiler.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const OUTPUT = path.join(HERE, 'results');
const MAX_SOURCE_BYTES = 5 * 1024 * 1024;

// These are public upstream list components, not a claim that each component is
// intended to be enabled simultaneously. Each is measured independently.
export const SOURCES = Object.freeze([
  { id: 'easylist-general-block', title: 'EasyList — general network rules', publisher: 'EasyList', format: 'ABP', url: 'https://raw.githubusercontent.com/easylist/easylist/master/easylist/easylist_general_block.txt' },
  { id: 'easylist-general-hide', title: 'EasyList — general cosmetic rules', publisher: 'EasyList', format: 'ABP cosmetic', url: 'https://raw.githubusercontent.com/easylist/easylist/master/easylist/easylist_general_hide.txt' },
  { id: 'easylist-adservers', title: 'EasyList — ad servers', publisher: 'EasyList', format: 'ABP', url: 'https://raw.githubusercontent.com/easylist/easylist/master/easylist/easylist_adservers.txt' },
  { id: 'easyprivacy-general', title: 'EasyPrivacy — general tracking', publisher: 'EasyList', format: 'ABP', url: 'https://raw.githubusercontent.com/easylist/easylist/master/easyprivacy/easyprivacy_general.txt' },
  { id: 'easyprivacy-trackingservers', title: 'EasyPrivacy — tracking servers', publisher: 'EasyList', format: 'ABP', url: 'https://raw.githubusercontent.com/easylist/easylist/master/easyprivacy/easyprivacy_trackingservers_general.txt' },
  { id: 'fanboy-annoyance-block', title: 'Fanboy — annoyance network rules', publisher: 'EasyList/Fanboy', format: 'ABP', url: 'https://raw.githubusercontent.com/easylist/easylist/master/fanboy-addon/fanboy_annoyance_general_block.txt' },
  { id: 'fanboy-annoyance-hide', title: 'Fanboy — annoyance cosmetic rules', publisher: 'EasyList/Fanboy', format: 'ABP cosmetic', url: 'https://raw.githubusercontent.com/easylist/easylist/master/fanboy-addon/fanboy_annoyance_general_hide.txt' },
  { id: 'ublock-main', title: 'uBlock Origin — filters', publisher: 'uBlock Origin', format: 'uBO', url: 'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/filters.txt' },
  { id: 'ublock-privacy', title: 'uBlock Origin — privacy', publisher: 'uBlock Origin', format: 'uBO', url: 'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/privacy.txt' },
  { id: 'ublock-unbreak', title: 'uBlock Origin — unbreak', publisher: 'uBlock Origin', format: 'uBO', url: 'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/unbreak.txt' },
  { id: 'nocoin', title: 'NoCoin — browser miner protection', publisher: 'NoCoin', format: 'ABP', url: 'https://raw.githubusercontent.com/hoshsadiq/adblock-nocoin-list/master/nocoin.txt' },
  { id: 'stevenblack-hosts', title: 'StevenBlack — hosts', publisher: 'StevenBlack', format: 'hosts', url: 'https://raw.githubusercontent.com/StevenBlack/hosts/master/hosts' }
]);

function sha256(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function countAst(ast) {
  const categories = {};
  const types = {};
  const syntaxes = {};
  for (const node of ast.children ?? []) {
    const category = node.category ?? 'Unclassified';
    categories[category] = (categories[category] ?? 0) + 1;
    types[node.type ?? 'Unknown'] = (types[node.type ?? 'Unknown'] ?? 0) + 1;
    const syntax = node.syntax ?? 'Unknown';
    syntaxes[syntax] = (syntaxes[syntax] ?? 0) + 1;
  }
  const invalid = (types.InvalidRuleError ?? 0) + (types.InvalidRule ?? 0);
  return {
    astNodes: ast.children?.length ?? 0,
    invalidNodes: invalid,
    validNodes: (ast.children?.length ?? 0) - invalid,
    categories,
    types,
    syntaxes
  };
}

async function fetchList(source) {
  const response = await fetch(source.url, {
    headers: { 'User-Agent': 'LocalCache-Filter-Benchmark/0.14.2' },
    signal: AbortSignal.timeout(45_000)
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}`);
  const text = await response.text();
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > MAX_SOURCE_BYTES) throw new Error(`Source exceeds LocalCache parser limit (${bytes} bytes).`);
  return { text, bytes, etag: response.headers.get('etag'), lastModified: response.headers.get('last-modified') };
}

async function runSelfTest() {
  const fixture = [
    '[Adblock Plus 2.0]',
    '! Title: LocalCache benchmark smoke fixture',
    '||ads.example.com^$script,third-party',
    '@@||safe.example.com^$image,domain=publisher.example.com',
    'example.com##.ad-slot',
    'example.com#@#.keep-slot',
    'example.com#?#div:has-text(Sponsored)',
    'example.com#$#.notice{display:none!important}',
    'example.com##+js(abort-on-property-read, adConfig)',
    '!#if env_chromium',
    '||conditional.example.com^',
    '!#endif',
    '0.0.0.0 tracker.example.net'
  ].join('\n');
  const parsed = parseFilterList(fixture, { sourceId: 'self-test' });
  const compiled = compileFilterListToDnr(parsed, { maxRules: 30_000 });
  const expected = {
    network: 1,
    exceptions: 1,
    cosmetic: 1,
    cosmeticExceptions: 1,
    proceduralCosmetic: 1,
    styles: 1,
    scriptlets: 1,
    conditionalContent: 1,
    hosts: 1
  };
  for (const [key, value] of Object.entries(expected)) {
    const statKey = key === 'exceptions' ? 'networkExceptions' : key;
    if (parsed.stats[statKey] !== value) throw new Error(`Self-test failed: ${statKey} expected ${value}, got ${parsed.stats[statKey]}.`);
  }
  if (compiled.rules.length !== 3) throw new Error(`Self-test expected 3 DNR rules, got ${compiled.rules.length}.`);
  console.log(JSON.stringify({ status: 'passed', parserStats: parsed.stats, compatibility: parsed.compatibility, compiledDnrRules: compiled.rules.length }, null, 2));
}

async function runBenchmark() {
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  const nodeParts = process.versions.node.split('.').map(Number);
  const supportedNode = nodeMajor > 26 || (nodeMajor === 26 && nodeParts[1] > 12) || (nodeMajor === 26 && nodeParts[1] === 12 && nodeParts[2] >= 1)
    || (nodeMajor === 24 && (nodeParts[1] > 22 || (nodeParts[1] === 22 && nodeParts[2] >= 1)))
    || (nodeMajor === 22 && (nodeParts[1] > 23 || (nodeParts[1] === 23 && nodeParts[2] >= 5)));
  if (!supportedNode) throw new Error(`AGTree 5.0.1 requires Node 22.23.5+, 24.22.1+ or 26.12.1+. Current: ${process.versions.node}.`);

  let FilterListParser;
  let defaultParserOptions;
  try {
    ({ FilterListParser, defaultParserOptions } = await import('@adguard/agtree/parser'));
  } catch (error) {
    throw new Error(`AGTree is not installed. Run "npm install" in ${HERE}. Original error: ${error.message}`);
  }

  await mkdir(OUTPUT, { recursive: true });
  const report = {
    benchmarkVersion: '0.14.2',
    generatedAt: new Date().toISOString(),
    node: process.versions.node,
    agtree: '5.0.1',
    runtime: 'Node.js offline extension tooling; no browser enforcement is run',
    sourceCount: SOURCES.length,
    results: []
  };

  for (const source of SOURCES) {
    const sourceResult = { id: source.id, title: source.title, publisher: source.publisher, format: source.format, url: source.url };
    try {
      const fetched = await fetchList(source);
      sourceResult.bytes = fetched.bytes;
      sourceResult.lines = fetched.text.split(/\r\n|\r|\n/).length;
      sourceResult.sha256 = sha256(fetched.text);
      sourceResult.etag = fetched.etag;
      sourceResult.lastModified = fetched.lastModified;

      let before = process.memoryUsage().heapUsed;
      let start = performance.now();
      const localParsed = parseFilterList(fetched.text, { sourceId: source.id });
      sourceResult.localCache = {
        elapsedMs: Number((performance.now() - start).toFixed(2)),
        heapDeltaBytes: process.memoryUsage().heapUsed - before,
        stats: localParsed.stats,
        compatibility: localParsed.compatibility
      };
      start = performance.now();
      try {
        const compiled = compileFilterListToDnr(localParsed, { firstId: 1, maxRules: 30_000 });
        sourceResult.localCache.dnr = { status: 'compiled', elapsedMs: Number((performance.now() - start).toFixed(2)), ...compiled.counts, totalRules: compiled.rules.length };
      } catch (error) {
        sourceResult.localCache.dnr = { status: 'limit-or-compile-error', elapsedMs: Number((performance.now() - start).toFixed(2)), error: error.message };
      }

      if (global.gc) global.gc();
      before = process.memoryUsage().heapUsed;
      start = performance.now();
      const ast = FilterListParser.parse(fetched.text, {
        ...defaultParserOptions,
        tolerant: true,
        isLocIncluded: false,
        includeRaws: false,
        parseHostRules: true
      });
      sourceResult.agTree = {
        elapsedMs: Number((performance.now() - start).toFixed(2)),
        heapDeltaBytes: process.memoryUsage().heapUsed - before,
        ...countAst(ast)
      };
      report.results.push(sourceResult);
    } catch (error) {
      sourceResult.error = error.message;
      report.results.push(sourceResult);
    }
  }

  report.completed = report.results.filter((item) => !item.error).length;
  report.failed = report.results.length - report.completed;
  report.jsonPath = path.join(OUTPUT, 'filter-compatibility-benchmark.json');
  await writeFile(report.jsonPath, `${JSON.stringify(report, null, 2)}\n`);
  const table = [
    '| Source | Bytes | Lines | LocalCache network DNR candidates | LocalCache cosmetic/scriptlet entries | AGTree valid AST nodes | AGTree invalid nodes |',
    '|---|---:|---:|---:|---:|---:|---:|'
  ];
  for (const item of report.results) {
    const lc = item.localCache;
    const ag = item.agTree;
    const cosmetic = lc ? lc.stats.cosmetic + lc.stats.cosmeticExceptions + lc.stats.proceduralCosmetic + lc.stats.styles + lc.stats.htmlFiltering + lc.stats.scriptlets : 0;
    table.push(`| ${item.title} | ${item.bytes ?? '—'} | ${item.lines ?? '—'} | ${lc?.compatibility.networkDnrCandidate ?? '—'} | ${cosmetic || 0} | ${ag?.validNodes ?? '—'} | ${ag?.invalidNodes ?? '—'} |`);
  }
  const markdown = [
    '# LocalCache filter compatibility benchmark',
    '',
    `Generated: ${report.generatedAt}`, `Node: ${report.node}`, `AGTree: ${report.agtree}`,
    '',
    `Completed ${report.completed}/${report.sourceCount}; failed ${report.failed}.`,
    '',
    ...table,
    '',
    'The LocalCache parsed/compiled counts and AGTree AST counts are separate measurements. A valid AST node is not automatically a Chrome-enforceable rule. The DNR candidate count is an estimate from LocalCache parser classification; actual compiler outcomes and quota errors are recorded separately.',
    '',
    'No filter-list JavaScript or scriptlet code is executed. The benchmark only downloads source text, parses it in memory, compiles candidate DNR JSON and writes aggregate reports.'
  ].join('\n');
  report.markdownPath = path.join(OUTPUT, 'filter-compatibility-benchmark.md');
  await writeFile(report.markdownPath, `${markdown}\n`);
  console.log(markdown);
  console.log(`\nJSON report: ${report.jsonPath}`);
}

if (process.argv.includes('--self-test')) await runSelfTest();
else await runBenchmark();
