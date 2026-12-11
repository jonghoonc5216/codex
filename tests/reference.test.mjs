import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {ParticipationStore} from '../scripts/participation-store.mjs';
import {ReviewStore} from '../scripts/review-store.mjs';
import {ReferenceStore} from '../scripts/reference-store.mjs';
import {createParticipationHandler} from '../scripts/participation-server.mjs';
import {createReviewHandler} from '../scripts/review-server.mjs';
import {evaluateExperience} from '../experience-core.mjs';
import {passwordKey,keyVerifier,toBase64,makeSession} from '../portal-core.mjs';
import {experienceFixture,experienceInput} from './reference-fixtures.mjs';
import {importExperience} from '../scripts/experience-import.mjs';
import {zipDocument} from './review-fixtures.mjs';
const meta={label:'실적 자료 초안',effectiveDate:'2026-12-10',note:'구조 확인'};
function setup(){const owner=new ParticipationStore(':memory:');owner.add('bids',[{title:'정원 검토',number:'R1'}],'사용자');return {owner,reviews:new ReviewStore(owner),refs:new ReferenceStore(owner),id:owner.snapshot().rows[0].id};}
test('experience uploads reject disguised files and external XML references without executing workbook contents',async()=>{await assert.rejects(importExperience(Buffer.from('x')),/XLSX/);await assert.rejects(importExperience(Buffer.from('<html>')),/XLSX/);await assert.rejects(importExperience(zipDocument('bad.xml','<!DOCTYPE x [<!ENTITY e SYSTEM "file:///private">]><x>&e;</x>')),/외부 XML/);});
test('identical content and metadata is idempotent, while a renewed verification date creates a preserved new version',()=>{const {owner,refs}=setup();try{const input={...meta,name:'실적.xlsx',content:Buffer.from('same file'),data:experienceFixture()};let list=refs.stage('experience',input,'담당자',0),first=list.staged;list=refs.stage('experience',input,'담당자',list.revision);assert.equal(list.duplicate,first);assert.equal(list.versions.length,1);list=refs.stage('experience',{...input,effectiveDate:'2026-12-11'},'담당자',list.revision);assert.notEqual(list.staged,first);assert.equal(list.versions.length,2);assert.deepEqual(refs.get(first).data,refs.get(list.staged).data);}finally{owner.close();}});
test('teammate keyword OR, public projects, inclusive period/amount, dedup and company versus technician ownership',()=>{
 const data=experienceFixture(),input=experienceInput(),result=evaluateExperience(data,input);assert.equal(result.company.counts.condition_0,1);assert.equal(result.roles.sachek.counts.condition_1,2);assert.equal(result.roles.bunchaek.counts.condition_2,1);assert.equal(result.roles.sachek.passed,true);
 input.minShare=1;assert.equal(evaluateExperience(data,input).roles.sachek.passed,false);input.minShare='';input.requirements.push({scope:'sachek',keywords:'산림',required:1});assert.equal(evaluateExperience(data,input).roles.sachek.passed,false);
 input.requirements[1].required='';assert.equal(evaluateExperience(data,input).roles.sachek.passed,null);
 assert.throws(()=>evaluateExperience(data,{...input,company:''}),/회사 구분/);assert.throws(()=>evaluateExperience(data,{...input,sachek:'없는 사람'}),/기술자/);
});
test('optional constraints remain absent; period boundary leap-day and 10-to-5-year band are inclusive',()=>{
 const data=experienceFixture(),r=data.records[0];data.records=[{...r,completed:'2020-02-29'},{...r,row:4,service:'다른 정원',completed:'2021-02-28'},{...r,row:5,service:'경계 밖',completed:'2021-03-01'}];const input={...experienceInput(),date:'2026-02-28',years:6,minYearsAgo:5,minTotal:'',minShare:''};assert.equal(evaluateExperience(data,input).company.counts.condition_0,2);input.years='';input.minYearsAgo='';assert.equal(evaluateExperience(data,input).company.counts.condition_0,3);assert.throws(()=>evaluateExperience(data,{...input,date:'2026-02-30'}),/기준일/);
});
test('reference activation never edits completed reviews; stale staff and data versions cannot overwrite, originals remain',()=>{
 const {owner,reviews,refs,id}=setup();try{
  assert.deepEqual(refs.catalog().active,{});let list=refs.stage('experience',{...meta,data:experienceFixture(),name:'실적.xlsx',content:Buffer.from('first original')},'담당자',0),ref=list.staged;
  assert.throws(()=>refs.activate(ref,'담당자',0,true),e=>e.status===409);assert.throws(()=>refs.activate(ref,'담당자',list.revision,false),/확인/);list=refs.activate(ref,'담당자',list.revision,true);
  let review=refs.evaluate(reviews,id,0,ref,experienceInput(),'검토자');assert.equal(review.data.experience.reference.id,ref);assert.equal(reviews.listMeta().get(id).status,'검토 중');
  review=reviews.save(id,review.version,{overrides:{result:'원문·증빙 확인',decision:'needs_confirmation'},confirmation:'직접 확인'},'검토자',{complete:true,acknowledge:true});const completed=JSON.stringify(review);
  list=refs.stage('experience',{...meta,label:'갱신 실적',data:experienceFixture(),name:'갱신.xlsx',content:Buffer.from('second original')},'갱신자',list.revision);const newRef=list.staged;refs.activate(newRef,'갱신자',list.revision,true);
  assert.equal(JSON.stringify(reviews.get(id)),completed);assert.throws(()=>refs.evaluate(reviews,id,review.version,ref,experienceInput(),'검토자'),e=>e.status===409);assert.equal(Buffer.from(refs.get(ref).content).toString(),'first original');
  assert.throws(()=>refs.evaluate(reviews,id,0,newRef,experienceInput(),'검토자'),e=>e.status===409);review=refs.evaluate(reviews,id,review.version,newRef,experienceInput(),'검토자');assert.equal(review.data.completedAt,null);assert.equal(review.data.overrides.result,'원문·증빙 확인');
 }finally{owner.close();}
});
test('user-supplied company facts stay pending until complete and explicitly applied; no invented eligibility',()=>{
 const {owner,reviews,refs,id}=setup();try{assert.equal(refs.active('company'),null);assert.throws(()=>refs.stage('company',{...meta,data:{profile:{name:'회사'}}},'담당자',0),/회사명/);let list=refs.stage('company',{...meta,data:{profile:{name:'회사',location:'제공 소재지',licenses:'제공 면허 1',experience:''}}},'담당자',0);const ref=list.staged;list=refs.activate(ref,'담당자',list.revision,true);let result=refs.applyCompany(reviews,id,0,ref,'검토자');assert.equal(result.data.profile.licenses,'제공 면허 1');assert.equal(result.data.overrides.decision,undefined);assert.equal(result.data.analysis,null);assert.equal(result.data.companyReference.id,ref);assert.throws(()=>refs.applyCompany(reviews,id,0,ref,'다른 검토자'),e=>e.status===409);}finally{owner.close();}
});
test('reference read/upload/activation/download/evaluation all require session-bound 8889 token',async()=>{
 const {owner,reviews,refs,id}=setup(),key=await passwordKey('test-login',toBase64(crypto.getRandomValues(new Uint8Array(16)))),session=JSON.stringify(await makeSession('자료관리자',key)),portalConfig={verifier:await keyVerifier(key)};
 const handler=createParticipationHandler({store:owner,reviews,portalConfig,reviewHandler:createReviewHandler({reviews,references:refs,readExperience:async()=>experienceFixture()})});
 async function request(path,{method='GET',body,token,content,headers={}}={}){const req=Readable.from(content?[content]:body?[JSON.stringify(body)]:[]);req.method=method;req.headers={'x-saman-local':'1','x-saman-session':session,'content-type':content?'application/octet-stream':'application/json','x-participation-token':token||'',...headers};let status,raw;await handler(req,{writeHead:c=>status=c,end:b=>raw=b},new URL('http://127.0.0.1/api/participation'+path));return {status,raw,json:()=>JSON.parse(raw)};}
 try{for(const [path,method]of [['/reviews/reference','GET'],['/reviews/reference/company','POST'],['/reviews/'+id+'/evaluate-experience','POST']])assert.equal((await request(path,{method,body:{}})).status,401);
 const token=(await request('/unlock',{method:'POST',body:{code:'8889'}})).json().token;
 const params=new URLSearchParams({...meta,revision:'0'}),staged=await request('/reviews/reference/experience?'+params,{method:'POST',token,content:Buffer.from('fake XLSX parser injected'),headers:{'x-file-name':encodeURIComponent('실적.xlsx')}});assert.equal(staged.status,200);let catalog=staged.json();const referenceId=catalog.staged;
 assert.equal((await request('/reviews/reference/'+referenceId+'/download')).status,401);assert.equal((await request('/reviews/reference/'+referenceId+'/download',{token})).raw.toString(),'fake XLSX parser injected');
 catalog=(await request('/reviews/reference/'+referenceId+'/activate',{method:'POST',token,body:{revision:catalog.revision,acknowledge:true}})).json();assert.equal(catalog.active.experience,referenceId);
 const evaluated=await request('/reviews/'+id+'/evaluate-experience',{method:'POST',token,body:{version:0,referenceId,criteria:experienceInput()}});assert.equal(evaluated.status,200);assert.equal(evaluated.json().data.experience.by,'자료관리자');
 await request('/unlock',{method:'DELETE',token});assert.equal((await request('/reviews/reference',{token})).status,401);
 }finally{owner.close();}
});
