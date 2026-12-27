import { loadManual, saveManual, deleteManual, loadTemplate, saveTemplate } from './manual-store.mjs?v=template1';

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
let initializing = true;
let manual, manualURL, catalog, selected, cancelInspection, inspectionJob = 0;
const sharedManualURL = new URL('./standard.pdf', import.meta.url);

function catalogError(message = '') {
  el('catalog-error').textContent = message;
  el('catalog-error').hidden = !message;
}

function getWorker() {
  worker ??= new Worker(new URL('./worker.js?v=template1', import.meta.url));
  return worker;
}

function inspectFile(request, progress) {
  const engine = getWorker();
  return new Promise((resolve, reject) => {
    cancelInspection = () => reject(new Error('파일 검사 취소'));
    engine.onerror = () => reject(new Error('변환 엔진을 실행하지 못했습니다.'));
    engine.onmessage = ({data}) => {
      if (data.kind === 'progress') progress?.(data.message, data.percent);
      else if (data.kind === request.kind) resolve(data.result);
      else if (data.kind === 'error') reject(new Error(data.message));
    };
    engine.postMessage(request);
  });
}

function showCatalog() {
  el('catalog-list').replaceChildren(...catalog.entries.map(entry => {
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('aria-pressed', String(entry === selected));
    for (const [tag, text] of [['span', '제' + entry.chapter + '장'], ['span', entry.title], ['small', entry.toc + '쪽']]) {
      const cell = document.createElement(tag);
      cell.textContent = text;
      button.append(cell);
    }
    button.onclick = () => {
      selected = entry;
      el('manual-mode').open = false;
      for (const item of el('catalog-list').children) item.setAttribute('aria-pressed', String(item === button));
      showPreview();
    };
    return button;
  }));
  showPreview();
}

function showPreview() {
  if (!selected) return;
  const {title, rows, pages} = selected;
  el('preview-title').textContent = title + ' 기준인원수';
  el('preview-meta').textContent = 'PDF ' + (pages.length === 1 ? pages[0] : pages.join('·')) + '쪽 · 업무항목 ' + rows.length + '행';
  el('view-pages').href = manualURL + '#page=' + pages[0];
  el('view-pages').hidden = false;
  el('preview-rows').replaceChildren(...rows.map(row => {
    const tr = document.createElement('tr');
    tr.classList.toggle('group',row.group || !row.values.length);
    const values = Array.from({length:5}, (_, i) => row.values[i] ?? '');
    for (const value of [row.label, row.unit, ...values, row.values.length ? row.factor : '']) {
      const td = document.createElement('td');
      td.textContent = value;
      tr.append(td);
    }
    return tr;
  }));
  el('preview-rows').closest('.table-view').scrollTop = 0;
}

function setManual(file, result, local) {
  if (manualURL?.startsWith('blob:')) URL.revokeObjectURL(manualURL);
  manual = file;
  catalog = result;
  manualURL = local ? URL.createObjectURL(file) : sharedManualURL.href;
  el('view-manual').href = manualURL;
  el('reset-manual').hidden = !local;
  el('download-manual').hidden = !local;
  if (local) el('download-manual').href = manualURL;
  else el('download-manual').removeAttribute('href');
  el('manual-name').textContent = local ? file.name : (result.published ? result.published + ' 조경설계 표준품셈' : '조경설계 표준품셈');
  el('manual-meta').textContent = (local ? '이 브라우저에 적용 · ' : '공용 원본 · ') + result.pageCount + '쪽';
  selected = result.entries.find(entry => entry.title === selected?.title) ?? result.entries[0];
  showCatalog();
}

async function sharedManual() {
  const response = await fetch(sharedManualURL, {cache:'no-cache'});
  if (!response.ok) throw new Error('공용 품셈 원본을 읽지 못했습니다.');
  return new File([await response.blob()], '조경설계 표준품셈.pdf', {type:'application/pdf'});
}

async function inspectManual(filePromise, mode) {
  if (busy) return;
  const job = ++inspectionJob;
  const savedMeta = el('manual-meta').textContent;
  running(true);
  status('품셈 원본 확인 중',0);
  catalogError();
  try {
    const file = await filePromise();
    if (job !== inspectionJob) return;
    const result = await inspectFile({kind:'catalog', manual:file}, (message, percent) => {
      el('manual-meta').textContent = message;
      status(message, percent);
    });
    if (job !== inspectionJob) return;
    cancelInspection = undefined;
    let persistenceError = '';
    try {
      if (mode === 'local') await saveManual({file,result});
      if (mode === 'reset') await deleteManual();
    } catch {
      persistenceError = '이 브라우저에 변경사항을 저장하지 못했습니다. 새로고침하면 이전 원본으로 돌아올 수 있습니다.';
    }
    setManual(file,result,mode === 'local');
    catalogError(persistenceError);
    status('변환 준비됨',0);
  } catch (error) {
    if (job !== inspectionJob) return;
    el('manual-meta').textContent = savedMeta;
    catalogError(error.message);
    if (!selected) el('preview-meta').textContent = '선택된 품셈 항목 없음';
    status('원본 확인 필요',0);
  } finally {
    if (job === inspectionJob) { cancelInspection = undefined; running(false); }
  }
}

