import sys,json,io,zipfile,re,struct,zlib
from pathlib import Path
from xml.etree import ElementTree as ET
sys.stdout.reconfigure(encoding='utf-8')
MAX_TEXT=500000
def clean(text):return re.sub(r'[\x00-\x08\x0b\x0c\x0e-\x1f]','',text).replace('\r','').strip()
def xml_text(raw):
 if b'<!DOCTYPE' in raw.upper() or b'<!ENTITY' in raw.upper():raise ValueError('외부 참조가 있는 문서는 처리하지 않습니다.')
 root=ET.fromstring(raw);lines=[]
 for event,node in ET.iterparse(io.BytesIO(raw),events=('end',)):
  tag=node.tag.rsplit('}',1)[-1]
  if tag in ('t','text') and node.text:lines.append(node.text)
  elif tag in ('p','paragraph','tr'):lines.append('\n')
 return clean(' '.join(lines).replace(' \n ','\n'))
def extract(raw,ext):
 sections=[]
 if ext=='.pdf':
  from review_ocr import pdf_sections
  sections=pdf_sections(raw)
  for section in sections:section['text']=clean(section['text'])
 elif ext in ('.docx','.hwpx'):
  with zipfile.ZipFile(io.BytesIO(raw)) as z:
   if len(z.infolist())>10000 or sum(x.file_size for x in z.infolist())>100*1024*1024:raise ValueError('문서의 압축 해제 크기가 너무 큽니다.')
   names=['word/document.xml'] if ext=='.docx' else sorted(n for n in z.namelist() if re.match(r'Contents/section\d+\.xml$',n))
   if not names:raise ValueError('문서 본문을 찾을 수 없습니다.')
   for i,name in enumerate(names):sections.append({'id':'section-'+str(i+1),'label':('본문' if ext=='.docx' else '구역 '+str(i+1)),'text':xml_text(z.read(name))})
 elif ext=='.hwp':
  import olefile
  with olefile.OleFileIO(io.BytesIO(raw)) as ole:
   header=ole.openstream('FileHeader').read();flags=struct.unpack_from('<I',header,36)[0]
   if flags&2:raise ValueError('암호가 걸린 HWP는 해제한 뒤 올려주세요.')
   names=sorted(p for p in ole.listdir() if len(p)==2 and p[0]=='BodyText' and p[1].startswith('Section'))
   for si,path in enumerate(names):
    stream=ole.openstream(path).read()
    if flags&1:
     dec=zlib.decompressobj(-15);stream=dec.decompress(stream,40*1024*1024)
     if dec.unconsumed_tail:raise ValueError('HWP 본문 크기가 너무 큽니다.')
    at=0;parts=[]
    while at+4<=len(stream):
     record=struct.unpack_from('<I',stream,at)[0];at+=4;tag=record&1023;size=record>>20
     if size==4095:
      if at+4>len(stream):break
      size=struct.unpack_from('<I',stream,at)[0];at+=4
     if size>40*1024*1024 or at+size>len(stream):raise ValueError('HWP 본문 구조가 올바르지 않습니다.')
     block=stream[at:at+size];at+=size
     if tag==67:
      text=bytearray();cursor=0
      while cursor+2<=len(block):
       code=struct.unpack_from('<H',block,cursor)[0]
       if code in (10,13):text.extend('\n'.encode('utf-16le'));cursor+=2
       elif code==9:text.extend(' '.encode('utf-16le'));cursor+=16
       elif code in (*range(1,9),11,12,*range(14,24)):cursor+=16
       else:
        if code>=32:text.extend(block[cursor:cursor+2])
        cursor+=2
      parts.append(text.decode('utf-16le','replace'))
    sections.append({'id':'section-'+str(si+1),'label':'구역 '+str(si+1),'text':clean('\n'.join(parts))})
 elif ext=='.txt':
  try:text=raw.decode('utf-8-sig')
  except UnicodeDecodeError:text=raw.decode('cp949')
  sections=[{'id':'text-1','label':'본문','text':clean(text)}]
 else:raise ValueError('PDF, HWP, HWPX, DOCX, TXT 파일을 올려주세요.')
 if sum(len(s['text']) for s in sections)>MAX_TEXT:raise ValueError('문서 분량이 많습니다. 50만 자 이내로 나누어 올려주세요.')
 if sum(len(s['text'].strip()) for s in sections)<20:raise ValueError('텍스트를 읽지 못했습니다. 선명한 스캔본을 올리거나 본문을 직접 입력해 주세요.')
 return sections
try:
 ext=sys.argv[1].lower();raw=sys.stdin.buffer.read(20*1024*1024+1)
 if len(raw)>20*1024*1024:raise ValueError('첨부파일은 20MB 이내로 올려주세요.')
 result={'sections':extract(raw,ext),'error':''}
except Exception as e:result={'sections':[],'error':str(e) if isinstance(e,(ValueError,ModuleNotFoundError)) else '문서 본문을 읽지 못했습니다. 파일을 확인하거나 TXT/PDF로 다시 올려주세요.'}
sys.stdout.write(json.dumps(result,ensure_ascii=False))
