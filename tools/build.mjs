import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = resolve(ROOT, 'dist');
const PACKAGE = join(DIST, 'LocalCache-AdBlocker-Chrome');
const REQUIRED = [
  'manifest.json','LICENSE','THIRD-PARTY-NOTICES.md','README.md',
  'src/adblocker/background.js','src/adblocker/content/cosmetic.js',
  'src/adblocker/ui/popup.html','src/adblocker/ui/popup.js',
  'src/adblocker/ui/dashboard.html','src/adblocker/ui/dashboard.js',
  'src/adblocker/ui/ui.css','rules/easylist-network.json',
  'rules/easyprivacy-network.json','filters/cosmetic-filters.js',
  'filters/metadata.json','docs/PRIVACY.md',
  'third_party/easylist/easylist/easylist_general_block.txt',
  'third_party/easylist/easyprivacy/easyprivacy_general.txt'
];

function run(command, args, options = {}) {
  execFileSync(command, args, { stdio: 'inherit', ...options });
}
function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}
function assertUniqueRuleIds(name, rules) {
  if (!Array.isArray(rules)) throw new Error(name + ' ruleset must be a JSON array.');
  const ids = new Set();
  for (const rule of rules) {
    if (!Number.isInteger(rule?.id) || rule.id < 1 || ids.has(rule.id)) throw new Error(name + ' contains invalid or duplicate rule IDs.');
    ids.add(rule.id);
    if (!Number.isInteger(rule.priority) || rule.priority < 1) throw new Error(name + ' contains an invalid priority.');
    if (!['block','allow'].includes(rule.action?.type)) throw new Error(name + ' contains an unsupported action.');
    const condition = rule.condition;
    if (!condition || typeof condition.urlFilter !== 'string' || !condition.urlFilter
      || condition.urlFilter.length > 2_000 || condition.regexFilter !== undefined) {
      throw new Error(name + ' contains an invalid URL condition.');
    }
  }
}

async function assertPackage(directory) {
  const manifest = JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8'));
  if (manifest.manifest_version !== 3 || manifest.name !== 'LocalCache Ad Blocker' || manifest.version !== '2.0.0') {
    throw new Error('Unexpected product identity or manifest version.');
  }
  if (manifest.minimum_chrome_version !== '121') throw new Error('Unexpected Chrome minimum version.');
  const permissions = [...(manifest.permissions || [])].sort();
  if (JSON.stringify(permissions) !== JSON.stringify(['declarativeNetRequest','storage'].sort())) {
    throw new Error('Unexpected permissions: ' + permissions.join(', '));
  }
  if (manifest.optional_permissions || manifest.optional_host_permissions) throw new Error('Optional permission prompts are not part of this product.');
  const hosts = [...(manifest.host_permissions || [])].sort();
  if (JSON.stringify(hosts) !== JSON.stringify(['http://*/*','https://*/*'].sort())) throw new Error('Unexpected host permission scope.');
  if (manifest.background?.service_worker !== 'src/adblocker/background.js' || manifest.background?.scripts) {
    throw new Error('Chrome MV3 service worker declaration is invalid.');
  }
  if (manifest.action?.default_popup !== 'src/adblocker/ui/popup.html' || manifest.options_ui?.page !== 'src/adblocker/ui/dashboard.html') {
    throw new Error('Popup or dashboard path is incorrect.');
  }
  if (manifest.content_scripts?.length !== 1
    || JSON.stringify(manifest.content_scripts[0].js) !== JSON.stringify(['filters/cosmetic-filters.js','src/adblocker/content/cosmetic.js'])
    || manifest.content_scripts[0].run_at !== 'document_start') throw new Error('Cosmetic content-script order or timing is invalid.');
  if (manifest.web_accessible_resources?.length) throw new Error('The cosmetic catalogue must not be web-accessible.');

  const resources = manifest.declarative_net_request?.rule_resources || [];
  if (JSON.stringify(resources.map((entry) => entry.id).sort()) !== JSON.stringify(['easylist_network','easyprivacy_network'].sort())) {
    throw new Error('The package must contain only EasyList and EasyPrivacy static rulesets.');
  }
  for (const resource of resources) if (resource.enabled !== true) throw new Error('Both selected filter lists must be enabled by default.');

  const easylist = JSON.parse(await readFile(join(directory, 'rules/easylist-network.json'), 'utf8'));
  const easyprivacy = JSON.parse(await readFile(join(directory, 'rules/easyprivacy-network.json'), 'utf8'));
  assertUniqueRuleIds('EasyList', easylist);
  assertUniqueRuleIds('EasyPrivacy', easyprivacy);
  if (easylist.length + easyprivacy.length > 30_000) throw new Error('Static network rules exceed Chrome guaranteed minimum quota.');

  const script = await readFile(join(directory, 'filters/cosmetic-filters.js'), 'utf8');
  const prefix = 'globalThis.__LOCALCACHE_COSMETIC_FILTERS__ = ';
  if (!script.startsWith(prefix)) throw new Error('Cosmetic catalogue script has an unexpected wrapper.');
  const catalog = JSON.parse(script.slice(prefix.length).trim().replace(/;\s*$/, ''));
  if (!Array.isArray(catalog.generic) || !catalog.domainSelectors || !catalog.domainExclusions) {
    throw new Error('Cosmetic filter catalogue is invalid.');
  }

  const metadata = JSON.parse(await readFile(join(directory, 'filters/metadata.json'), 'utf8'));
  if (metadata.upstream?.commit !== 'f284933807ba8e9891ad4f7fe83f92f85b92aba3') throw new Error('Unexpected upstream filter-list revision.');
  if (metadata.network?.easylist?.compiledRules !== easylist.length || metadata.network?.easyprivacy?.compiledRules !== easyprivacy.length) {
    throw new Error('Filter metadata does not match the compiled rule files.');
  }
  if (!metadata.limitations?.some((item) => item.includes('Procedural cosmetic filters'))) {
    throw new Error('Unsupported filter syntax must be disclosed in generated metadata.');
  }

  for (const path of REQUIRED) await readFile(join(directory, path));
  for (const icon of ['icons/icon16.png','icons/icon48.png','icons/icon128.png']) await readFile(join(directory, icon));
  return {
    version:manifest.version,minimumChromeVersion:manifest.minimum_chrome_version,
    permissions,hostPermissions:hosts,easylistRules:easylist.length,easyprivacyRules:easyprivacy.length,
    totalNetworkRules:easylist.length+easyprivacy.length,
    cosmeticRules:catalog.stats?.enforced??0,genericSelectors:catalog.generic.length,
    cosmeticSiteDomains:Object.keys(catalog.domainSelectors).length,
    upstreamCommit:metadata.upstream.commit,upstreamSourceFiles:metadata.upstream.sourceFiles?.length??0
  };
}

