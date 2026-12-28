import { loadManual, saveManual, deleteManual, loadTemplate, saveTemplate, deleteTemplate } from './manual-store.mjs?v=builtin1';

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
let manualURL, catalog, selected, cancelInspection, inspectionJob = 0;
let discipline = 'landscape', catalogPending = false, landscapeRevision, downloadCatalogURL;
const included = [];
const coefficientSettings = new Map();
const standards = {
  landscape: {name:'조경설계 표준품셈', pdf:'standard.pdf', data:'landscape-catalog.json'},
  national: {name:'국토계획 표준품셈', pdf:'national-standard.pdf', data:'national-catalog.json'},
};
const standardButtons = [...document.querySelectorAll('[data-standard]')];
const sharedCatalogs = new Map();
const catalogSearch = text => text.normalize('NFKC').replace(/[^a-z0-9가-힣]/gi, '').toLowerCase();
const entryKey = (kind, entry) => JSON.stringify([kind, entry.code ?? entry.chapter, entry.title]);

function catalogError(message = '') {
  el('catalog-error').textContent = message;
  el('catalog-error').hidden = !message;
}

function getWorker() {
  worker ??= new Worker(new URL('./worker.js?v=builtin1', import.meta.url));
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
  const list = el('catalog-list');
  const terms = el('catalog-query').value.split(/\s+/).map(catalogSearch).filter(Boolean);
  const entries = catalog.entries.filter(entry => {
    const text = catalogSearch([entry.code,entry.section,entry.title].join(' '));
    return terms.every(term => text.includes(term));
  });
  let chapter;
  const nodes = [];
  for (const entry of entries) {
    const key = entryKey(discipline, entry);
    if (discipline === 'national' && entry.chapter !== chapter) {
      chapter = entry.chapter;
      const heading = document.createElement('p');
      heading.className = 'catalog-chapter';
      const name = catalog.chapters?.[chapter];
      heading.textContent = '제' + chapter + '장' + (name ? ' ' + name : '');
      nodes.push(heading);
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('aria-pressed', String(entry === selected));
    for (const [tag, text] of [['span', entry.code ?? '제' + entry.chapter + '장'], ['span', entry.title], ['small', entry.toc + '쪽']]) {
      const cell = document.createElement(tag);
      cell.textContent = text;
      button.append(cell);
    }
    button.onclick = () => selectPreview(entry);
    const check = document.createElement('input');
    check.type = 'checkbox';
    check.setAttribute('aria-label', entry.title + ' 엑셀에 포함');
    check.checked = included.some(item => item.key === key);
    check.disabled = Boolean(entry.reviewOnly);
    const label = document.createElement('label');
    label.className = 'catalog-include';
    label.title = entry.reviewOnly ?? '엑셀에 포함';
    label.append(check);
    const row = document.createElement('div');
    row.className = 'catalog-option';
    row.dataset.catalogKey = key;
    row.append(label, button);
    check.onchange = () => {
      const index = included.findIndex(item => item.key === key);
      if (check.checked && index < 0) {
        included.push({key, kind:discipline, entry});
        selectPreview(entry);
      } else if (!check.checked && index >= 0) {
        included.splice(index, 1);
      }
      renderIncluded();
    };
    nodes.push(row);
  }
  list.replaceChildren(...nodes);
  el('catalog-empty').hidden = entries.length > 0;
}

function selectPreview(entry) {
  selected = entry;
  el('manual-mode').open = false;
  const key = entryKey(discipline, entry);
  for (const row of el('catalog-list').querySelectorAll('.catalog-option')) {
    row.querySelector('button').setAttribute('aria-pressed', String(row.dataset.catalogKey === key));
  }
  showPreview();
}

async function previewIncluded(item) {
  if (busy || catalogPending) return;
  if (item.kind !== discipline) await loadCatalog(item.kind);
  if (item.kind === discipline) selectPreview(item.entry);
}

function showPreview() {
  if (!selected) return;
  const {title, rows, pages} = selected;
  el('preview-title').textContent = title + ' 기준인원수';
  el('preview-meta').textContent = 'PDF ' + pages.join('·') + '쪽' + (rows.length ? ' · 업무항목 ' + rows.length + '행' : '');
  el('view-pages').href = manualURL + '#page=' + pages[0];
  el('view-pages').hidden = false;
  el('view-pages').textContent = rows.length ? '원본 표 보기' : '원본 쪽 보기';
  el('basis-table').hidden = !rows.length;
  const corrections = rows.some(row => row.adjustments?.length);
  el('adjustment-heading').hidden = !corrections;
  el('preview-rows').replaceChildren(...rows.map(row => {
    const tr = document.createElement('tr');
    tr.classList.toggle('group',row.group || !row.values.length);
    const values = Array.from({length:5}, (_, i) => {
      if (i === 0 && row.alternative != null) return '(' + row.values[row.alternative] + ')';
      return (row.referenceValues ?? row.values)[i] ?? '';
    });
    const cells = [row.label, row.unit, ...values, row.values.length ? row.factor : ''];
    if (corrections) cells.push(row.adjustments?.join(' · ') ?? '');
    for (const value of cells) {
      const td = document.createElement('td');
      td.textContent = value;
      tr.append(td);
    }
    return tr;
  }));
  el('preview-rows').closest('.table-view').scrollTop = 0;
  const notes = selected.notes ?? [];
  el('basis-notes').hidden = !notes.length;
  el('basis-notes').open = false;
  el('basis-note-list').replaceChildren(...notes.map(note => {
    const line = document.createElement('li');
    line.textContent = note;
    return line;
  }));
  renderCoefficients();
}

function setManual(key, result, file) {
  if (manualURL?.startsWith('blob:')) URL.revokeObjectURL(manualURL);
  if (downloadCatalogURL) URL.revokeObjectURL(downloadCatalogURL);
  const changed = key !== discipline;
  discipline = key;
  const source = standards[key];
  const local = Boolean(file);
  catalog = result;
  manualURL = local ? URL.createObjectURL(file) : new URL(source.pdf, import.meta.url).href;
  const national = key === 'national';
  for (const button of standardButtons) button.setAttribute('aria-pressed', String(button.dataset.standard === key));
  el('choose-manual').hidden = national;
  el('publish-manual').hidden = national;
  el('catalog-search').hidden = !national;
  el('catalog-list').classList.toggle('national',national);
  if (changed) {
    el('catalog-query').value = '';
    el('manual-mode').open = false;
  }
  el('view-manual').href = manualURL;
  el('reset-manual').hidden = !local;
  el('download-manual').hidden = !local;
  el('download-catalog').hidden = !local || !result.pdfHash;
  if (local) el('download-manual').href = manualURL;
  else el('download-manual').removeAttribute('href');
  if (local && result.pdfHash) {
    downloadCatalogURL = URL.createObjectURL(new Blob([JSON.stringify(result)], {type:'application/json'}));
    el('download-catalog').href = downloadCatalogURL;
  } else {
    downloadCatalogURL = undefined;
    el('download-catalog').removeAttribute('href');
  }
  el('manual-name').textContent = local ? file.name : [result.published,source.name].filter(Boolean).join(' ');
  el('manual-meta').textContent = (local ? '이 브라우저에 적용 · ' : '공용 원본 · ') + result.pageCount + '쪽';
  const entries = new Map(result.entries.map(entry => [entryKey(key, entry), entry]));
  for (let i = included.length - 1; i >= 0; i--) {
    const item = included[i];
    if (item.kind !== key) continue;
    const updated = entries.get(item.key);
    if (updated && !updated.reviewOnly) item.entry = updated;
    else included.splice(i, 1);
  }
  selected = (!changed && selected && entries.get(entryKey(key, selected))) || result.entries[0];
  showCatalog();
  showPreview();
  renderIncluded();
  el('catalog-list').scrollTop = 0;
}

async function sharedCatalog(key) {
  if (!sharedCatalogs.has(key)) {
    const response = await fetch(new URL(standards[key].data, import.meta.url), {cache:'no-cache'});
    if (!response.ok) throw new Error('공용 품셈 목차를 읽지 못했습니다. 연결을 확인하고 다시 시도해 주세요.');
    const result = await response.json();
    if (!result.entries?.length) throw new Error('공용 품셈 목차에 표시할 항목이 없습니다.');
    sharedCatalogs.set(key, result);
  }
  return sharedCatalogs.get(key);
}

async function inspectManual(file) {
  if (busy) return;
  const job = ++inspectionJob;
  const savedMeta = el('manual-meta').textContent;
  running(true);
  status('품셈 원본 확인 중',0);
  catalogError();
  try {
    const result = await inspectFile({kind:'catalog', manual:file}, (message, percent) => {
      el('manual-meta').textContent = message;
      status(message, percent);
    });
    if (job !== inspectionJob) return;
    cancelInspection = undefined;
    let persistenceError = '';
    try {
      running(true,false);
      await saveManual({file,result});
    } catch {
      persistenceError = '이 브라우저에 변경사항을 저장하지 못했습니다. 새로고침하면 이전 원본으로 돌아올 수 있습니다.';
    }
    landscapeRevision = {file,result};
    setManual('landscape',result,file);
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
  inspectManual(file);
};

async function loadCatalog(key, reset = false) {
  if (busy || catalogPending) return;
  catalogPending = true;
  updateAvailability();
  catalogError();
  try {
    if (key === 'landscape' && landscapeRevision && !reset) {
      setManual(key,landscapeRevision.result,landscapeRevision.file);
    } else {
      const result = await sharedCatalog(key);
      if (reset) {
        await deleteManual();
        landscapeRevision = undefined;
      }
      setManual(key,result);
    }
    status('변환 준비됨',0);
  } catch (error) {
    catalogError(error.message);
    if (!selected) el('preview-meta').textContent = '품셈 목차를 읽지 못했습니다.';
  } finally {
    catalogPending = false;
    updateAvailability();
  }
}

for (const button of standardButtons) button.onclick = () => {
  if (button.dataset.standard !== discipline || !catalog) loadCatalog(button.dataset.standard);
};
el('reset-manual').onclick = () => loadCatalog('landscape',true);
el('catalog-query').oninput = showCatalog;

async function initCatalog() {
  const saved = await loadManual().catch(() => null);
  if (saved?.file && saved.result?.entries?.length) landscapeRevision = saved;
  await loadCatalog('landscape');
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

function nationalSelection() {
  return discipline === 'national' && !el('manual-mode').open ? selected : null;
}

function updateFactorMode() {
  const national = Boolean(nationalSelection());
  const includesLandscape = included.some(item => item.kind === 'landscape');
  const landscape = includesLandscape || (!national && (!included.length || el('manual-mode').open));
  el('workload-factors').hidden = !landscape && !national;
  el('landscape-factors').hidden = el('landscape-factors').disabled = !landscape;
  el('landscape-factor-title').hidden = !national;
  el('national-factors').hidden = el('national-factors').disabled = !national;
  el('catalog-order').hidden = el('manual-mode').open;
  updateAvailability();
}

function renderCoefficients() {
  const entry = discipline === 'national' ? selected : null;
  const key = entry && entryKey(discipline, entry);
  const settings = coefficientSettings.get(key) ?? {values:{}, useAlternative:false};
  el('national-factor-title').textContent = entry?.title ?? '';
  el('coefficient-inputs').replaceChildren(...(entry?.reviewOnly ? [] : entry?.factors ?? []).map(({symbol,label,default:value}) => {
    const field = document.createElement('label');
    field.textContent = label + ' ' + symbol;
    const control = document.createElement('input');
    control.inputMode = 'decimal';
    control.dataset.coefficient = symbol;
    control.value = settings.values[symbol] ?? value ?? '';
    control.oninput = () => {
      settings.values[symbol] = control.value;
      coefficientSettings.set(key, settings);
      control.removeAttribute('aria-invalid');
    };
    field.append(control);
    return field;
  }));
  el('coefficient-links').replaceChildren(...(entry?.factorPages ?? []).map(page => {
    const link = document.createElement('a');
    link.className = 'button quiet';
    link.target = '_blank';
    link.rel = 'noopener';
    link.href = manualURL + '#page=' + page;
    link.textContent = '계수 기준 ' + page + '쪽';
    return link;
  }));
  el('coefficient-help').textContent = entry?.reviewOnly ??
    '원본 기준에 따라 적용값을 입력합니다. 업무별 예외는 엑셀의 국토 적용계수 시트에서 조정합니다.';
  el('alternate-grade').hidden = entry?.reviewOnly || !entry?.rows.some(row => row.alternative != null);
  el('use-alternate').checked = settings.useAlternative;
  el('use-alternate').onchange = event => {
    settings.useAlternative = event.target.checked;
    coefficientSettings.set(key, settings);
  };
  updateFactorMode();
}

function nationalSection(item) {
  const coefficients = {};
  const settings = coefficientSettings.get(item.key);
  for (const {symbol, default:defaultValue} of item.entry.factors) {
    const text = String(settings?.values[symbol] ?? defaultValue ?? '').trim();
    const value = Number(text);
    if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(text) || !Number.isFinite(value)) {
      const error = new Error(item.entry.title + '의 ' + symbol + ' 계수 적용값을 확인해 주세요.');
      error.item = item;
      error.symbol = symbol;
      throw error;
    }
    coefficients[symbol] = value;
  }
  return {...item.entry, kind:'national', coefficients, useAlternative:Boolean(settings?.useAlternative)};
}

el('manual-mode').addEventListener('toggle',updateFactorMode);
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
function orderTools(name, index, length, removeTitle, change) {
  const controls = document.createElement('div');
  controls.className = 'file-tools';
  for (const [kind, title, offset, disabled] of [
    ['up', '위로 이동', -1, index === 0],
    ['down', '아래로 이동', 1, index === length - 1],
    ['remove', removeTitle, 0, false],
  ]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.disabled = disabled;
    button.title = title;
    button.setAttribute('aria-label', name + ' ' + title);
    button.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + icons[kind] + '</svg>';
    button.onclick = () => change(offset);
    controls.append(button);
  }
  return controls;
}

function renderIncluded() {
  const list = el('included-list');
  el('included-count').textContent = included.length;
  el('clear-included').disabled = !included.length;
  el('included-empty').hidden = Boolean(included.length);
  list.replaceChildren(...included.map((item,i) => {
    const row = document.createElement('li');
    const index = document.createElement('span');
    index.textContent = String(i + 1).padStart(2, '0');
    const name = document.createElement('button');
    name.type = 'button';
    name.className = 'included-name quiet';
    name.textContent = item.entry.title;
    name.onclick = () => previewIncluded(item);
    const controls = orderTools(item.entry.title, i, included.length, '목록에서 제외', offset => {
      if (offset) [included[i], included[i + offset]] = [included[i + offset], included[i]];
      else included.splice(i, 1);
      renderIncluded();
      const next = list.children[Math.min(i + offset, included.length - 1)];
      (next?.querySelector('.included-name') ?? el('catalog-heading')).focus();
    });
    row.append(index,name,controls);
    return row;
  }));
  const checked = new Set(included.map(item => item.key));
  for (const row of el('catalog-list').querySelectorAll('.catalog-option')) {
    row.querySelector('input').checked = checked.has(row.dataset.catalogKey);
  }
  updateFactorMode();
}

el('clear-included').onclick = () => {
  included.length = 0;
  renderIncluded();
  el('catalog-heading').focus();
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
    const controls = orderTools(file.name, i, files.length, 'PDF 제거', offset => {
      if (offset) [files[i], files[i + offset]] = [files[i + offset], files[i]];
      else files.splice(i,1);
      renderFiles();
      const next = el('files').children[Math.min(i + offset, files.length - 1)];
      (next?.querySelector('button:not(:disabled)') ?? el('add-files')).focus();
    });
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
  el('choose-template').textContent = file ? '양식 ZIP 변경' : '양식 ZIP 선택';
  el('reset-template').hidden = !file;
  el('template-name').textContent = file?.name ?? 'v1.3.0 회사 양식 내장';
  el('template-storage').textContent = !file ? '' : saved
    ? '이 브라우저에 저장됨'
    : '양식을 저장하지 못했습니다. 현재 탭에서 사용할 수 있습니다.';
  el('template-storage').hidden = !file;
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
    status('변환 준비됨', 0);
  } finally {
    if (job === inspectionJob) {
      cancelInspection = undefined;
      running(false);
    }
  }
};
el('reset-template').onclick = async () => {
  running(true, false);
  try {
    await deleteTemplate();
    setTemplate();
    templateError();
    el('template-settings').open = false;
    el('template-settings').querySelector('summary').focus();
    status('변환 준비됨', 0);
  } catch {
    templateError('저장된 양식을 해제하지 못했습니다. 다시 시도해 주세요.');
  } finally {
    running(false);
  }
};

function options(national) {
  const projectArea = readNumber('project_area', '사업면적', {empty:true});
  const {base, applied, ...payload} = national ? {area:projectArea} : factorInputs();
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
    area_text: payload.area === null ? null : numberFormat.format(payload.area) + '㎡',
    base_area_text: national ? null : numberFormat.format(payload.base_area) + '㎡',
    project_area: projectArea === null ? null : numberFormat.format(projectArea),
    construction_cost: cost === null ? null : String(cost),
    labor_rate_year: Number(input('labor_year').value),
    labor_rates: labels.map((name, i) => readNumber('rate' + i, name)),
  };
}

