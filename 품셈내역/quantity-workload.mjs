import { numeric } from './workload-rules.mjs?v=fields2';

const calculate = {
  'survey-area':({area})=>area > 0 ? Math.round(Math.max(.9,.8 + 20000/area)*100)/100 : null,
  'traffic-area':({area})=>area > 0 ? (Math.max(area,30000)/100000)**.6 : null,
  'traffic-population':({population},{minimum,base})=>population > 0 ? (Math.max(population,minimum)/base)**.4 : null,
  'evaluation-scope':({scope,'basis-scope':basis})=>scope > 0 && basis > 0 ? (scope/basis)**.4 : null,
  'evaluation-project':({'project-kind':kind,'road-weight':road})=>kind === 0 ? road : kind,
  'evaluation-mode':({'assessment-mode':mode})=>mode === 2 ? 1 : mode,
};

function round(value,digits) {
  const multiplier = 10**digits;
  return Math.round(Number((value*multiplier).toPrecision(15)))/multiplier;
}

export function quantityPlan(entry, values, projectArea, constructionRates) {
  const controls = {};
  const inputs = entry.quantities.map(field=>{
    const hidden = Boolean(field.when && controls[field.when.key] !== field.when.value);
    let value = field.area ? (projectArea > 0 ? projectArea : null)
      : field.derived ? calculate[field.derived](controls,field) : numeric(values[field.key] ?? field.initial);
    if (hidden) value = field.otherwise ?? field.initial;
    if (!Number.isFinite(value) || value < (field.min ?? 0) || value > (field.max ?? Infinity) ||
        (field.choices && !hidden && !field.choices.some(([choice])=>Number(choice)===value))) value = null;
    if (value != null && field.decimals != null) value = round(value,field.decimals);
    controls[field.key] = value;
    return {...field,hidden,value};
  });
  const rateFields = [...new Map(entry.resources.map(row=>[row.rateKey,row])).values()].map(row=>({
    key:'rate-'+row.rateKey,
    label:row.rateLabel + ' 단가 (원/' + row.unit + ')',
    value: row.rateIndex == null ? numeric(values['rate-'+row.rateKey]) : constructionRates[row.rateIndex] ?? null,
    automatic:row.rateIndex != null,
  }));
  const rates = Object.fromEntries(rateFields.map(input=>[input.key,input.value]));
  const factor = numeric(values.ratio ?? '100');
  const rows = entry.resources.map(row=>{
    const measured = row.quantity ? controls[row.quantity] : 1;
    const corrections = (row.corrections ?? []).map(key=>controls[key]);
    const complete = [measured,factor,...corrections].every(Number.isFinite);
    const units = complete ? round(row.basis * measured / (row.divisor ?? 1) *
      corrections.reduce((a,b)=>a*b,1) * factor / 100,entry.rounding ?? 6) : null;
    const rate = rates['rate-'+row.rateKey];
    const amount = units === null || rate === null ? null : round(units*rate,0);
    return {...row,units,rate,amount};
  });
  const adjustments = [{key:'direct-expenses',label:'별도 직접경비 (원)',initial:0}];
  if (entry.costRates) adjustments.push(
    {key:'overhead',label:'제경비율 (%)',initial:entry.costRates.overhead,...entry.costBounds?.overhead},
    {key:'technical',label:'기술료율 (%)',initial:entry.costRates.technical,...entry.costBounds?.technical},
  );
  for (const field of adjustments) {
    const value = numeric(values[field.key] ?? field.initial);
    field.value = value != null && value >= (field.min ?? 0) && value <= (field.max ?? Infinity) ? value : null;
  }
  const fees = Object.fromEntries(adjustments.map(({key,value})=>[key,value]));
  const fields = [...inputs,...rateFields,{label:'적용비율 (%)',key:'ratio',value:factor,initial:100},...adjustments];
  const missing = fields.find(({value})=>!Number.isFinite(value));
  const subtotal = missing ? null : rows.reduce((sum,row)=>sum + row.amount,0);
  const overhead = subtotal == null ? null : Math.trunc(subtotal * (fees.overhead ?? 0) / 100);
  const technical = subtotal == null ? null : Math.trunc((subtotal + overhead) * (fees.technical ?? 0) / 100);
  const total = missing ? null : subtotal + overhead + technical + Math.round(fees['direct-expenses']);
  return {fields,rows,missing,total,subtotal,overhead,technical};
}