async function main() {
  run(process.execPath,[join(ROOT,'tools/compile-filters.mjs')],{cwd:ROOT});
  await rm(DIST,{recursive:true,force:true});
  await mkdir(PACKAGE,{recursive:true});
  for (const relative of [
    'manifest.json','LICENSE','README.md','THIRD-PARTY-NOTICES.md',
    'src/adblocker','rules','filters','icons','third_party/easylist'
  ]) {
    await cp(join(ROOT,relative),join(PACKAGE,relative),{recursive:true});
  }
  await mkdir(join(PACKAGE,'docs'),{recursive:true});
  await cp(join(ROOT,'docs/PRIVACY.md'),join(PACKAGE,'docs/PRIVACY.md'));
  const summary=await assertPackage(PACKAGE);
  const archive=join(DIST,'LocalCache-AdBlocker-Chrome.zip');
  if (process.platform==='win32') {
    const p=PACKAGE.replace(/'/g,"''"),a=archive.replace(/'/g,"''");
    run('powershell.exe',['-NoProfile','-NonInteractive','-Command',"Compress-Archive -Path '"+p+"\\*' -DestinationPath '"+a+"' -Force"]);
    run('powershell.exe',['-NoProfile','-NonInteractive','-Command',"Add-Type -AssemblyName System.IO.Compression.FileSystem; $z=[IO.Compression.ZipFile]::OpenRead('"+a+"'); if($z.Entries.Count -lt 20){throw 'Archive is incomplete'}; $z.Dispose()"]);
  } else {
    run('zip',['-qr',archive,'.'],{cwd:PACKAGE});
    run('unzip',['-tq',archive]);
  }
  const bytes=await readFile(archive),hash=sha256(bytes);
  const report={
    createdAt:new Date().toISOString(),package:'LocalCache Ad Blocker — Chrome MV3',
    summary,archive:'LocalCache-AdBlocker-Chrome.zip',sha256:hash,
    validation:['Chrome MV3 manifest and service-worker declaration','exact permission and host-permission allowlist',
      'packaged static DNR rule JSON and unique IDs','cosmetic catalogue syntax and source revision',
      'source and licence files included in package','archive integrity'],
    runtimeBrowserTesting:'Not performed by this build script; manual Chrome acceptance is still required.'
  };
  await writeFile(join(DIST,'BUILD-REPORT.json'),JSON.stringify(report,null,2)+'\n');
  await writeFile(join(DIST,'SHA256SUMS.txt'),hash+'  LocalCache-AdBlocker-Chrome.zip\n');
  console.log('Chrome package created: '+archive);
  console.log('SHA-256: '+hash);
}
main().catch((error)=>{console.error(error);process.exitCode=1;});