el('choose-manual').onclick = () => el('manual-input').click();
el('manual-input').onchange = ({target}) => {
  const file = target.files[0];
  target.value = '';
  if (!file) return;
  if (!/\.pdf$/i.test(file.name) || !file.size || file.size > maxPdf) {
    catalogError('50MB 이하의 조경설계 표준품셈 전체 PDF를 선택해 주세요.');
    return;
  }
  inspectManual(() => file,'local');
};
el('reset-manual').onclick = () => inspectManual(sharedManual,'reset');

async function initCatalog() {
  const job = inspectionJob;
  const saved = await loadManual().catch(() => null);
  if (job !== inspectionJob) return;
  if (saved?.file && saved.result?.entries?.length) {
    setManual(saved.file,saved.result,true);
    return;
  }
  await inspectManual(sharedManual,'shared');
}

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
function isTemplate(file) {
  return file instanceof File && /\.zip$/i.test(file.name) && file.size > 0 && file.size <= 2_000_000;
}

function setTemplate(file, saved) {
  template = file;
  el('choose-template').textContent = '양식 ZIP 변경';
  el('template-name').textContent = file.name;
  el('template-storage').textContent = saved
    ? '이 브라우저에 저장됨'
    : '양식을 저장하지 못했습니다. 현재 탭에서 사용할 수 있습니다.';
  el('template-storage').hidden = false;
}

function templateError(message = '') {
  el('template-error').textContent = message;
  el('template-error').hidden = !message;
}

async function initTemplate() {
  const saved = await loadTemplate().catch(() => null);
  if (isTemplate(saved)) setTemplate(saved, true);
}

el('choose-template').onclick = () => el('template-input').click();
el('template-input').onchange = async ({target}) => {
  const file = target.files[0];
  target.value = '';
  if (!file || busy || el('choose-template').disabled) return;
  if (!isTemplate(file)) {
    templateError('2MB 이하의 웹용 엑셀 양식 ZIP을 선택해 주세요.');
    return;
  }
  const job = ++inspectionJob;
  templateError();
  running(true);
  status('엑셀 양식 확인 중', 0);
  try {
    await inspectFile({kind:'template', template:file});
    if (job !== inspectionJob) return;
    cancelInspection = undefined;
    running(true, false);
    const saved = await saveTemplate(file).then(() => true, () => false);
    setTemplate(file, saved);
    showError();
    status('변환 준비됨', 0);
  } catch (error) {
    if (job !== inspectionJob) return;
    templateError(error.message);
    status(template ? '변환 준비됨' : '양식 선택 필요', 0);
  } finally {
    if (job === inspectionJob) {
      cancelInspection = undefined;
      running(false);
    }
  }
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
function running(value, cancelable = true) {
  busy = value;
  el('inputs').disabled = value;
  el('convert').disabled = value || initializing;
  el('cancel').hidden = !value || !cancelable;
  if (!value) clearInterval(timer);
}
el('cancel').onclick = () => {
  inspectionJob++;
  cancelInspection?.();
  cancelInspection = undefined;
  worker?.terminate(); worker = undefined;
  el('manual-meta').textContent = catalog ? (manualURL.startsWith('blob:') ? '이 브라우저에 적용 · ' : '공용 원본 · ') + catalog.pageCount + '쪽' : '';
  if (!selected) el('preview-meta').textContent = '선택된 품셈 항목 없음';
  running(false); status('변환 취소됨',0); el('convert').focus();
};
form.onsubmit = ev => {
  ev.preventDefault();
  if (busy || initializing) return;
  showError();
  try {
    const useFiles = el('manual-mode').open;
    if (useFiles && !files.length) throw new Error('변환할 PDF를 추가해 주세요.');
    if (!useFiles && !selected) throw new Error('품셈 목차에서 변환할 항목을 선택해 주세요.');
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
    getWorker();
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
    const sections = useFiles ? [] : [{title:selected.title, pages:selected.pages}];
    worker.postMessage({files:useFiles ? files : [], template, options:settings, sections, manual:useFiles ? null : manual});
  } catch (error) {
    running(false); status('입력 확인 필요',0); showError(error.message);
  }
};
Promise.all([initTemplate(), initCatalog()]).then(() => {
  initializing = false;
  el('choose-template').disabled = false;
  el('convert').disabled = busy;
});
