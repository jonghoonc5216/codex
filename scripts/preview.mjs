import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pumsemFiles } from '../품셈내역/public-files.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
const allowed=new Set(['local-helper.mjs', 'assets/shared-service.json', 'index.html', 'prespec.html', 'bids.html', 'contracts.html', 'plans.html', 'plans.mjs', 'plan-providers.mjs', 'api-keys.mjs', 'preferences.mjs', 'settings.mjs', 'private-inputs.mjs', 'private-inputs.css', 'participation.html', 'participation.mjs', 'participation-core.mjs', 'participation-api.mjs', 'review.html', 'review.mjs', 'review.css', 'review-core.mjs', 'company-core.mjs', 'experience-core.mjs', 'review-reference.mjs', 'review-selections.mjs', 'review-api.mjs', 'document-formats.mjs', 'lofin-core.mjs', 'styles.css', 'workspace.css', 'login.css', 'app.mjs', 'core.mjs', 'xlsx.mjs', 'tools.mjs', 'shell.mjs', 'bids.mjs', 'bid-search.mjs', 'contracts-core.mjs', 'contracts.mjs', 'portal.mjs', 'portal-core.mjs', 'assets/saman-logo-transparent.png', 'assets/saman-logo-white.svg', 'assets/saman-symbol.svg', 'assets/portal-config.json', 'assets/defaults.json', '.nojekyll', 'service-config.mjs']);
allowed.add('shared-owner-launch.mjs');
for (const name of pumsemFiles) allowed.add(name);
const types={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.json':'application/json; charset=utf-8','.ico':'image/x-icon','.png':'image/png','.svg':'image/svg+xml','.pdf':'application/pdf'};
const server=http.createServer(async(req,res)=>{
  try{
    const url=new URL(req.url,'http://localhost'),requested=decodeURIComponent(url.pathname).replace(/^\//,'')||'index.html';
    const name=requested === '품셈내역/' ? requested + 'index.html' : requested;
    const path=resolve(root,name),rel=relative(root,path).replaceAll('\\','/');
    if(isAbsolute(rel)||!allowed.has(rel))throw new Error();
    const data=await readFile(path);res.writeHead(200,{'Content-Type':types[extname(path)] || (rel.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'text/plain; charset=utf-8'),'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});res.end(data);
  }catch{res.writeHead(404);res.end('Not found');}
});
server.listen(Number(process.env.PORT||4173),'127.0.0.1',()=>console.log('Local: http://127.0.0.1:'+(process.env.PORT||4173)));
