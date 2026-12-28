const parkDifficulty = [
  {label:'단순 · 소공원·묘지공원·시설 교체 등', factor:0.9},
  {label:'보통 · 근린·체육·수변공원 등', factor:1},
  {label:'복잡 · 어린이·문화·역사·방재공원', factor:1.1},
  {label:'복잡 · 도시공원 재생사업', factor:1.2},
];
export const bfDifficulty = [
  {label:'단순 · 소공원·묘지공원·공원 내 시설 교체', factor:0.9},
  parkDifficulty[1], parkDifficulty[2], parkDifficulty[3],
];
export const siteTypes = {
  park: {label:'도시공원', factor:1, difficulty:parkDifficulty},
  housing: {label:'공동주택 및 대지의 조경', factor:1.1, difficulty:[
    {label:'보통 · 공동주택 조경', factor:1},
    {label:'복잡 · 주택정원·건축물 조경·옥상정원', factor:1.1},
    {label:'복잡 · 실내조경', factor:1.2},
  ]},
  forest: {label:'녹지 및 도시숲', factor:0.8, difficulty:[
    {label:'단순 · 완충 녹지·가로수·경관숲 등', factor:0.9},
    {label:'보통 · 연결 녹지·유휴지 녹화·마을숲 등', factor:1},
    {label:'복잡 · 정원형 가로변 녹지·학교숲·도시숲', factor:1.1},
  ]},
  theme: {label:'주제형 사업', factor:1.2, difficulty:[
    {label:'단순 · 야영장·둘레길·하천 경관 등', factor:0.9},
    {label:'보통 · 테마시설·관광지·농촌 활성화 등', factor:1},
    {label:'복잡 · 관광단지·동물원·골프장·복합 사업 등', factor:1.1},
  ]},
};

export function numeric(value) {
  const text = String(value ?? '').trim().replaceAll(',','');
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

export function designAreaFactor(area) {
  if (area == null || area <= 0) return {};
  const exponent = area <= 5000 ? 0.7 : 0.4;
  return {exponent, factor:Math.round(((area / 5000) ** exponent + Number.EPSILON) * 10) / 10};
}

export function bfAreaFactor(area) {
  if (area == null || area <= 0) return null;
  return [[900,0.8], [4000,1], [10000,1.2], [20000,1.4], [40000,1.6], [Infinity,1.8]]
    .find(([upper]) => area <= upper)[1];
}
