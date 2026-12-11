import {ReviewError} from './review-store.mjs';
import {extractDocument,DOCUMENT_LIMIT} from './review-documents.mjs';
import {analyzeLocal,analyzeAi} from './review-analysis.mjs';
import {exportReviews} from './review-export.mjs';
import {DOCUMENT_FORMAT_LABELS} from '../document-formats.mjs';
import {ReferenceStore,referenceMetadata} from './reference-store.mjs';
import {importExperience} from './experience-import.mjs';
import {compareReviewCompany} from './review-comparison.mjs';
import {companyDocumentFacts} from './company-facts.mjs';
import {COMPANY_DOCUMENT_KINDS} from '../company-core.mjs';
import {experienceRule} from './review-local.mjs';
import {companyFilesData} from './reference-upload.mjs';
export function createReviewHandler({reviews,references=new ReferenceStore(reviews.owner),readExperience=importExperience,extract=extractDocument,ai=analyzeAi,exporter=exportReviews,aiKey=()=>process.env.SAMAN_REVIEW_OPENAI_API_KEY||''}){
  const jobs=new Set();
  async function bytes(req,limit){if(req.headers['x-saman-local']!=='1')throw new ReviewError('올바른 검토 화면에서 요청하세요.',405);const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>limit)throw new ReviewError('첨부파일 또는 요청 크기가 너무 큽니다.',413);chunks.push(Buffer.from(chunk));}return Buffer.concat(chunks);}
  async function json(req){if(!String(req.headers['content-type']||'').startsWith('application/json'))throw new ReviewError('JSON 요청이 필요합니다.',405);try{return JSON.parse((await bytes(req,1000000)).toString('utf8'));}catch(e){if(e instanceof ReviewError)throw e;throw new ReviewError('입력 내용을 확인하세요.');}}
  return async(req,res,url,session,send)=>{
    const path=url.pathname,base='/api/participation/reviews';
    if(path===base+'/reference'&&req.method==='GET'){send(200,references.catalog());return;}
    if(path===base+'/reference/reprocess'&&req.method==='POST'){
      const body=await json(req);references.expect(body.revision);const doc=references.companyDocument(body.documentId);
      if(!references.active('company')?.data.documentIds.includes(doc.id))throw new ReviewError('현재 등록된 회사 파일에서 다시 읽기를 실행하세요.',409);
      if(jobs.has('company-ocr'))throw new ReviewError('회사 파일을 읽고 있습니다. 완료 후 다시 누르세요.',429);jobs.add('company-ocr');
      try{const file=await extract(Buffer.from(doc.content),{name:doc.name,kind:'notice'});references.expect(body.revision);references.reprocessCompanyDocument(doc.id,file,session.name);const data=companyFilesData(references,doc.id,doc.kind,{replace:false});send(200,references.publishFile('company',{data},session.name,body.revision));}finally{jobs.delete('company-ocr');}return;
    }
    if(path===base+'/reference/upload'&&req.method==='POST'){
      const kind=url.searchParams.get('kind'),revision=Number(url.searchParams.get('revision'));references.expect(revision);if(req.headers['content-type']!=='application/octet-stream'||(!Object.hasOwn(COMPANY_DOCUMENT_KINDS,kind)&&kind!=='experience'))throw new ReviewError('등록할 회사 파일 종류를 확인하세요.');
      let name;try{name=decodeURIComponent(String(req.headers['x-file-name']||''));}catch{throw new ReviewError('파일 이름을 확인하세요.');}
      if(kind==='experience'){name=name.replace(/[\x00-\x1f\x7f/\\]/g,'_').slice(0,180);if(!/\.xlsx$/i.test(name))throw new ReviewError('회사실적 원본 XLSX 파일을 선택하세요.');const content=await bytes(req,10*1024*1024),data=await readExperience(content);send(200,references.publishFile('experience',{name,content,data},session.name,revision));}
      else {const file=await extract(await bytes(req,DOCUMENT_LIMIT),{name,kind:'notice'});references.expect(revision);const doc=references.addCompanyDocument(file,kind,session.name),data=companyFilesData(references,doc.id,kind,{replace:url.searchParams.get('replace')!=='0'}),result=references.publishFile('company',{data},session.name,revision);send(200,{...result,upload:{...result.upload,document:doc}});}return;
    }
    if(path===base+'/reference/company'&&req.method==='POST'){const body=await json(req);send(200,references.stage('company',{...body,data:{profile:body.profile,documentIds:body.documentIds}},session.name,body.revision));return;}
    if(path===base+'/reference/company-documents'&&req.method==='POST'){
      const kind=url.searchParams.get('kind');if(!Object.hasOwn(COMPANY_DOCUMENT_KINDS,kind)||req.headers['content-type']!=='application/octet-stream')throw new ReviewError('회사 증빙 종류와 파일을 확인하세요.');
      let name;try{name=decodeURIComponent(String(req.headers['x-file-name']||''));}catch{throw new ReviewError('파일 이름을 확인하세요.');}
      const file=await extract(await bytes(req,DOCUMENT_LIMIT),{name,kind:'notice'});send(200,references.addCompanyDocument(file,kind,session.name));return;
    }
    const companyDoc=path.match(/^\/api\/participation\/reviews\/reference\/company-documents\/([a-f0-9-]{36})(?:\/(text|facts))?$/i);
    if(companyDoc&&req.method==='GET'){const doc=references.companyDocument(companyDoc[1]);if(companyDoc[2]==='facts'){send(200,companyDocumentFacts(doc));return;}if(companyDoc[2]==='text'){send(200,{name:doc.name,status:doc.status,error:doc.error,sections:doc.sections});return;}res.writeHead(200,{'Content-Type':doc.mime,'Content-Disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(doc.name),'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"sandbox; default-src 'none'"});res.end(Buffer.from(doc.content));return;}
    if(path===base+'/reference/experience'&&req.method==='POST'){
      if(req.headers['content-type']!=='application/octet-stream')throw new ReviewError('실적 XLSX 파일을 선택하세요.');
      const revision=Number(url.searchParams.get('revision'));references.expect(revision);const metadata=referenceMetadata(Object.fromEntries(['label','effectiveDate','note'].map(key=>[key,url.searchParams.get(key)||''])));
      let name;try{name=decodeURIComponent(String(req.headers['x-file-name']||''));}catch{throw new ReviewError('파일 이름을 확인하세요.');}name=name.replace(/[\x00-\x1f\x7f/\\]/g,'_').slice(0,180);if(!/\.xlsx$/i.test(name))throw new ReviewError('팀원 실적 원본 XLSX 파일을 선택하세요.');
      const content=await bytes(req,10*1024*1024),data=await readExperience(content);send(200,references.stage('experience',{...metadata,name,content,data},session.name,revision));return;
    }
    const refMatch=path.match(/^\/api\/participation\/reviews\/reference\/([a-f0-9-]{36})\/(activate|download)$/i);
    if(refMatch){const [,refId,action]=refMatch;if(action==='activate'&&req.method==='POST'){const body=await json(req);send(200,references.activate(refId,session.name,body.revision,body.acknowledge));return;}if(action==='download'&&req.method==='GET'){const ref=references.get(refId);if(!ref.content)throw new ReviewError('회사 자격자료는 화면에서 확인하세요.');res.writeHead(200,{'Content-Type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','Content-Disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(ref.name),'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(Buffer.from(ref.content));return;}}
    const basisMatch=path.match(/^\/api\/participation\/reviews\/([a-f0-9-]{36})\/(apply-company|evaluate-experience)$/i);
    if(basisMatch&&req.method==='POST'){const [,id,action]=basisMatch,body=await json(req);send(200,action==='apply-company'?references.applyCompany(reviews,id,body.version,body.referenceId,session.name):references.evaluate(reviews,id,body.version,body.referenceId,body.criteria,session.name));return;}
    if(path===base+'/export'&&req.method==='POST'){
      const body=await json(req);if(!Array.isArray(body.ids)||!body.ids.length||body.ids.length>500||body.ids.some(id=>typeof id!=='string'||!/^[a-f0-9-]{36}$/i.test(id)))throw new ReviewError('엑셀로 저장할 용역을 1~500개 선택하세요.');
      if(jobs.has('export'))throw new ReviewError('다른 엑셀 저장이 진행 중입니다. 잠시 후 다시 누르세요.',429);jobs.add('export');
      try{const snapshots=[...new Set(body.ids)].map(id=>reviews.get(id)),buffer=await exporter(snapshots);res.writeHead(200,{'Content-Type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','Content-Disposition':"attachment; filename*=UTF-8''"+encodeURIComponent('참여검토_수행검토결과.xlsx'),'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(buffer);}finally{jobs.delete('export');}return;
    }
    const match=path.match(/^\/api\/participation\/reviews\/([a-f0-9-]{36})(?:\/(complete|documents|analyze-local|analyze-ai)(?:\/([a-f0-9-]{36})(?:\/(text))?)?)?$/i);if(!match)throw new ReviewError('검토 요청 주소를 확인하세요.',404);
    const [,id,action,documentId,text]=match;
    const decorate=value=>({...value,aiConfigured:!!aiKey(),supportedFormats:DOCUMENT_FORMAT_LABELS});
    if(!action&&req.method==='GET'){send(200,decorate(reviews.get(id)));return;}
    if(!action&&req.method==='PATCH'){const body=await json(req);send(200,decorate(reviews.save(id,body.version,body.patch,session.name)));return;}
    if(action==='complete'&&req.method==='POST'){const body=await json(req);send(200,decorate(reviews.save(id,body.version,body.patch,session.name,{complete:true,acknowledge:body.acknowledge===true})));return;}
    if(action==='documents'&&!documentId&&req.method==='POST'){
      const version=Number(url.searchParams.get('version'));reviews.expect(id,version);if(req.headers['content-type']!=='application/octet-stream')throw new ReviewError('파일 업로드 형식을 확인하세요.',405);
      let name;try{name=decodeURIComponent(String(req.headers['x-file-name']||''));}catch{throw new ReviewError('파일 이름을 확인하세요.');}
      const file=await extract(await bytes(req,DOCUMENT_LIMIT),{name,kind:url.searchParams.get('kind')});send(200,decorate(reviews.addDocument(id,version,file,session.name)));return;
    }
    if(action==='documents'&&documentId&&req.method==='DELETE'){const body=await json(req);send(200,decorate(reviews.removeDocument(id,body.version,documentId,session.name)));return;}
    if(action==='documents'&&documentId&&req.method==='GET'){
      const doc=reviews.document(id,documentId);if(text){send(200,{name:doc.name,status:doc.status,error:doc.error,sections:doc.sections});return;}
      res.writeHead(200,{'Content-Type':doc.mime,'Content-Disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(doc.name),'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"sandbox; default-src 'none'"});res.end(Buffer.from(doc.content));return;
    }
    if(['analyze-local','analyze-ai'].includes(action)&&req.method==='POST'){
      const body=await json(req),current=reviews.expect(id,body.version);if(jobs.has(id))throw new ReviewError('이 용역의 분석이 진행 중입니다.',429);jobs.add(id);
      try{const documents=reviews.sourceDocuments(id);let analysis,basis;
        if(action==='analyze-local'){basis=references.analysisBasis(current,{latest:body.useLatestReferences===true});basis.refreshFields=body.refreshFields!==false;analysis=analyzeLocal(documents,basis.profile,{selections:body.selections??current.data.analysis?.selections});if(!basis.refreshFields){for(const key of ['sachek','bunchaek','qualifications','similarServices'])if(Object.hasOwn(current.data.overrides,key))analysis.fields[key]=current.data.overrides[key];analysis.conditions.experience=experienceRule(analysis.fields.similarServices);analysis.warnings.push('직접 수정한 조건을 유지하여 회사 자료와 대조했습니다.');}if(!basis.profile.licenses&&basis.companyReference?.documents?.some(d=>d.kind==='engineering'))analysis.warnings=analysis.warnings.map(w=>w.startsWith('회사 등록면허 자료가 없습니다.')?'회사 면허 파일은 등록되어 있으나 본문에서 값을 확인하지 못했습니다. 원문을 확인하세요.':w);analysis.comparison=compareReviewCompany(analysis,{...basis,project:current.project});analysis.fields.result=analysis.comparison.text;analysis.decision=analysis.comparison.decision;}
        else analysis=await ai(documents,current.data.profile,{apiKey:body.apiKey||aiKey(),model:body.model||'gpt-5.4-mini'});
        send(200,decorate(reviews.analysis(id,body.version,analysis,session.name,basis)));
      }finally{jobs.delete(id);}return;
    }
    throw new ReviewError('지원하지 않는 검토 요청입니다.',405);
  };
}
