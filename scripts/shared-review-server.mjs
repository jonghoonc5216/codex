import {ReviewError,documentHash} from './review-store.mjs';
import {ReferenceStore} from './reference-store.mjs';
import {companyFilesData} from './reference-upload.mjs';
import {PROCESSED_TYPE,unpackProcessed,checkedDocument,checkedFacts,checkedExperience,analysisInput,checkedAnalysis,signature} from './processing-contract.mjs';
export function createSharedReviewHandler({reviews,references=new ReferenceStore(reviews.owner,{localProcessingOnly:true})}){
 const refs=references;
 async function bytes(req,max=32*1024*1024){if(req.headers['x-saman-local']!=='1')throw new ReviewError('업무 화면에서 요청하세요.',405);let size=0;const parts=[];for await(const chunk of req){size+=chunk.length;if(size>max)throw new ReviewError('요청이 너무 큽니다.',413);parts.push(Buffer.from(chunk));}return Buffer.concat(parts);}
 async function json(req){if(!String(req.headers['content-type']).startsWith('application/json'))throw new ReviewError('JSON 요청이 필요합니다.');try{return JSON.parse((await bytes(req,16*1024*1024)).toString('utf8'));}catch(e){throw e instanceof ReviewError?e:new ReviewError('요청 형식을 확인하세요.');}}
 async function processed(req){if(req.headers['content-type']!==PROCESSED_TYPE)throw new ReviewError('팀원 PC에서 먼저 문서를 처리하세요. PC 실행 도구 연결이 필요합니다.');return unpackProcessed(await bytes(req));}
 function download(res,doc){res.writeHead(200,{'Content-Type':doc.mime||'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','Content-Disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(doc.name),'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"sandbox; default-src 'none'"});res.end(Buffer.from(doc.content));}
 return async(req,res,url,session,send)=>{
  const base='/api/participation/reviews',path=url.pathname,actor=session.name;
  if(path===base+'/reference'&&req.method==='GET'){send(200,refs.catalog());return;}
  if(path===base+'/reference/upload'&&req.method==='POST'){
   const kind=url.searchParams.get('kind'),revision=Number(url.searchParams.get('revision'));refs.expect(revision);const name=decodeURIComponent(String(req.headers['x-file-name']||'')),{processing,content}=await processed(req);refs.expect(revision);
   if(kind==='experience'){if(processing.sha256!==documentHash(content))throw new ReviewError('실적 원본과 PC 처리 결과가 일치하지 않습니다.');if(!/\.xlsx$/i.test(name))throw new ReviewError('XLSX 실적 파일을 선택하세요.');send(200,refs.publishFile('experience',{name:name.replace(/[\x00-\x1f\x7f/\\]/g,'_').slice(0,180),content,data:checkedExperience(processing.data,content)},actor,revision));}
   else{if(!['engineering','credit','reputation'].includes(kind))throw new ReviewError('회사 자료 종류를 확인하세요.');const file=checkedDocument(content,processing,{name}),facts=checkedFacts(processing.facts),doc=refs.addCompanyDocument(file,kind,actor);refs.saveCompanyFacts(doc.id,facts);const data=companyFilesData(refs,doc.id,kind,{replace:url.searchParams.get('replace')!=='0'});send(200,refs.publishFile('company',{data},actor,revision));}return;
  }
  if(path===base+'/reference/reprocess'&&req.method==='POST'){
   const body=await json(req);refs.expect(body.revision);const doc=refs.companyDocument(body.documentId);if(!refs.active('company')?.data.documentIds.includes(doc.id))throw new ReviewError('현재 회사 자료를 다시 읽으세요.',409);const file=checkedDocument(Buffer.from(doc.content),body.processing,{name:doc.name}),facts=checkedFacts(body.processing.facts);refs.reprocessCompanyDocument(doc.id,file,actor);refs.saveCompanyFacts(doc.id,facts);send(200,refs.publishFile('company',{data:companyFilesData(refs,doc.id,doc.kind,{replace:false})},actor,body.revision));return;
  }
  const company=path.match(/^\/api\/participation\/reviews\/reference\/company-documents\/([a-f0-9-]{36})(?:\/(text|facts))?$/i);
  if(company&&req.method==='GET'){const doc=refs.companyDocument(company[1]);if(company[2]==='text')send(200,{name:doc.name,status:doc.status,error:doc.error,sections:doc.sections});else if(company[2]==='facts')send(200,refs.companyFacts(doc.id));else download(res,doc);return;}
  const reference=path.match(/^\/api\/participation\/reviews\/reference\/([a-f0-9-]{36})\/download$/i);if(reference&&req.method==='GET'){const ref=refs.get(reference[1]);if(!ref.content)throw new ReviewError('원본이 없습니다.',404);download(res,ref);return;}
  if(path===base+'/export-input'&&req.method==='POST'){const body=await json(req);if(!Array.isArray(body.ids)||!body.ids.length||body.ids.length>500)throw new ReviewError('내보낼 사업을 1~500개 선택하세요.');send(200,{snapshots:[...new Set(body.ids)].map(id=>reviews.get(id))});return;}
  const match=path.match(/^\/api\/participation\/reviews\/([a-f0-9-]{36})(?:\/(complete|documents|analysis-input|analyze-local|analyze-ai|experience-input|evaluate-experience)(?:\/([a-f0-9-]{36})(?:\/(text))?)?)?$/i);if(!match)throw new ReviewError('요청 주소를 확인하세요.',404);const [,id,action,documentId,text]=match;
  const decorate=value=>({...value,aiConfigured:false,processingLocation:'team-pc'});
  if(!action&&req.method==='GET'){send(200,decorate(reviews.get(id)));return;}
  if(!action&&req.method==='PATCH'){const body=await json(req);send(200,decorate(reviews.save(id,body.version,body.patch,actor)));return;}
  if(action==='complete'&&req.method==='POST'){const body=await json(req);send(200,decorate(reviews.save(id,body.version,body.patch,actor,{complete:true,acknowledge:body.acknowledge===true})));return;}
  if(action==='documents'&&!documentId&&req.method==='POST'){const version=Number(url.searchParams.get('version'));reviews.expect(id,version);const {processing,content}=await processed(req),name=decodeURIComponent(String(req.headers['x-file-name']||'')),kind=url.searchParams.get('kind');if(!['notice','rfp','task'].includes(kind))throw new ReviewError('문서 종류를 확인하세요.');send(200,decorate(reviews.addDocument(id,version,checkedDocument(content,processing,{name,kind}),actor)));return;}
  if(action==='documents'&&documentId&&req.method==='DELETE'){const body=await json(req);send(200,decorate(reviews.removeDocument(id,body.version,documentId,actor)));return;}
  if(action==='documents'&&documentId&&req.method==='GET'){const doc=reviews.document(id,documentId);if(text)send(200,{name:doc.name,status:doc.status,error:doc.error,sections:doc.sections});else download(res,doc);return;}
  if(action==='analysis-input'&&req.method==='POST'){send(200,analysisInput(reviews,refs,id,await json(req)));return;}
  if(['analyze-local','analyze-ai'].includes(action)&&req.method==='POST'){const body=await json(req),input=analysisInput(reviews,refs,id,body);if(body.inputSignature!==input.signature)throw new ReviewError('검토문서 또는 회사 자료가 변경되었습니다. 이 PC에서 다시 대조하세요.',409);const analysis=checkedAnalysis(body.analysis,input);send(200,decorate(reviews.analysis(id,body.version,analysis,actor,input.basis)));return;}
  if(['experience-input','evaluate-experience'].includes(action)&&req.method==='POST'){
   const body=await json(req),current=reviews.expect(id,body.version),ref=refs.requireActive('experience',body.referenceId),fingerprint=signature([id,body.version,ref.id,ref.sha256,body.criteria]);
   if(action==='experience-input'){send(200,{data:ref.data,criteria:body.criteria,inputSignature:fingerprint});return;}
   if(body.inputSignature!==fingerprint||!body.result?.criteria||!Array.isArray(body.result.technicians)||JSON.stringify(body.result).length>10*1024*1024)throw new ReviewError('실적 결과 또는 자료 버전이 맞지 않습니다.',409);
   send(200,reviews.owner.transaction(()=>{reviews.expect(id,body.version);const data=structuredClone(current.data);data.experience={...body.result,reference:{id:ref.id,serial:ref.serial,label:ref.label,effectiveDate:ref.effective_date,sha256:ref.sha256},at:new Date().toISOString(),by:actor,processingLocation:'team-pc'};data.completedAt=null;data.completedBy='';reviews.put(id,current,data,actor,'pc-experience-saved');return decorate(reviews.get(id));}));return;
  }
  throw new ReviewError('공동 서버는 저장만 처리합니다. PC 실행 도구를 연결하세요.',405);
 };
}
