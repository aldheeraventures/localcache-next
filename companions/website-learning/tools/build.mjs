import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const source=path.join(root,'extension');
const output=path.join(root,'dist','LocalCache-Website-Learning-Chrome');
const manifest=JSON.parse(await fs.readFile(path.join(source,'manifest.json'),'utf8'));
if(manifest.manifest_version!==3)throw new Error('Expected Manifest V3.');
if(JSON.stringify([...manifest.permissions].sort())!==JSON.stringify(['activeTab','storage']))throw new Error('Unexpected permissions; review the privacy boundary before building.');
if(manifest.host_permissions||manifest.content_scripts||manifest.optional_permissions)throw new Error('Unexpected site access declaration.');
for(const file of ['worker.js','manager.js','site-learning-store.js']){const check=spawnSync(process.execPath,['--check',path.join(source,file)],{encoding:'utf8'});if(check.status!==0)throw new Error(`${file} syntax check failed: ${check.stderr}`);}
await fs.rm(output,{recursive:true,force:true});await fs.mkdir(path.dirname(output),{recursive:true});await fs.cp(source,output,{recursive:true});
for(const file of ['manifest.json','worker.js','manager.html','manager.js','manager.css','site-learning-store.js'])await fs.access(path.join(output,file));
console.log(`Built ${output}`);console.log('Manifest V3, permission boundary and packaged file references validated.');
