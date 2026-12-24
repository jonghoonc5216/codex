const el = id => document.getElementById(id);
const form = el('workspace');
const input = name => form.elements.namedItem(name);
const rates = {
  2023: [432440,335638,282545,261571,205686,240947,220894,186909],
  2024: [446055,346855,293799,272915,213496,252328,238259,194029],
  2025: [452718,358273,300980,284046,223644,267012,240710,204392],
  2026: [467217,373353,310884,295138,235459,281075,250087,218142],
};
const labels = ['기술사','특급기술자','고급기술자','중급기술자','초급기술자','고급숙련','중급숙련','초급숙련'];
const numberFormat = new Intl.NumberFormat('ko-KR', {maximumFractionDigits: 10});
const maxPdf = 50 * 1024 * 1024;
let files = [], template, worker, timer, resultURL, busy = false;

function showError(message = '') {
  el('error').textContent = message;
  el('error').hidden = !message;
}
function status(message, percent) {
  el('status').textContent = message;
  el('progress').value = percent;
}
function readNumber(name, label, {min = 0, empty = false} = {}) {
  const text = input(name).value.trim().replaceAll(',', '').replace(/\s*(?:㎡|m²|m2)$/i, '');
  if (!text && empty) return null;
  const value = Number(text);
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text) || !Number.isFinite(value) || value < min) {
    throw new Error(label + ' 값을 확인해 주세요.');
  }
  return value;
}
function round2(value) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}
function factorInputs() {
  const area = readNumber('area', '대상면적');
  const base_area = readNumber('base_area', '기준면적');
  const exponent = readNumber('exponent', '승수', {min:-Infinity});
  if (!base_area) throw new Error('기준면적은 0보다 커야 합니다.');
  const conversion_factor1 = readNumber('conversion_factor1', '환산계수1');
  const conversion_factor2 = readNumber('conversion_factor2', '환산계수2');
  const ratio = readNumber('ratio', '적용비율') / 100;
  const base = round2((area / base_area) ** exponent);
  const applied = round2(base * conversion_factor1 * conversion_factor2 * ratio);
  if (!Number.isFinite(base) || !Number.isFinite(applied)) throw new Error('작업량 계수를 계산할 수 없는 입력입니다.');
  return {area, base_area, exponent, conversion_factor1, conversion_factor2, ratio, base, applied};
}
function updateFactors() {
  try {
    const {base, applied} = factorInputs();
    el('base-factor').value = base.toFixed(2);
    el('applied-factor').value = applied.toFixed(2);
  } catch {
    el('base-factor').value = el('applied-factor').value = '–';
  }
}
function applyGrouping(field) {
  const left = field.value.slice(0, field.selectionStart);
  const meaningful = left.replaceAll(',', '').length;
  const raw = field.value.replaceAll(',', '');
  if (!/^\d*(?:\.\d*)?$/.test(raw)) return false;
  const [whole, decimal] = raw.split('.');
  field.value = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (decimal === undefined ? '' : '.' + decimal);
  let caret = 0, seen = 0;
  while (caret < field.value.length && seen < meaningful) {
    if (field.value[caret++] !== ',') seen++;
  }
  field.setSelectionRange(caret, caret);
  return true;
}
for (const name of ['project_area','area','base_area','construction_cost']) {
  input(name).addEventListener('input', () => {
    if (applyGrouping(input(name)) && name === 'project_area' && input(name).value) input('area').value = input(name).value;
    updateFactors();
  });
}
for (const name of ['exponent','conversion_factor1','conversion_factor2','ratio']) input(name).addEventListener('input',updateFactors);
input('optional').addEventListener('change', () => { el('construction').hidden = !input('optional').value; });

function rateInputs() {
  el('rates').replaceChildren(...labels.map((name, i) => {
    const label = document.createElement('label');
    label.textContent = name;
    const field = document.createElement('input');
    field.name = 'rate' + i;
    field.inputMode = 'numeric';
    field.required = true;
    field.value = numberFormat.format(rates[input('labor_year').value][i]);
    field.addEventListener('input', () => applyGrouping(field));
    label.append(field);
    return label;
  }));
}
for (const year of Object.keys(rates).reverse()) el('labor-year').add(new Option(year + '년', year));
el('labor-year').addEventListener('change', rateInputs);
rateInputs();