function updateAvailability() {
  el('convert').disabled = busy || initializing || catalogPending;
  for (const button of standardButtons) button.disabled = busy || initializing || catalogPending;
  el('choose-manual').disabled = initializing || catalogPending;
  el('reset-manual').disabled = catalogPending;
}

function running(value, cancelable = true) {
  busy = value;
  el('inputs').disabled = value;
  updateAvailability();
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
form.onsubmit = async ev => {
  ev.preventDefault();
  if (busy || initializing || catalogPending) return;
  showError();
  try {
    const useFiles = el('manual-mode').open;
    if (useFiles && !files.length) throw new Error('변환할 PDF를 추가해 주세요.');
    if (!useFiles && !included.length) {
      el('catalog-heading').focus();
      throw new Error('품셈 목차에서 엑셀에 포함할 항목을 체크해 주세요.');
    }
    const sections = useFiles ? [] : included.map(item => item.kind === 'national'
      ? nationalSection(item)
      : {title:item.entry.title, pages:item.entry.pages, source:item.entry.source});
    const nationalOnly = sections.length > 0 && sections.every(section => section.kind === 'national');
    const settings = options(nationalOnly);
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
    const source = sections.some(section => section.kind !== 'national' && !section.source) ? landscapeRevision?.file : null;
    worker.postMessage({files:useFiles ? files : [], template, options:settings, sections, manual:source});
  } catch (error) {
    running(false); status('입력 확인 필요',0);
    if (error.item) {
      await previewIncluded(error.item);
      const field = el('coefficient-inputs').querySelector(`[data-coefficient="${error.symbol}"]`);
      field?.setAttribute('aria-invalid','true');
      field?.focus();
    }
    showError(error.message);
  }
};
updateAvailability();
Promise.all([initTemplate(), initCatalog()]).then(() => {
  initializing = false;
  el('choose-template').disabled = false;
  updateAvailability();
});
