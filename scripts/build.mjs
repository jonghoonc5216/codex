import { mkdir, copyFile, readFile, readdir, rm } from 'node:fs/promises';
import { resolve, join, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { buildBudgetPages } from '../지자체발주계획/tools/pages.mjs';
import { pumsemFiles } from '../품셈내역/public-files.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
const out = resolve(root, 'dist');
await mkdir(join(out,'assets'), { recursive:true });
const allowed = ['service-config.mjs', 'local-helper.mjs', 'assets/shared-service.json', 'index.html', 'prespec.html', 'bids.html', 'contracts.html', 'plans.html', 'plans.mjs', 'plan-providers.mjs', 'api-keys.mjs', 'preferences.mjs', 'settings.mjs', 'private-inputs.mjs', 'private-inputs.css', 'participation.html', 'participation.mjs', 'participation-core.mjs', 'participation-api.mjs', 'review.html', 'review.mjs', 'review.css', 'review-core.mjs', 'company-core.mjs', 'experience-core.mjs', 'review-reference.mjs', 'review-selections.mjs', 'review-api.mjs', 'document-formats.mjs', 'lofin-core.mjs', 'styles.css', 'workspace.css', 'login.css', 'app.mjs', 'core.mjs', 'xlsx.mjs', 'tools.mjs', 'shell.mjs', 'bids.mjs', 'bid-search.mjs', 'contracts-core.mjs', 'contracts.mjs', 'portal.mjs', 'portal-core.mjs', 'assets/saman-logo-transparent.png', 'assets/saman-logo-white.svg', 'assets/saman-symbol.svg', 'assets/portal-config.json', 'assets/defaults.json', '.nojekyll'];
allowed.push('shared-owner-launch.mjs');
allowed.push(...pumsemFiles);
for (const [source, catalog] of [['standard.pdf', 'landscape-catalog.json'], ['national-standard.pdf', 'national-catalog.json']]) {
  const [pdf, data] = await Promise.all([
    readFile(join(root, '품셈내역', source)),
    readFile(join(root, '품셈내역', catalog), 'utf8'),
  ]);
  if (JSON.parse(data).pdfHash !== createHash('sha256').update(pdf).digest('hex')) {
    throw new Error(`품셈 원본과 목차 데이터를 함께 갱신해 주세요. ${source}, ${catalog}`);
  }
}
const cadastral = '지적검토';
for (const name of ['index.html', 'style.css', 'app.js', 'download/L-Jijeok-PC.zip']) {
  allowed.push(cadastral + '/' + name);
}
const budget = '지자체발주계획';
for (const name of ['static/pages.css', 'static/pages.js', 'catalog/public-state.json',
  'download/municipal-budget-tools-win64.zip']) {
  allowed.push(budget + '/' + name);
}
const platform = '플랫폼';
const platformFiles = JSON.parse(await readFile(join(root, platform, 'publish-files.json'), 'utf8'));
for (const name of platformFiles) {
  if (!/^(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+$/.test(name)) {
    throw new Error('Invalid platform release path: ' + name);
  }
  allowed.push(platform + '/' + name);
}
for (const name of allowed) {
  const destination = join(out, name);
  await mkdir(dirname(destination), { recursive: true });
  await copyFile(join(root, name), destination);
}
await buildBudgetPages(join(root, budget), join(out, budget));
for (const name of ['index.html', 'static/app.js', 'static/style.css']) {
  allowed.push(budget + '/' + name);
}
async function verify(dir,prefix=''){
  for(const item of await readdir(dir,{withFileTypes:true})){
    const name=prefix+item.name;
    if(item.isDirectory())await verify(join(dir,item.name),name+'/');
    else if(!allowed.includes(name))await rm(join(dir,item.name));
  }
}
await verify(out);
console.log(`Static site ready: dist/ (${allowed.length} public files)`);
