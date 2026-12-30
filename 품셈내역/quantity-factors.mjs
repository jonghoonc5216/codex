export const op = (name,...args) => [name,...args];
export const pow = (value,base,power,floor=0) =>
  op('^',op('/',floor ? op('max',value,floor) : value,base),power);
export const branches = (value,tests,otherwise,operator='<') => tests.reduceRight(
  (result,[limit,applied])=>op('if',op(operator,value,limit),applied,result),otherwise);
export const choose = (value,tests,otherwise) => branches(value,tests,otherwise,'=');

function expressionKeys(expression) {
  if (typeof expression === 'string') return [expression];
  return Array.isArray(expression) ? expression.slice(1).flatMap(expressionKeys) : [];
}

export function quantityFactors(entry,pages = entry.factorPages ?? []) {
  const fields = new Map(entry.quantities.map(field=>[field.key,field]));
  let rows = entry.resources;
  const add = (key,label,properties={}) => fields.set(key,{key,label,...properties});
  return {
    add,
    number:(key,label,properties={})=>add(key,label,properties),
    area:(key='area',label='사업정보 사업면적 (㎡)',properties={})=>add(key,label,{area:true,notation:'사업면적 (㎡)',...properties}),
    select:(key,label,choices,properties={})=>add(key,label,{choices:choices.map(([value,name])=>[String(value),name]),...properties}),
    formula:(key,label,expression,properties={})=>add(key,label,{expression,...properties}),
    replaceRows:fn=>{rows=rows.map(fn);},
    finish() {
      const used = new Map();
      const include = key => {
        if (used.has(key) || !fields.has(key)) return;
        const field = fields.get(key);
        for (const dependency of [...expressionKeys(field.expression),field.when?.key]) include(dependency);
        used.set(key,field);
      };
      for (const row of rows) {
        for (const key of [row.quantity,...row.corrections ?? [],...row.additions ?? []]) include(key);
      }
      const quantities = [...used.values()];
      return {...entry,resources:rows,quantities,factorPages:pages,
        reference:entry.reference?.length ? entry.reference : pages.map(page=>({page,lines:['원본 PDF의 단위업무별 보정계수 산정 및 적용기준']})),
        guidance:'기준인원수에 업무별 환산·보정계수를 적용합니다. 자동 산식과 원본 기준은 아래에서 확인할 수 있습니다.'};
    },
  };
}
