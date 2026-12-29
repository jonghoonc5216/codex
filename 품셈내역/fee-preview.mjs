import rules from './fee-rules.json' with {type:'json'};

function excelDigits(value, digits, operation) {
  if (digits < 0) {
    const divisor = 10 ** -digits;
    return operation(Number((value / divisor).toPrecision(15))) * divisor;
  }
  const scale = 10 ** digits;
  return operation(Number((value * scale).toPrecision(15))) / scale;
}

const down = (value,digits=0)=>excelDigits(value,digits,Math.trunc);
const round = (value,digits=0)=>excelDigits(value,digits,Math.round);

export function roadFee(method, gross) {
  if (!Number.isFinite(gross) || gross < 1 || !['basic','detailed','interpolation'].includes(method)) return null;
  const {road} = rules;
  const {bounds} = road;
  const {rates,scale,exponent} = road[method === 'basic' ? 'basic' : 'detailed'];
  const net = round(gross / road.vatMultiplier);
  const upper = bounds.findIndex(bound=>net <= bound);
  let base;
  if (upper < 0) base = round(scale * net ** exponent,2);
  else if (upper === 0) base = rates[0];
  else {
    const lower = upper - 1;
    const correction = (net - bounds[lower]) * (rates[lower] - rates[upper]) / (bounds[upper] - bounds[lower]);
    base = down(rates[lower] - correction,2);
  }
  const rate = method === 'interpolation' ? down(base * road.combinedMultiplier,2) : base;
  const amount = down(net * (rate / 100) + road.feeAddition,-road.cutDigits);
  return Number.isFinite(amount) ? {net,rate,amount} : null;
}

export function netServiceAmount(workload, laborRates) {
  if (workload.pending || laborRates.slice(0,5).some(rate=>!Number.isFinite(rate))) return null;
  const direct = workload.detail.reduce((sum,{values})=>sum + values.slice(0,5)
    .reduce((cost,value,grade)=>cost + down(value * laborRates[grade]),0),0);
  const overhead = down(direct * rules.labor.overhead);
  const technical = down((direct + overhead) * rules.labor.technical);
  const amount = down(down(direct + overhead + technical),-rules.labor.cutDigits);
  return Number.isFinite(amount) ? amount : null;
}

export function indemnityFee(net, profile, {days,quote}={}) {
  if (net === 0) return {net,rate:null,amount:0};
  const {indemnityBands} = rules;
  if (net > indemnityBands.at(-1)) {
    const amount = quote == null ? null : down(quote);
    return {net,rate:quote == null ? null : quote / net * 100,amount,needsQuote:quote == null};
  }
  const standardDays = profile.years * 365;
  const excess = Math.max(0,(days ?? standardDays) - standardDays);
  let lower = 0;
  const stage1 = indemnityBands.reduce((sum,upper,index)=>{
    const amount = Math.max(0,Math.min(net,upper) - lower);
    lower = upper;
    const [base,additional] = profile.rates[index];
    return sum + amount * (base + additional * excess / 365) / 100;
  },0);
  const stage2 = net * profile.stage2 / 100;
  const premium = stage1 + stage2;
  return {net,rate:premium / net * 100,amount:down(premium)};
}

export function indemnityPreview(amounts, {profile,settings,groups}) {
  const result = {};
  for (const key of ['analysis','design']) {
    const members = amounts.filter((_,index)=>groups[index] === key);
    if (!members.length) result[key] = {empty:true,amount:0};
    else if (members.includes(null)) result[key] = {pending:true,amount:null};
    else result[key] = indemnityFee(members.reduce((sum,amount)=>sum+amount,0),profile[key],settings[key]);
  }
  const {analysis,design} = result;
  const empty = analysis.empty && design.empty;
  const total = empty || analysis.amount == null || design.amount == null ? null : analysis.amount + design.amount;
  return {...result,total,empty};
}
