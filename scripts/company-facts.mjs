// 증빙의 명시 문구만 입력 후보로 제안한다. 확인 체크는 항상 사용자가 한다.
export function companyDocumentFacts(doc){
  if(doc.status!=='ready')return {profile:{},quotes:[],warning:doc.error||'본문을 읽지 못했습니다. 직접 입력하세요.'};
  const text=doc.sections.filter(s=>s.method!=='ocr'||s.confidence>=60).map(s=>s.text).join('\n'),profile={},quotes=[];
  if(doc.kind==='engineering'){
    const words=[];if(/엔지니어링\s*사업(?:자|\s*\()|엔지니어링\s*활동주체|엔지니어링산업\s*진흥법/.test(text))words.push('엔지니어링사업자');
    if(/학술\s*[.·ㆍ\s]*연구용역|업종\s*코드\s*[:：]?\s*1169/.test(text))words.push('학술·연구용역(업종코드:1169)');if(/기술사\s*사무소/.test(text))words.push('기술사사무소');
    for(const match of text.matchAll(/(?:건설\s*부문|전문\s*분야|등록\s*분야|신고\s*분야)[^\n]{0,600}(?:\n[^\n]{0,150})?/g)){quotes.push(match[0]);for(const field of ['조경','도시계획','교통','도로·공항','수자원개발','토질·지질','토목구조','상하수도'])if(match[0].replace(/[\sㆍ·/]/g,'').includes(field.replace('·','')))words.push(field);}
    for(const match of text.matchAll(/엔지니어링\s*사업\s*\(([^)\n]{1,60})\)/g)){quotes.push(match[0]);const name=match[1].replace(/[\s,ㆍ·/]/g,'');for(const field of ['조경','도시계획','교통','도로·공항','수자원개발','토질·지질','토목구조','상하수도'])if(name===field.replace('·',''))words.push(field);}
    if(words.length)profile.licenses=[...new Set(words)].join(', ');profile.licensesVerified=false;
  }
  if(doc.kind==='credit'){
    // 평가서의 첫 등급 표와 등급 설명표를 구분한다. PDF가 A와 +를 줄바꿈해도 합친다.
    const first=doc.sections.find(s=>s.text.trim()&&(s.method!=='ocr'||s.confidence>=60))?.text||'',found=new Map();
    for(const label of first.matchAll(/(?:기업\s*)?신용\s*(?:평가\s*)?등급(?![가-힣])/g)){
      const window=first.slice(label.index+label[0].length,label.index+label[0].length+300),immediate=window.match(/^\s*[:：]?\s*(AAA|AA[+0-]?|A[+0-]?|BBB[+0-]?|BB[+0-]?|B[+0-]?|CCC[+-]?|CC|C|D)(?![A-Z])/);
      if(immediate){let rating=immediate[1];if(!/[+0-]$/.test(rating)){const suffix=window.slice(immediate[0].length).match(/^\s*([+−-])(?=\s|$)/);if(suffix)rating+=suffix[1].replace('−','-');}found.set(rating,label[0]+immediate[0]);}
      else for(const m of window.matchAll(/(?:^|\n)[ \t]*(AAA|AA|A|BBB|BB|B|CCC|CC|C|D)[ \t]*(?:\n[ \t]*)?([+−-])?[ \t]*(?=\n|$)/g)){const rating=m[1]+(m[2]||'').replace('−','-');found.set(rating,label[0]+' … '+rating);}
    }
    if(found.size===1){profile.creditRating=[...found.keys()][0];quotes.push([...found.values()][0]);}profile.creditVerified=false;
    const date=(label)=>{const m=text.match(new RegExp(label+'[\\s:：]*?(20\\d{2})[.\\-/년\\s]+(\\d{1,2})[.\\-/월\\s]+(\\d{1,2})'));return m?`${m[1]}-${m[2].padStart(2,'0')}-${m[3].padStart(2,'0')}`:'';};
    const until=date('등급\\s*유효\\s*기간'),from=date('등급\\s*평가\\s*일');if(until)profile.creditValidUntil=until;if(from){profile.creditValidFrom=from;profile.creditYear=from.slice(0,4);}
  }
  if(doc.kind==='reputation'){const score=text.match(/벌점\s*[:：]?\s*(\d+(?:\.\d+)?)\s*점|벌점\s*(?:사항\s*)?(?:없음|해당\s*없음)/);if(!score&&/행정\s*처분\s*(?:내용|사실)/.test(text)&&/해당\s*사항\s*없음/.test(text)){profile.reputation='행정처분 해당사항 없음 (벌점 별도 확인 필요)';quotes.push('행정처분 내용: 해당사항 없음');}if(score){profile.reputation=score[1]?'벌점 '+score[1]+'점':'벌점 없음';quotes.push(score[0]);}profile.reputationVerified=false;}
  if(doc.kind!=='engineering'){const period=text.match(/(?:유효\s*기간|적용\s*기간)[^\n]{0,30}?(20\d{2})[.\-/년\s]+(\d{1,2})[.\-/월\s]+(\d{1,2})[.일\s]*[~∼～\-][\s]*(20\d{2})[.\-/년\s]+(\d{1,2})[.\-/월\s]+(\d{1,2})/);if(period){const prefix=doc.kind==='credit'?'credit':'reputation';profile[prefix+'Year']=period[1];if(prefix==='credit')profile.creditValidFrom=`${period[1]}-${period[2].padStart(2,'0')}-${period[3].padStart(2,'0')}`;profile[prefix+'ValidUntil']=`${period[4]}-${period[5].padStart(2,'0')}-${period[6].padStart(2,'0')}`;quotes.push(period[0]);}}
  return {profile,quotes:quotes.slice(0,8),warning:'파일에서 추출한 값입니다. 원문 확인이 필요합니다.'+(doc.sections.some(s=>s.method==='ocr')?' 이미지 PDF는 로컬 OCR로 인식했습니다.':'')+(doc.sections.some(s=>s.method==='ocr'&&s.confidence<60)?' 인식률이 낮은 쪽은 자동 기준값에서 제외했습니다.':'')};
}
