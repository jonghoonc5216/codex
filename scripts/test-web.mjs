import {readdir} from 'node:fs/promises';import {spawnSync} from 'node:child_process';import {fileURLToPath} from 'node:url';
// 로컬 OCR/Python 실행환경을 쓰는 통합 검증은 시험판에서 별도로 수행한다.
const desktop=new Set(['company-review.test.mjs','reference.test.mjs','review.test.mjs','review-ocr.test.mjs','document-formats.test.mjs']);
const files=(await readdir(new URL('../tests/',import.meta.url))).filter(name=>name.endsWith('.test.mjs')&&!desktop.has(name)).map(name=>'tests/'+name);
const result=spawnSync(process.execPath,['--test','--test-reporter=spec',...files],{cwd:fileURLToPath(new URL('../',import.meta.url)),stdio:'inherit',windowsHide:true});if(result.error)throw result.error;process.exitCode=result.status??1;
