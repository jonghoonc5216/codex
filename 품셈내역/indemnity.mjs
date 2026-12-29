const storageKey = 'pumsem-indemnity-rates-v1';
const groups = {analysis:'분석',design:'실시설계'};
const bounds = ['5억원 이하','5억 초과~10억원','10억 초과~20억원','20억 초과~30억원','30억 초과~50억원'];
export const standardRates = {
  analysis:{rates:[[0.336,0.054],[0.324,0.052],[0.315,0.051],[0.306,0.048],[0.294,0.048]],years:3,stage2:0.16},
  design:{rates:[[0.410,0.065],[0.398,0.063],[0.386,0.061],[0.373,0.060],[0.361,0.057]],years:3,stage2:0.16},
};

export function defaultIndemnityGroup(title) {
  return title.includes('설계') ? 'design' : 'analysis';
}

export function validIndemnityRates(profile) {
  const finite = (value,min,max) => Number.isFinite(value) && value >= min && value <= max;
  return Object.keys(groups).every(key=>{
    const group = profile?.[key];
    return Array.isArray(group?.rates) && group.rates.length === bounds.length &&
      group.rates.every(pair=>Array.isArray(pair) && pair.length === 2 && pair.every(value=>finite(value,0,100))) &&
      finite(group.years,0.01,100) && finite(group.stage2,0,100);
  });
}

export function setupIndemnityEditor(subjects, changed, previewDraft) {
  const el = id=>document.getElementById(id);
  const dialog = el('indemnity-dialog');
  const rateForm = el('indemnity-rate-form');
  const settingsForm = el('indemnity-settings-form');
  const classes = new Map();
  const settings = {};
  let profile = standardRates;
  let edited = false;
  let activeSubjects = [];
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (validIndemnityRates(saved)) {
      profile = saved;
      edited = true;
    }
  } catch {
    // The verified built-in rates are also available with browser storage disabled.
  }
  const groupFor = item=>classes.get(item.key) ?? defaultIndemnityGroup(item.title);
  const options = () => ({profile,edited,settings,groups:subjects().map(groupFor)});

  function renderStatus(message) {
    el('indemnity-status').textContent = message ?? (edited ? '이 브라우저의 수정 요율' : '관람집회시설 기준');
  }

  function number(label, name, value, {required=true,min=0,max=100,step='any'}={}) {
    const field = document.createElement('input');
    Object.assign(field,{type:'number',name,value:value ?? '',required,min,max,step});
    field.setAttribute('aria-label',label);
    return field;
  }

  function labeled(label, field) {
    const node = document.createElement('label');
    node.append(label,field);
    return node;
  }

  function renderRates() {
    el('indemnity-rate-rows').replaceChildren(...bounds.map((bound,index)=>{
      const row = document.createElement('tr');
      const heading = document.createElement('th');
      heading.scope = 'row';
      heading.textContent = bound;
      row.append(heading);
      for (const [key,title] of Object.entries(groups)) {
        for (const [indexInPair,type] of ['기본요율','가산요율'].entries()) {
          row.insertCell().append(number(title+' '+bound+' '+type,key+'-'+index+'-'+indexInPair,profile[key].rates[index][indexInPair]));
        }
      }
      return row;
    }));
    el('indemnity-rate-extras').replaceChildren(...Object.entries(groups).flatMap(([key,title])=>[
      labeled(title+' 표준담보기간 (년)',number(title+' 표준담보기간 (년)',key+'-years',profile[key].years,{min:0.01})),
      labeled(title+' 2단계 요율 (%)',number(title+' 2단계 요율 (%)',key+'-stage2',profile[key].stage2)),
    ]));
  }

  function renderSettings() {
    activeSubjects = subjects();
    el('indemnity-subjects').replaceChildren(...activeSubjects.map((item,index)=>{
      const select = document.createElement('select');
      select.name = 'subject-'+index;
      for (const [key,label] of [...Object.entries(groups),['exclude','산정 제외']]) select.add(new Option(label,key));
      select.value = groupFor(item);
      return labeled(item.title,select);
    }));
    el('indemnity-subjects').hidden = !activeSubjects.length;
    el('indemnity-project-fields').replaceChildren(...Object.entries(groups).flatMap(([key,title])=>[
      labeled(title+' 1단계 담보기간 (일)',number(title+' 1단계 담보기간 (일)',key+'-days',settings[key]?.days,
        {required:false,max:36500,step:1})),
      labeled(title+' 50억원 초과 견적 (원)',number(title+' 50억원 초과 견적 (원)',key+'-quote',settings[key]?.quote,
        {required:false,max:Number.MAX_SAFE_INTEGER,step:1})),
    ]));
  }

  function readRateForm() {
    const value = name=>rateForm.elements.namedItem(name).valueAsNumber;
    return Object.fromEntries(Object.keys(groups).map(key=>[key,{
      rates:bounds.map((_,index)=>[value(key+'-'+index+'-0'),value(key+'-'+index+'-1')]),
      years:value(key+'-years'),stage2:value(key+'-stage2'),
    }]));
  }

  function readSettingsForm() {
    const optionalNumber = (key,name) => {
      const field = settingsForm.elements.namedItem(key+'-'+name);
      return field.value === '' ? null : field.valueAsNumber;
    };
    return {
      settings:Object.fromEntries(Object.keys(groups).map(key=>[key,{
        days:optionalNumber(key,'days'),quote:optionalNumber(key,'quote'),
      }])),
      groups:activeSubjects.map((_,index)=>settingsForm.elements.namedItem('subject-'+index).value),
    };
  }

  function renderDraft() {
    const active = rateForm.hidden ? settingsForm : rateForm;
    if (active.matches(':invalid')) previewDraft(null);
    else if (active === rateForm) previewDraft({...options(),profile:readRateForm()});
    else previewDraft({...options(),...readSettingsForm()});
  }

  function openRates(rates) {
    settingsForm.hidden = rates;
    rateForm.hidden = !rates;
    el('indemnity-dialog-title').textContent = rates ? '손해배상공제 요율 업데이트' : '손해배상공제 산정 설정';
    if (rates) renderRates();
    else renderSettings();
    renderDraft();
    dialog.showModal();
  }

  el('show-indemnity').onclick = ()=>openRates(false);
  el('edit-indemnity').onclick = ()=>openRates(true);
  rateForm.oninput = settingsForm.oninput = renderDraft;
  for (const button of dialog.querySelectorAll('[data-close]')) button.onclick = ()=>dialog.close();
  el('reset-indemnity').onclick = () => {
    let message;
    try {
      localStorage.removeItem(storageKey);
    } catch {
      message = '공용 요율은 이 화면에만 적용했습니다.';
    }
    profile = standardRates;
    edited = false;
    renderRates();
    renderStatus(message);
    renderDraft();
    changed();
  };
  rateForm.onsubmit = event => {
    event.preventDefault();
    profile = readRateForm();
    edited = true;
    try {
      localStorage.setItem(storageKey,JSON.stringify(profile));
      renderStatus('수정 요율을 이 브라우저에 저장했습니다.');
    } catch {
      renderStatus('수정 요율은 이 화면에만 적용했습니다.');
    }
    dialog.close();
    changed();
  };
  settingsForm.onsubmit = event => {
    event.preventDefault();
    const values = readSettingsForm();
    for (const [index,item] of activeSubjects.entries()) {
      classes.set(item.key,values.groups[index]);
    }
    Object.assign(settings,values.settings);
    dialog.close();
    changed();
  };
  renderStatus();
  return options;
}
