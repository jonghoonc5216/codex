"""로컬 OCR. 원본 PDF·이미지는 외부로 전송하지 않는다."""
import io, time, os
from pathlib import Path

def pdf_sections(raw):
 import fitz
 from PIL import Image
 from pypdf import PdfReader
 reader=PdfReader(io.BytesIO(raw))
 if reader.is_encrypted:raise ValueError('암호가 걸린 PDF는 해제한 뒤 올려주세요.')
 if len(reader.pages)>400:raise ValueError('PDF는 400페이지 이내로 나누어 올려주세요.')
 pdf=fitz.open(stream=raw,filetype='pdf');sections=[];engine=None;started=time.monotonic();scanned=0
 try:
  for i,page in enumerate(reader.pages):
   text=(page.extract_text() or '').strip();section={'id':'page-'+str(i+1),'label':str(i+1)+'쪽','text':text,'method':'text'}
   # 텍스트가 거의 없거나 이미지 위에 쪽수만 있는 PDF도 OCR 대상으로 본다.
   if len(''.join(c for c in text if c.isalnum()))<40 and pdf[i].get_images():
    if scanned>=12 or time.monotonic()-started>100:raise ValueError('이미지 PDF의 OCR 처리 범위를 초과했습니다. 12쪽 이내로 나누어 올려주세요. 부분 인식 결과는 적용하지 않았습니다.')
    if engine is None:
     try:
      import tesserocr
      data=Path(os.environ['SAMAN_OCR_DATA']) if os.environ.get('SAMAN_OCR_DATA') else Path(__file__).resolve().parent.parent/'.local-preview/ocr-data'
      engine=tesserocr.PyTessBaseAPI(path=os.path.relpath(data),lang='kor+eng',oem=tesserocr.OEM.LSTM_ONLY,psm=tesserocr.PSM.AUTO)
     except Exception as e:raise ValueError('한국어 OCR 실행 파일을 찾을 수 없습니다. 시험판 OCR 실행 환경을 확인하세요.') from e
    # A4 기준 240dpi. 비정상적으로 큰 페이지의 메모리 사용량은 제한한다.
    scale=min(240/72,3200/max(pdf[i].rect.width,pdf[i].rect.height))
    pix=pdf[i].get_pixmap(matrix=fitz.Matrix(scale,scale),colorspace=fitz.csRGB,alpha=False)
    image=Image.frombytes('RGB',(pix.width,pix.height),pix.samples)
    engine.SetImage(image);engine.SetSourceResolution(round(scale*72))
    best=(engine.GetUTF8Text().strip(),round(engine.MeanTextConf(),1),0)
    score=lambda item:item[1]*max(1,sum(c.isalnum() for c in item[0]))**0.5
    # 간단한 확인서의 큰 등급·짧은 줄은 자동 문단 분할이 빠뜨릴 수 있다.
    if best[1]<75 or len(best[0])<100:
     engine.SetPageSegMode(tesserocr.PSM.SINGLE_BLOCK);engine.SetImage(image)
     candidate=(engine.GetUTF8Text().strip(),round(engine.MeanTextConf(),1),0)
     if score(candidate)>score(best):best=candidate
     engine.SetPageSegMode(tesserocr.PSM.AUTO)
    if best[1]<60:
     for angle in (90,270):
      if time.monotonic()-started>100:break
      engine.SetImage(image.rotate(angle,expand=True));engine.SetSourceResolution(round(scale*72))
      candidate=(engine.GetUTF8Text().strip(),round(engine.MeanTextConf(),1),angle)
      if score(candidate)>score(best):best=candidate
    section.update(text=best[0],method='ocr',confidence=best[1],rotation=best[2]);scanned+=1
    if len(section['text'])<20:raise ValueError(str(i+1)+'쪽의 이미지 글자를 읽지 못했습니다. 더 선명한 스캔본을 올려주세요. 부분 결과는 적용하지 않았습니다.')
   sections.append(section)
  return sections
 finally:
  if engine is not None:engine.End()
  pdf.close()
