import assert from 'node:assert/strict';
import {verifyAccessCode,makeSession} from '../portal-core.mjs';
const origin='http://127.0.0.1:4174',config=await fetch(origin+'/assets/portal-config.json').then(r=>r.json());assert.equal(config.apiUrl,'');
const key=await verifyAccessCode('6488',config),proof=JSON.stringify(await makeSession('시험판 검증',key));
const request=(path,options={})=>fetch(origin+path,{...options,headers:{'X-Saman-Local':'1','X-Saman-Session':proof,...options.headers}});
const expected=['/company-core.mjs','/review-selections.mjs','/experience-core.mjs','/review-reference.mjs','/document-formats.mjs','/preferences.mjs','/settings.mjs','/private-inputs.mjs','/private-inputs.css','/review.html','/review.mjs','/review.css','/review-api.mjs','/review-core.mjs','/participation.html','/plans.html'];
for(const tool of ['bids','plans']){const html=await request('/'+tool+'.html').then(r=>r.text());assert.ok(!html.includes('id="settings-dialog"'));assert.ok(!html.includes('id="settings-button"'));}const commonHtml=await request('/prespec.html').then(r=>r.text());assert.ok(commonHtml.includes('id="api-service-guides"'));assert.ok(commonHtml.includes('id="include-add-button"'));
for(const path of expected){const response=await request(path);assert.equal(response.status,200,path);assert.equal(response.headers.get('cache-control'),'no-store');}
for(const path of ['/.local-data/participation.sqlite','/.local-preview/review-preservation.json','/scripts/reference-upload.mjs','/scripts/company-facts.mjs','/scripts/review-local.mjs','/scripts/review-comparison.mjs','/scripts/reference-store.mjs','/scripts/experience-read.py','/scripts/experience-import.mjs','/scripts/review-store.mjs','/scripts/review-server.mjs','/scripts/review-extract.py','/scripts/review_ocr.py','/.local-preview/ocr-data/kor.traineddata','/.local-preview/ocr-check/credit.pdf','/scripts/review-export.mjs'])assert.equal((await request(path)).status,404,path);
assert.equal((await request('/api/participation/reviews/reference')).status,401);
const reviewHtml=await request('/review.html').then(r=>r.text());assert.ok(!reviewHtml.includes('id="company-profile-fields"'));assert.ok(!reviewHtml.includes('class="panel company-panel"'));const filesUi=await request('/review-reference.mjs').then(r=>r.text());assert.ok(filesUi.includes('회사실적 엑셀'));assert.ok(!filesUi.includes('company-master-stage'));
const unknown='/api/participation/reviews/00000000-0000-4000-8000-000000000000';assert.equal((await request(unknown)).status,401);
const unlock=await request('/api/participation/unlock',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code:'8889'})});assert.equal(unlock.status,200);const {token}=await unlock.json(),headers={'X-Participation-Token':token};
assert.equal((await request(unknown,{headers})).status,404);
assert.equal((await request('/api/participation/reviews/reference/company-documents/00000000-0000-4000-8000-000000000000/text')).status,401);
assert.equal((await request('/api/participation/reviews/reference/company-documents/00000000-0000-4000-8000-000000000000/text',{headers})).status,404);
const list=await request('/api/participation/records',{headers}).then(r=>r.json());if(list.rows.length){const r=await request('/api/participation/reviews/'+list.rows[0].id,{headers}).then(r=>r.json());for(const key of ['creditRating','creditYear','creditValidUntil','reputation','reputationYear'])assert.ok(Object.hasOwn(r.data.profile,key));}
const catalog=await request('/api/participation/reviews/reference',{headers});assert.equal(catalog.status,200);assert.equal(catalog.headers.get('cache-control'),'no-store');assert.ok(Array.isArray((await catalog.json()).versions));
assert.equal((await request('/api/participation/reviews/export',{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({ids:[]})})).status,400);
assert.equal((await request(unknown,{headers:{...headers,Origin:'https://outside.invalid'}})).status,403);
await request('/api/participation/unlock',{method:'DELETE',headers});assert.equal((await request(unknown,{headers})).status,401);
console.log('Live trial HTTP: public modules served; private data blocked; separate password, revocation and origin protection verified.');
