export const fields = {
  landscape: {label:'조경설계', documents:['landscape']},
  national: {label:'국토계획', documents:['national']},
  environment: {label:'환경', documents:['environment-small','environment-impact','environment-strategic']},
  disaster: {label:'재해', documents:['disaster']},
  traffic: {label:'교통', documents:['traffic-evaluation','traffic']},
  survey: {label:'측량', documents:['survey']},
  geotechnical: {label:'토질', documents:['geotechnical']},
};

const constructionStandard = 'https://www.codil.or.kr/filebank/files/202601/helpdesk/FILE_000000000011032_3.PDF?atchFileId=FILE_000000000011032&fileSn=3';

export const standards = {
  landscape: {name:'조경설계 표준품셈', pdf:'standard.pdf', query:'예: 기본설계, BF 예비인증'},
  national: {name:'국토계획 표준품셈', pdf:'national-standard.pdf', query:'예: 12-6, 실시계획인가'},
  disaster: {name:'방재분야 표준품셈', pdf:'disaster-standard.pdf', formats:['pdf','hwpx'],
    notice:'https://www.mois.go.kr/frt/bbs/type001/commonSelectBoardArticle.do?bbsId=BBSMSTR_000000000016&nttId=113369'},
  'traffic-evaluation': {name:'교통영향평가 대행비용 산정기준', pdf:'traffic-evaluation-standard.pdf',
    notice:'https://www.molit.go.kr/USR/I0204/m_45/dtl.jsp?idx=16745'},
  traffic: {name:'교통 표준품셈', pdf:'traffic-standard.pdf',
    notice:'https://engcost.or.kr/getbbsRead.do?cot_id=505&id=040100&page=1&type=user'},
  'environment-small': {name:'소규모 환경영향평가 및 사후환경영향조사', pdf:'environment-small-standard.pdf', wage:'environment'},
  'environment-impact': {name:'환경영향평가 대행', pdf:'environment-impact-standard.pdf', wage:'environment',
    notice:'https://engcost.or.kr/getbbsRead.do?cot_id=580&id=040100&page=1&type=user'},
  'environment-strategic': {name:'전략환경영향평가 대행', pdf:'environment-strategic-standard.pdf', wage:'environment'},
  survey: {name:'건설공사 표준품셈 제9장 측량', pdf:'survey-standard.pdf', original:constructionStandard, wage:'survey'},
  geotechnical: {name:'건설공사 표준품셈 제8장 지반조사', pdf:'geotechnical-standard.pdf', original:constructionStandard},
};

for (const [field, {documents}] of Object.entries(fields)) {
  for (const key of documents) {
    standards[key].field = field;
    standards[key].data = key + '-catalog.json';
  }
}
