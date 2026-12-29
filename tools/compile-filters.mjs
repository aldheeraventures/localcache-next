import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseFilterList } from '../src/adblocker/engine/parser.js';
import { compileFilterListToDnr } from '../src/adblocker/engine/dnr-compiler.js';
import { buildCosmeticCatalog } from '../src/adblocker/engine/cosmetic-compiler.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const UPSTREAM_COMMIT = 'f284933807ba8e9891ad4f7fe83f92f85b92aba3';
const LISTS = {
  easylist: [
    'third_party/easylist/easylist/easylist_general_block.txt',
    'third_party/easylist/easylist/easylist_specific_block.txt',
    'third_party/easylist/easylist/easylist_general_block_popup.txt',
    'third_party/easylist/easylist/easylist_specific_block_popup.txt'
  ],
  easyprivacy: [
    'third_party/easylist/easyprivacy/easyprivacy_general.txt',
    'third_party/easylist/easyprivacy/easyprivacy_specific.txt'
  ],
  cosmetic: [
    'third_party/easylist/easylist/easylist_general_hide.txt',
    'third_party/easylist/easylist/easylist_specific_hide.txt',
    'third_party/easylist/easylist/easylist_allowlist_general_hide.txt'
  ]
};

async function readSources(paths) {
  const sources = [];
  for (const path of paths) {
    const text = await readFile(resolve(ROOT, path), 'utf8');
    sources.push({ path, text, parsed: parseFilterList(text, { sourceId: path }) });
  }
  return sources;
}

async function writeJson(path, value) {
  const target = resolve(ROOT, path);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

async function compileNetwork(name, paths) {
  const sources = await readSources(paths);
  const joined = sources.map((source) => source.text).join('\n');
  const parsed = parseFilterList(joined, { sourceId: 'LocalCache bundled ' + name });
  const result = compileFilterListToDnr(parsed, {
    firstId: 1,
    maxRules: 25_000,
    normalPriority: 100,
    exceptionPriority: 200,
    importantPriority: 300
  });
  return {
    rules: result.rules,
    report: {
      sourceFiles: paths,
      parsedEntries: result.summary.parsedEntries,
      compiledRules: result.summary.compiledRules,
      skippedEntries: result.summary.skippedEntries,
      counts: result.counts,
      parser: parsed.stats,
      compatibility: parsed.compatibility
    }
  };
}

async function main() {
  const [easylist, easyprivacy, cosmeticSources] = await Promise.all([
    compileNetwork('EasyList', LISTS.easylist),
    compileNetwork('EasyPrivacy', LISTS.easyprivacy),
    readSources(LISTS.cosmetic)
  ]);
  const totalNetworkRules = easylist.rules.length + easyprivacy.rules.length;
  if (totalNetworkRules > 30_000) {
    throw new Error('Bundled static network rules exceed Chrome MV3 guaranteed minimum quota (30,000).');
  }

  const cosmetic = buildCosmeticCatalog(cosmeticSources.map((source) => source.parsed));
  const metadata = {
    schemaVersion: 1,
    upstream: {
      project: 'EasyList / EasyPrivacy',
      repository: 'https://github.com/easylist/easylist',
      homepage: 'https://easylist.to/',
      attribution: 'The EasyList authors (https://easylist.to/)',
      maintainers: ['Fanboy (Ryan Brown)', 'MonztA', 'Khrin', 'Yuki2718', 'the wider contributor community'],
      license: 'Dual-licensed under GPL-3.0-or-later or CC BY-SA 3.0-or-later; redistributed under the GPL-3.0-or-later option.',
      commit: UPSTREAM_COMMIT
    },
    network: {
      easylist: easylist.report,
      easyprivacy: easyprivacy.report,
      totalCompiledRules: totalNetworkRules
    },
    cosmetics: {
      ...cosmetic.stats,
      genericSelectors: cosmetic.generic.length,
      siteSpecificDomains: Object.keys(cosmetic.domainSelectors).length,
      enforcedRules: cosmetic.stats.enforced
    },
    limitations: [
      'The included browser engine enforces supported network filters through Chrome declarativeNetRequest.',
      'Standard CSS element-hiding selectors are packaged as an isolated-world content script and applied locally.',
      'Procedural cosmetic filters, scriptlets, HTML filtering, regex filters, redirects, header modification and unsupported modifiers are reported but not claimed as enforced.',
      'The EasyList ad-server domain file and external subscriptions are intentionally not bundled in this store-focused build.',
      'This build contains a selected EasyList/EasyPrivacy source subset, not full upstream filter compatibility.'
    ]
  };

  const catalogScript = 'globalThis.__LOCALCACHE_COSMETIC_FILTERS__ = ' + JSON.stringify(cosmetic) + ';\n';
  const catalogPath = resolve(ROOT, 'filters/cosmetic-filters.js');
  await mkdir(dirname(catalogPath), { recursive: true });
  await writeFile(catalogPath, catalogScript, 'utf8');

  await Promise.all([
    writeJson('rules/easylist-network.json', easylist.rules),
    writeJson('rules/easyprivacy-network.json', easyprivacy.rules),
    writeJson('filters/metadata.json', metadata)
  ]);

  console.log(JSON.stringify({
    easylistRules: easylist.rules.length,
    easyprivacyRules: easyprivacy.rules.length,
    totalNetworkRules,
    cosmeticRules: cosmetic.stats.enforced,
    genericSelectors: cosmetic.generic.length,
    siteSpecificDomains: Object.keys(cosmetic.domainSelectors).length,
    skippedNetworkEntries: easylist.report.skippedEntries + easyprivacy.report.skippedEntries
  }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
