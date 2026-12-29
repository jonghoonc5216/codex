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

const grades = 5;

function adjustedRow(row, {kind,coefficients,ratio,useAlternative}, scale) {
  if (!row.values.length && /^\d+[.)]\s/.test(row.label)) return null;
  const basis = [...(row.values.length ? row.values : row.referenceValues ?? [])];
  const symbols = [...(row.factor ?? '')].filter(symbol=>'①②③④⑤⑥⑦⑧'.includes(symbol));
  if (Object.hasOwn(coefficients,'①(조사)') && /^1[.)](?:\d|\s)/.test(row.label)) {
    for (const [index,symbol] of symbols.entries()) {
      if (symbol === '①') symbols[index] = '①(조사)';
    }
  }
  symbols.push(...(row.adjustments ?? []));
  if (!basis.length || !symbols.length) return null;
  if (useAlternative && row.alternative != null) {
    basis[0] = basis[row.alternative];
    basis[row.alternative] = null;
  }
  const factors = symbols.map(symbol=>coefficients[symbol]);
  if ((kind && kind !== 'landscape') || symbols.includes('①')) factors.push(ratio);
  if (!factors.every(Number.isFinite)) return {pending:true,basis};
  const factor = factors.reduce((product,value)=>product * value,1);
  // Sum rounded grade values, the same order of operations as the Excel sheet.
  const values = basis.map(value=>value == null ? null : Math.round(Number((value * factor * scale).toPrecision(15))));
  if (values.some(value=>value != null && !Number.isFinite(value))) return {pending:true,basis};
  return {values};
}

export function appliedWorkload(rows, calculation) {
  const scale = 10 ** calculation.digits;
  const totals = Array(grades).fill(null);
  let pending = 0;
  const convert = values => values.map(value=>value == null ? '' : value / scale);
  const sum = values => values.reduce((total,value)=>total + (value ?? 0),0);
  const detail = rows.map(row=>{
    const adjusted = adjustedRow(row,calculation,scale);
    if (!adjusted) return {values:[],pending:false};
    if (adjusted.pending) {
      pending++;
      return {values:[...adjusted.basis.map(value=>value == null ? '' : '–'),'–'],pending:true};
    }
    const {values} = adjusted;
    for (const [index,value] of values.entries()) {
      if (value != null) totals[index] = (totals[index] ?? 0) + value;
    }
    return {values:convert([...values,sum(values)]),pending:false};
  });
  const total = totals.some(value=>value != null) ? sum(totals) / scale : null;
  return {detail,totals:convert(totals),total,pending};
}
