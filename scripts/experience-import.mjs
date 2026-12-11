import {spawn} from 'node:child_process';
import {homedir} from 'node:os';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {ReviewError} from './review-store.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
export async function importExperience(content){
  if(content.length<4||content.length>10*1024*1024||content.readUInt32LE(0)!==0x04034b50)throw new ReviewError('10MB 이하의 원본 XLSX 실적 파일을 올려주세요.');
  return new Promise((accept,reject)=>{
    const processor=process.env.SAMAN_PROCESSOR_COMMAND?JSON.parse(process.env.SAMAN_PROCESSOR_COMMAND):null;const child=spawn(processor?.[0]||resolve(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe'),processor?[...processor.slice(1),'experience']:[resolve(root,'scripts/experience-read.py')],{windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,PYTHONIOENCODING:'utf-8'}});
    const chunks=[];let size=0,done=false;const finish=(error,result)=>{if(done)return;done=true;clearTimeout(timer);error?reject(error):accept(result);};
    const timer=setTimeout(()=>{child.kill();finish(new ReviewError('실적 엑셀을 읽는 시간이 초과되었습니다.'));},30000);
    child.stdout.on('data',chunk=>{size+=chunk.length;if(size>12*1024*1024){child.kill();finish(new ReviewError('실적 데이터가 너무 큽니다.'));}else chunks.push(chunk);});child.stderr.resume();child.stdin.on('error',()=>{});child.on('error',()=>finish(new ReviewError('실적 엑셀 읽기 도구를 실행하지 못했습니다.')));child.on('close',code=>{try{if(code)throw new Error();const result=JSON.parse(Buffer.concat(chunks));if(result.error)return finish(new ReviewError(result.error));finish(null,result);}catch{finish(new ReviewError('실적 엑셀 읽기 도구를 확인하세요.'));}});child.stdin.end(content);
  });
}
