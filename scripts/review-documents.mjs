import {spawn} from 'node:child_process';
import {homedir} from 'node:os';
import {resolve,delimiter} from 'node:path';
import {fileURLToPath} from 'node:url';
import {ReviewError,documentHash} from './review-store.mjs';
import {DOCUMENT_KINDS} from '../review-core.mjs';
import {documentFormat,DOCUMENT_FORMAT_HELP} from '../document-formats.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
export const DOCUMENT_LIMIT=20*1024*1024;
export async function extractDocument(content,{name,kind}){
  if(!Object.hasOwn(DOCUMENT_KINDS,kind))throw new ReviewError('문서 종류를 선택하세요.');
  name=String(name||'').normalize('NFC').replace(/[\x00-\x1f\x7f/\\]/g,'_').slice(0,180);
  const format=documentFormat(name);
  if(!format||!content.length||content.length>DOCUMENT_LIMIT)throw new ReviewError('20MB 이하의 '+DOCUMENT_FORMAT_HELP+' 파일을 올려주세요.');
  const magic=content.subarray(0,8);
  if((format.parser==='.pdf'&&!content.subarray(0,1024).includes(Buffer.from('%PDF-')))||(['.docx','.hwpx'].includes(format.parser)&&magic.toString('hex').slice(0,8)!=='504b0304')||(format.parser==='.hwp'&&magic.toString('hex')!=='d0cf11e0a1b11ae1'))throw new ReviewError('파일 형식과 확장자가 다릅니다. 원본 문서를 확인하세요.');
  const python=resolve(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe');
  const result=await new Promise((accept,reject)=>{
    const processor=process.env.SAMAN_PROCESSOR_COMMAND?JSON.parse(process.env.SAMAN_PROCESSOR_COMMAND):null;const child=spawn(processor?.[0]||python,processor?[...processor.slice(1),'document',format.parser]:[resolve(root,'scripts/review-extract.py'),format.parser],{cwd:root,windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,PYTHONIOENCODING:'utf-8',PYTHONPATH:resolve(root,'.local-preview/python-packages')+(process.env.PYTHONPATH?delimiter+process.env.PYTHONPATH:'')}});
    const chunks=[];let size=0,settled=false;const finish=(error,value)=>{if(settled)return;settled=true;clearTimeout(timer);error?reject(error):accept(value);};
    const timer=setTimeout(()=>{child.kill();finish(new ReviewError('문서 OCR 시간이 초과되었습니다. 이미지 PDF는 12쪽 이내로 나누어 올려주세요.'));},130000);
    child.stdout.on('data',chunk=>{size+=chunk.length;if(size>6*1024*1024){child.kill();finish(new ReviewError('문서 본문이 너무 큽니다.'));}else chunks.push(chunk);});
    child.stderr.resume();child.stdin.on('error',()=>{});child.on('error',()=>finish(new ReviewError('로컬 문서 추출기를 실행하지 못했습니다.')));
    child.on('close',code=>{if(code!==0)return finish(new ReviewError('문서 추출기를 실행하지 못했습니다.'));try{finish(null,JSON.parse(Buffer.concat(chunks).toString('utf8')));}catch{finish(new ReviewError('문서 추출 결과를 읽지 못했습니다.'));}});child.stdin.end(content);
  });
  return {content,name,kind,mime:format.mime,sha256:documentHash(content),sections:result.sections||[],error:result.error||'',status:result.error?'unreadable':'ready'};
}
