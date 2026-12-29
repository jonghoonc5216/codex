import { numeric } from './workload-rules.mjs?v=fields1';

export function quantityPlan(entry, values, projectArea, constructionRates) {
  const inputs = entry.quantities.map(field=>{
    const area = projectArea > 0 ? projectArea : null;
    const automatic = area == null ? null
      : field.derived === 'survey-area' ? Math.round(Math.max(.9,.8 + 20000/area)*100)/100
      : field.derived === 'traffic-area' ? (Math.max(area,30000)/100000)**0.6 : null;
    return {...field,value:field.area ? area : field.derived ? automatic : numeric(values[field.key] ?? field.initial)};
  });
  const controls = Object.fromEntries(inputs.map(input=>[input.key,input.value]));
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
    const units = complete ? Number((row.basis * measured / (row.divisor ?? 1) *
      corrections.reduce((a,b)=>a*b,1) * factor / 100).toFixed(6)) : null;
    const rate = rates['rate-'+row.rateKey];
    const amount = units === null || rate === null ? null : Math.round(units*rate);
    return {...row,units,rate,amount};
  });
  const adjustments = [{key:'direct-expenses',label:'별도 직접경비 (원)',initial:0}];
  if (entry.costRates) adjustments.push(
    {key:'overhead',label:'제경비율 (%)',initial:entry.costRates.overhead},
    {key:'technical',label:'기술료율 (%)',initial:entry.costRates.technical},
  );
  for (const field of adjustments) field.value = numeric(values[field.key] ?? field.initial);
  const fees = Object.fromEntries(adjustments.map(({key,value})=>[key,value]));
  const fields = [...inputs,...rateFields,{label:'적용비율 (%)',key:'ratio',value:factor,initial:100},...adjustments];
  const missing = fields.find(({value})=>!Number.isFinite(value));
  const subtotal = missing ? null : rows.reduce((sum,row)=>sum + row.amount,0);
  const overhead = subtotal == null ? null : Math.trunc(subtotal * (fees.overhead ?? 0) / 100);
  const technical = subtotal == null ? null : Math.trunc((subtotal + overhead) * (fees.technical ?? 0) / 100);
  const total = missing ? null : subtotal + overhead + technical + Math.round(fees['direct-expenses']);
  return {fields,rows,missing,total,subtotal,overhead,technical};
}
