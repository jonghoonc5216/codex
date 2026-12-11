import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {homedir} from 'node:os';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {extractDocument} from '../scripts/review-documents.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
test('Korean image PDF is OCRed locally; mixed PDF retains native text and OCR evidence',async()=>{
 const python=resolve(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe');
 const script=`import io,sys\nfrom PIL import Image,ImageDraw,ImageFont\nfrom pypdf import PdfReader,PdfWriter\nimport fitz\nim=Image.new('RGB',(1600,900),'white');d=ImageDraw.Draw(im);f=ImageFont.truetype('C:/Windows/Fonts/malgun.ttf',48)\nd.multiline_text((100,100),'기업신용평가 등급\\n유효기간 2026.01.01 ~ 2027.01.01\\n등록 자료 원문 확인',font=f,fill='black',spacing=30);d.text((100,400),'A+',font=ImageFont.truetype('C:/Windows/Fonts/arial.ttf',110),fill='black')\nb=io.BytesIO();im.save(b,format='PDF',resolution=180);w=PdfWriter();w.append(PdfReader(b));native=fitz.open();p=native.new_page();p.insert_text((80,80),'Native page text must be retained. Original evidence for mixed PDF.',fontsize=14);w.append(PdfReader(io.BytesIO(native.tobytes())));out=io.BytesIO();w.write(out);sys.stdout.buffer.write(out.getvalue())`;
 const {stdout}=await promisify(execFile)(python,['-c',script],{cwd:root,encoding:'buffer',maxBuffer:5*1024*1024,windowsHide:true,env:{...process.env,PYTHONPATH:resolve(root,'.local-preview/python-packages')}});
 const result=await extractDocument(stdout,{name:'합성 OCR 시험.pdf',kind:'notice'});assert.equal(result.status,'ready',result.error);assert.equal(result.sections[0].method,'ocr');assert.match(result.sections[0].text,/기업신용평가/);assert.match(result.sections[0].text,/A\+/);assert.equal(result.sections[1].method,'text');assert.match(result.sections[1].text,/Native page text must be retained/);assert.equal(Buffer.compare(result.content,stdout),0);
});
