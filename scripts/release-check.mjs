import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {execFileSync} from 'node:child_process';

const pkg=JSON.parse(fs.readFileSync('package.json','utf8'));
const host=fs.readFileSync('src/host.js','utf8');
if(!host.includes(`export const version = '${pkg.version}'`))throw Error('Host/package versions differ');
const client=fs.readFileSync('lib/client.js','utf8');
const patch=fs.readFileSync('cordis.patch.yml','utf8');
if(pkg.name!=='dsh-jev-thinkout'||!host.includes(`export const name = '${pkg.name}'`)
    ||!patch.split(/\r?\n/).some(line=>line.trim()===`name: ${pkg.name}`)
    ||!client.includes(`load({id:"${pkg.name}"`)||!client.includes(`pkg?.name==='${pkg.name}'`)){
  throw Error('Expected the same package name in npm, host, client and Cordis');
}
new vm.Script(client,{filename:'lib/client.js'});
if(Buffer.byteLength(client)>262144)throw Error('Client bundle exceeds 256 KiB');
const files=execFileSync('git',['ls-files','-z'],{encoding:'utf8'}).split('\0').filter(Boolean);
if(!files.length)throw Error('Stage the public source before checking the release');
const allowedDocs=new Set(['docs/user-guide.md','docs/architecture.md','docs/development.md']);
const allowedImages=new Set(['docs/images/jev-thinkout-progress.png','docs/images/dsh-native-response.png',
  'docs/images/jev-welcome.png','docs/images/jev-gateways.png',
  'docs/images/thinkout-plain.png','docs/images/thinkout-tagged.png',
  'docs/images/thinkout-open.png','docs/images/thinkout-end.png']);
const pngSignature=Buffer.from([137,80,78,71,13,10,26,10]);
const allowedScripts=new Set(['scripts/build-client.mjs','scripts/release-check.mjs','scripts/compare-decisions.mjs']);
const problems=[];
const posterPath='docs/images/thinkout-replay.webp';
if(!files.includes(posterPath))problems.push(posterPath+': missing README poster');
for(const file of files){
  if(/(?:^|\/)(?:\.local|node_modules|pelican-[^/]+)(?:\/|$)|(?:^|\/)\.env(?:\.|$)|\.(?:xml|pem|key|pfx|p12|tgz)$/i.test(file))problems.push(file+': private/generated path');
  if(file===posterPath){
    // Keep the README poster still. The click-through replay lives at the v0.7.4 tag.
    const poster=fs.readFileSync(file);
    if(poster.length<30||poster.toString('latin1',0,4)!=='RIFF'||poster.readUInt32LE(4)!==poster.length-8
        ||!['WEBPVP8 ','WEBPVP8L'].includes(poster.toString('latin1',8,16)))
      problems.push(file+': expected a single-frame VP8 or VP8L WebP poster');
    continue;
  }
  if(file.startsWith('docs/')&&!allowedDocs.has(file)&&!allowedImages.has(file))problems.push(file+': development material');
  if(file.startsWith('scripts/')&&!allowedScripts.has(file))problems.push(file+': local helper');
  if(allowedImages.has(file)){
    const image=fs.readFileSync(file);
    if(image.length<24||!image.subarray(0,8).equals(pngSignature)||image.toString('ascii',12,16)!=='IHDR'||!image.readUInt32BE(16)||!image.readUInt32BE(20))problems.push(file+': invalid PNG image');
    continue;
  }
  const content=fs.readFileSync(file,'utf8');
  if(/sk-vsr-[A-Za-z0-9]{43}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}/.test(content))problems.push(file+': credential-shaped value');
  if(/C:[\\/]+Users[\\/]+57752/i.test(content))problems.push(file+': personal machine path');
  if(file.endsWith('.md')){
    for(const match of content.matchAll(/\]\(([^)]+)\)/g)){
      const link=match[1].split('#')[0];if(!link||/^(?:https?:|mailto:)/.test(link))continue;
      if(!fs.existsSync(path.resolve(path.dirname(file),decodeURIComponent(link))))problems.push(file+': broken local link '+link);
    }
  }
}
if(problems.length)throw Error(problems.join('\n'));
console.log(`Release source checked: ${files.length} files; version ${pkg.version}; client ${Buffer.byteLength(client)} bytes`);
