"""Finalize calculation/font/printing metadata after artifact-tool authors the workbook."""
import sys,zipfile,os
from decimal import Decimal,ROUND_HALF_UP
from datetime import datetime,timedelta,timezone
from xml.etree import ElementTree as ET
ns='http://schemas.openxmlformats.org/spreadsheetml/2006/main'
q=lambda name:'{'+ns+'}'+name
ET.register_namespace('',ns)
path=sys.argv[1]
with zipfile.ZipFile(path) as source:
 entries={name:source.read(name) for name in source.namelist()}
styles=ET.fromstring(entries['xl/styles.xml'])
font=styles.find(q('fonts'))[0]
for tag,value in [('name','맑은 고딕'),('sz','9')]:
 element=font.find(q(tag))
 if element is None:element=ET.SubElement(font,q(tag))
 element.set('val',value)
formats={int(n.get('numFmtId')):n.get('formatCode','') for n in styles.findall(q('numFmts')+'/'+q('numFmt'))}
date_styles={i for i,xf in enumerate(styles.find(q('cellXfs'))) if int(xf.get('numFmtId','0')) in range(14,23) or ('yy' in formats.get(int(xf.get('numFmtId','0')),'').lower())}
entries['xl/styles.xml']=ET.tostring(styles,encoding='utf-8',xml_declaration=True)
workbook=ET.fromstring(entries['xl/workbook.xml'])
calc=workbook.find(q('calcPr'))
if calc is None:calc=ET.SubElement(workbook,q('calcPr'))
calc.attrib.update({'calcMode':'autoNoTable','iterate':'1','iterateCount':'100','iterateDelta':'0.001','fullCalcOnLoad':'1','forceFullCalc':'1'})
entries['xl/workbook.xml']=ET.tostring(workbook,encoding='utf-8',xml_declaration=True)
for name,raw in list(entries.items()):
 if not name.startswith('xl/worksheets/sheet') or not name.endswith('.xml'):continue
 sheet=ET.fromstring(raw)
 for cell in sheet.iter(q('c')):
  value=cell.find(q('v'))
  if int(cell.get('s','0')) in date_styles and cell.get('t','n')=='n' and value is not None and value.text:
   seconds=(Decimal(value.text)*86400).quantize(Decimal('1'),rounding=ROUND_HALF_UP)
   value.text=str(seconds/Decimal(86400))
  elif cell.get('t')=='d' and value is not None and value.text:
   instant=datetime.fromisoformat(value.text.replace('Z','+00:00'))
   instant=(instant+timedelta(microseconds=500000)).replace(microsecond=0)
   value.text=instant.isoformat(timespec='seconds').replace('+00:00','Z')
 # Landscape print scaling is metadata only; sheet values/formulas remain artifact-tool output.
 setup=sheet.find(q('pageSetup'))
 if setup is None:
  setup=ET.Element(q('pageSetup'))
  later={'headerFooter','rowBreaks','colBreaks','customProperties','cellWatches','ignoredErrors','smartTags','drawing','legacyDrawing','legacyDrawingHF','picture','oleObjects','controls','webPublishItems','tableParts','extLst'}
  at=next((i for i,node in enumerate(sheet) if node.tag.rsplit('}',1)[-1] in later),len(sheet));sheet.insert(at,setup)
 setup.attrib.update({'orientation':'landscape','paperSize':'8','fitToWidth':'1','fitToHeight':'0'})
 entries[name]=ET.tostring(sheet,encoding='utf-8',xml_declaration=True)
temporary=path+'.formatting'
try:
 with zipfile.ZipFile(temporary,'w',zipfile.ZIP_DEFLATED) as output:
  for name,raw in entries.items():output.writestr(name,raw)
 os.replace(temporary,path)
finally:
 if os.path.exists(temporary):os.unlink(temporary)