const icons = {
  up: '<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>',
  down: '<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/>',
  remove: '<path d="m18 6-12 12M6 6l12 12"/>',
};
function renderFiles() {
  el('file-count').textContent = files.length;
  el('clear-files').disabled = !files.length;
  el('files').replaceChildren(...files.map((file,i) => {
    const row = document.createElement('li');
    const index = document.createElement('span');
    index.textContent = String(i + 1).padStart(2, '0');
    const name = document.createElement('span');
    name.className = 'file-name';
    name.textContent = name.title = file.name;
    const controls = document.createElement('div');
    controls.className = 'file-tools';
    for (const [kind,title,disabled,perform] of [
      ['up','위로 이동',i === 0,() => [files[i - 1],files[i]] = [files[i],files[i - 1]]],
      ['down','아래로 이동',i === files.length - 1,() => [files[i + 1],files[i]] = [files[i],files[i + 1]]],
      ['remove','PDF 제거',false,() => files.splice(i,1)],
    ]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.disabled = disabled;
      button.title = title;
      button.setAttribute('aria-label', file.name + ' ' + title);
      button.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + icons[kind] + '</svg>';
      button.onclick = () => {
        perform(); renderFiles();
        const row = [...el('files').children].find(element => element.children[1].title === file.name);
        (row?.querySelector('button:not(:disabled)') ?? el('add-files')).focus();
      };
      controls.append(button);
    }
    row.append(index,name,controls);
    return row;
  }));
}
function addFiles(selected) {
  if (busy) return;
  const rejected = [];
  for (const file of selected) {
    if (!/\.pdf$/i.test(file.name) || !file.size || files.length >= 20 ||
        files.reduce((sum, current) => sum + current.size, file.size) > maxPdf) {
      rejected.push(file.name);
    } else if (!files.some(current => current.name === file.name && current.size === file.size && current.lastModified === file.lastModified)) {
      files.push(file);
    }
  }
  showError(rejected.length ? '등록하지 못한 파일: ' + rejected.join(', ') + '\nPDF만 등록할 수 있습니다. 최대 20개, 합계 50MB까지 가능합니다.' : '');
  status(files.length ? '변환 준비됨' : '대기 중', 0);
  renderFiles();
}
el('add-files').onclick = () => el('pdf-input').click();
el('pdf-input').onchange = event => { addFiles(event.target.files); event.target.value = ''; };
el('clear-files').onclick = () => { files = []; showError(); renderFiles(); status('대기 중', 0); };
for (const type of ['dragover','dragleave','drop']) {
  el('drop').addEventListener(type, event => {
    event.preventDefault();
    el('drop').classList.toggle('active', type === 'dragover' && !busy);
    if (type === 'drop') addFiles(event.dataTransfer.files);
  });
}
el('choose-template').onclick = () => el('template-input').click();
el('template-input').onchange = ({target}) => {
  const file = target.files[0];
  if (file && (/\.zip$/i.test(file.name) && file.size <= 2_000_000)) {
    template = file;
    el('template-name').textContent = file.name;
    showError();
  } else if (file) showError('2MB 이하의 웹용 엑셀 양식 ZIP을 선택해 주세요.');
  target.value = '';
};

function options() {
  const {base, applied, ...payload} = factorInputs();
  const projectArea = readNumber('project_area', '사업면적', {empty:true});
  const optional = Boolean(input('optional').value);
  const cost = optional ? readNumber('construction_cost', '공사비', {empty:true}) : null;
  for (const name of ['service_name','project_location','base_year','client_name','project_period']) {
    const value = input(name).value.trim();
    if (value.startsWith('=')) throw new Error('사업 정보에는 엑셀 산식을 넣을 수 없습니다.');
    payload[name] = value || null;
  }
  if (payload.base_year && !/^\d{4}$/.test(payload.base_year)) throw new Error('기준년도는 숫자 4자리로 입력해 주세요.');
  const output = input('output').value.trim().replace(/\.xlsx$/i, '').trim();
  if (!output || output.startsWith('=') || /[<>:"/\\|?*\u0000-\u001f]/.test(output) ||
      output.endsWith('.') || /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(output)) {
    throw new Error('저장명칭에 사용할 수 없는 이름 또는 문자가 있습니다.');
  }
  return {
    ...payload, output: output + '.xlsx', optional,
    area_text: numberFormat.format(payload.area) + '㎡', base_area_text: numberFormat.format(payload.base_area) + '㎡',
    project_area: projectArea === null ? null : numberFormat.format(projectArea),
    construction_cost: cost === null ? null : String(cost),
    labor_rate_year: Number(input('labor_year').value),
    labor_rates: labels.map((name, i) => readNumber('rate' + i, name)),
  };
}
function running(value) {
  busy = value;
  el('inputs').disabled = value;
  el('convert').disabled = value;
  el('cancel').hidden = !value;
  if (!value) clearInterval(timer);
}
el('cancel').onclick = () => {
  worker?.terminate(); worker = undefined;
  running(false); status('변환 취소됨',0); el('convert').focus();
};
form.onsubmit = ev => {
  ev.preventDefault();
  if (busy) return;
  showError();
  try {
    if (!files.length) throw new Error('변환할 PDF를 추가해 주세요.');
    if (!template) throw new Error('웹용 엑셀 양식 ZIP을 선택해 주세요.');
    const settings = options();
    const start = Date.now();
    el('elapsed').textContent = '00:00';
    running(true);
    status('변환 준비 중',0);
    timer = setInterval(() => {
      const elapsed = Math.floor((Date.now() - start) / 1000);
      el('elapsed').textContent = [Math.floor(elapsed / 60),elapsed % 60].map(n => String(n).padStart(2,'0')).join(':');
    },250);
    worker ??= new Worker(new URL('./worker.js',import.meta.url));
    worker.onerror = () => {
      worker.terminate(); worker = undefined;
      running(false); status('변환 실패',0); showError('브라우저에서 변환 엔진을 실행하지 못했습니다.');
    };
    worker.onmessage = ({data}) => {
      if (data.kind === 'progress') { status(data.message,data.percent); return; }
      running(false);
      if (data.kind === 'error') { status('변환 실패',0); showError(data.message); return; }
      if (resultURL) URL.revokeObjectURL(resultURL);
      resultURL = URL.createObjectURL(new Blob([data.bytes], {type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));
      el('download').href = resultURL;
      el('download').download = settings.output;
      el('result').textContent = settings.output;
      el('warnings').hidden = !data.warnings.length;
      el('warnings').open = false;
      el('warning-list').replaceChildren(...data.warnings.map(warning => {
        const li = document.createElement('li'); li.textContent = warning; return li;
      }));
      status('변환 완료',100);
      el('complete').showModal();
    };
    worker.postMessage({files, template, options:settings});
  } catch (error) {
    running(false); status('입력 확인 필요',0); showError(error.message);
  }
};
