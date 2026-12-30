import { loadManual, saveManual, deleteManual, loadTemplate, saveTemplate, deleteTemplate } from './manual-store.mjs?v=fields1';
import { siteTypes, bfDifficulty, numeric, designAreaFactor, bfAreaFactor, appliedWorkload } from './workload-rules.mjs?v=fields1';
import { nationalPlan, nationalWorksheet } from './national-workload.mjs?v=national1';
import laborCatalog from './labor-rates.json' with {type:'json'};
import { setupIndemnityEditor } from './indemnity.mjs?v=fee-preview1';
import { roadFee, netServiceAmount, indemnityPreview } from './fee-preview.mjs?v=fee-preview1';
import { fields, standards } from './standards.mjs?v=factors1';
import { quantityPlan } from './quantity-workload.mjs?v=factors1';
import { disasterFactors, disasterHash } from './disaster-workload.mjs?v=factors1';
import { trafficFactors, trafficHash } from './traffic-workload.mjs?v=factors1';
import { surveyLabor, surveyNotices } from './survey-labor.mjs?v=factors1';
import { environmentPlan } from './environment-workload.mjs?v=fields2';

const el = id => document.getElementById(id);
const form = el('workspace');
const input = name => form.elements.namedItem(name);
const rates = {...laborCatalog.years};
let checkingRates = false;
let feePreviewQueued = false;
const labels = ['기술사','특급기술자','고급기술자','중급기술자','초급기술자','고급숙련','중급숙련','초급숙련'];
const laborLabels = {construction:'건설',environment:'환경',survey:'측량'};
const laborYear = {
  construction:rates['2027'] ? '2027' : Object.keys(rates).sort().at(-1),
  environment:rates['2027'] ? '2027' : Object.keys(rates).sort().at(-1),
  survey:Object.keys(surveyLabor).sort().at(-1),
};
const laborEdits = new Map();
const numberFormat = new Intl.NumberFormat('ko-KR', {maximumFractionDigits: 10});
const maxPdf = 50 * 1024 * 1024;
let template, worker, timer, resultURL, busy = false;
let initializing = true;
let manualURL, catalog, selected, cancelInspection, inspectionJob = 0;
let discipline = 'landscape', catalogPending = false, referenceManifest;
let sourceDiscipline = 'landscape', sourcePending = false, sourceManualURL, downloadCatalogURL, sourceState;
const included = [];
const coefficientSettings = new Map();
const revisions = new Map();
const catalogHashes = new Map();
const linkedCatalogs = new WeakMap();
const standardControls = ['catalog-field','catalog-document','source-field','source-document'].map(el);
const sharedCatalogs = new Map();
const catalogSearch = text => text.normalize('NFKC').replace(/[^a-z0-9가-힣]/gi, '').toLowerCase();
const entryKey = (kind, entry) => JSON.stringify([kind, entry.code ?? entry.chapter, entry.title]);

function catalogError(message = '') {
  el('catalog-error').textContent = message;
  el('catalog-error').hidden = !message;
}
function contentsError(message = '') {
  el('contents-error').textContent = message;
  el('contents-error').hidden = !message;
}

function getWorker() {
  worker ??= new Worker(new URL('./worker.js?v=company-estimate1', import.meta.url));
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
    const text = catalogSearch([entry.code ?? '제' + entry.chapter + '장',entry.section,entry.title].join(' '));
    return terms.every(term => text.includes(term));
  });
  let chapter;
  const nodes = [];
  for (const entry of entries) {
    const key = entryKey(discipline, entry);
    if (catalog.chapters && entry.chapter !== chapter) {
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
    for (const [tag, text] of [['span', entry.code ?? '제' + entry.chapter + '장'], ['span', entry.title], ['small', Number.isFinite(entry.toc) ? entry.toc + '쪽' : '']]) {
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
  if (!selected) {
    el('preview-title').textContent = standards[discipline].name;
    el('preview-meta').textContent = '품셈 원본에서 해당 공표판 전체 PDF를 등록해 주세요.';
    for (const id of ['basis-table','quantity-table','workload-summary','basis-notes','view-pages']) el(id).hidden = true;
    renderCoefficients();
    return;
  }
  const {title, rows, pages} = selected;
  el('preview-title').textContent = title + (selected.resources ? ' 수량 산출' : ' 기준인원수');
  el('preview-meta').textContent = (pages.length ? 'PDF ' + pages.join('·') + '쪽' : selected.code + ' 소요인력 기준') +
    (rows.length ? ' · 업무항목 ' + rows.length + '행' : '');
  el('view-pages').href = manualURL + (pages.length ? '#page=' + pages[0] : '');
  el('view-pages').hidden = false;
  el('view-pages').textContent = rows.length ? '원본 표 보기' : '원본 보기';
  el('basis-table').hidden = !rows.length;
  el('quantity-table').hidden = !selected.resources;
  const corrections = rows.some(row => row.adjustments?.length);
  el('adjustment-heading').hidden = !corrections;
  const showWorkload = Boolean(rows.length && selected.factors && !selected.reviewOnly);
  for (const id of ['applied-heading','workload-footer','workload-summary']) {
    el(id).hidden = !showWorkload;
  }
  const preview = el('basis-table');
  preview.classList.toggle('has-workload',showWorkload);
  for (const heading of preview.querySelectorAll('.applied-column')) heading.hidden = !showWorkload;
  el('workload-spacer').colSpan = corrections ? 8 : 7;
  el('preview-rows').replaceChildren(...rows.map(row => {
    const tr = document.createElement('tr');
    tr.classList.toggle('group',row.group || !row.values.length);
    const values = Array.from({length:5}, (_, i) => {
      if (i === 0 && row.alternative != null) return '(' + row.values[row.alternative] + ')';
      return (row.referenceValues ?? row.values)[i] ?? '';
    });
    const cells = [row.label, row.unit, ...values, row.values.length ? row.factor : ''];
    if (corrections) cells.push(row.adjustments?.join(' · ') ?? '');
    for (const [index,value] of cells.entries()) {
      const cell = document.createElement(index ? 'td' : 'th');
      if (!index) cell.scope = 'row';
      cell.textContent = value;
      tr.append(cell);
    }
    if (showWorkload) {
      for (let i = 0; i < 6; i++) {
        const cell = tr.insertCell();
        cell.className = 'applied-value';
        if (!i) cell.classList.add('applied-start');
      }
    }
    return tr;
  }));
  el('preview-rows').closest('.table-view').scrollTop = 0;
  const notes = selected.notes ?? selected.source?.notes ?? [];
  el('basis-notes').hidden = !notes.length;
  el('basis-notes').open = false;
  el('basis-note-list').replaceChildren(...notes.map(note => {
    const line = document.createElement('li');
    line.textContent = note;
    return line;
  }));
  renderCoefficients();
}

function manualMeta({result,file}) {
  if (result.awaitingFile) return '공표판 전체 PDF 등록 필요';
  return (file ? '이 브라우저에 적용 · ' : '공용 원본 · ') + (result.pageCount ? result.pageCount + '쪽' : 'HWPX');
}

function setSourceStandard(key, state) {
  if (sourceManualURL?.startsWith('blob:')) URL.revokeObjectURL(sourceManualURL);
  if (downloadCatalogURL) URL.revokeObjectURL(downloadCatalogURL);
  sourceDiscipline = key;
  sourceState = state;
  const {file,result} = state;
  const source = standards[key];
  const local = Boolean(file);
  sourceManualURL = local ? URL.createObjectURL(file)
    : new URL(result.awaitingFile ? source.notice : source.pdf,import.meta.url).href;
  updateStandardControls('source',key);
  el('view-manual').href = sourceManualURL;
  el('view-manual').hidden = Boolean(result.awaitingFile);
  el('manual-input').accept = (source.formats ?? ['pdf']).map(ext=>'.'+ext).join(',');
  el('reset-manual').hidden = !local;
  el('restore-manual').hidden = !state.previous?.file;
  el('manual-notice').hidden = !source.notice && !source.original;
  if (source.notice || source.original) el('manual-notice').href = source.notice ?? source.original;
  el('reanalyze-manual').hidden = !local || result.schema === 2;
  el('download-manual').hidden = !local;
  el('download-catalog').hidden = !local || result.schema !== 2;
  if (local) el('download-manual').href = sourceManualURL;
  else el('download-manual').removeAttribute('href');
  el('download-manual').download = local && file.name.toLowerCase().endsWith('.hwpx')
    ? source.pdf.replace(/\.pdf$/i,'.hwpx') : source.pdf;
  el('download-catalog').download = source.data;
  if (local && result.pdfHash) {
    downloadCatalogURL = URL.createObjectURL(new Blob([JSON.stringify(result)], {type:'application/json'}));
    el('download-catalog').href = downloadCatalogURL;
  } else {
    downloadCatalogURL = undefined;
    el('download-catalog').removeAttribute('href');
  }
  el('manual-name').textContent = local ? file.name : [result.published,source.name].filter(Boolean).join(' ');
  el('manual-meta').textContent = manualMeta(state);
  el('manual-publish-guide').textContent = '검증한 ' + source.name +
    ' 원본과 목차 데이터를 함께 교체합니다. 저장소 쓰기 권한이 필요합니다.';
}

function updateStandardControls(panel,key) {
  const {field} = standards[key];
  const documents = fields[field].documents;
  el(panel+'-field').value = field;
  const document = el(panel+'-document');
  document.hidden = documents.length < 2;
  document.replaceChildren(...documents.map(id=>new Option(standards[id].name,id)));
  document.value = key;
}

function linkedCatalog(key,result) {
  const build = key==='traffic' && result.pdfHash===trafficHash ? trafficFactors
    : key==='disaster' && result.pdfHash===disasterHash ? disasterFactors : null;
  if (!build) return result;
  if (!linkedCatalogs.has(result)) {
    const prepared = {...result,entries:result.entries.map(build)};
    linkedCatalogs.set(result,prepared);
    linkedCatalogs.set(prepared,prepared);
  }
  return linkedCatalogs.get(result);
}

function syncStandardEntries(key,result) {
  result = linkedCatalog(key,result);
  const previousHash = catalogHashes.get(key);
  if (catalogHashes.has(key) && previousHash !== result.pdfHash) {
    for (const itemKey of coefficientSettings.keys()) {
      if (JSON.parse(itemKey)[0] === key) coefficientSettings.delete(itemKey);
    }
  }
  catalogHashes.set(key,result.pdfHash);
  const entries = new Map(result.entries.map(entry => [entryKey(key, entry), entry]));
  for (let i = included.length - 1; i >= 0; i--) {
    const item = included[i];
    if (item.kind !== key) continue;
    const updated = entries.get(item.key);
    if (updated && !updated.reviewOnly) item.entry = updated;
    else included.splice(i, 1);
  }
  return entries;
}

function setContents(key, {result,file}) {
  if (manualURL?.startsWith('blob:')) URL.revokeObjectURL(manualURL);
  const changed = key !== discipline;
  discipline = key;
  catalog = result = linkedCatalog(key,result);
  const source = standards[key];
  manualURL = file ? URL.createObjectURL(file) : new URL(source.pdf,import.meta.url).href;
  updateStandardControls('catalog',key);
  el('catalog-list').classList.toggle('national',key !== 'landscape');
  el('catalog-query').placeholder = standards[key].query ?? '업무명이나 품셈 번호';
  if (changed) el('catalog-query').value = '';
  const entries = syncStandardEntries(key,result);
  selected = (!changed && selected && entries.get(entryKey(key, selected))) || result.entries[0];
  showCatalog();
  showPreview();
  renderIncluded();
  if (changed) {
    el('labor-category').value = wageCategory(key);
    el('labor-state').hidden = true;
    rateInputs();
  }
  el('catalog-list').scrollTop = 0;
}

function applySourceRevision(key,state) {
  setSourceStandard(key,state);
  if (key === discipline) setContents(key,state);
  else {
    syncStandardEntries(key,state.result);
    renderIncluded();
  }
}

async function sharedCatalog(key) {
  if (!sharedCatalogs.has(key)) {
    const response = await fetch(new URL(standards[key].data, import.meta.url), {cache:'no-cache'});
    if (!response.ok) throw new Error('공용 품셈 목차를 읽지 못했습니다. 연결을 확인하고 다시 시도해 주세요.');
    const result = await response.json();
    if (!Array.isArray(result.entries) || (!result.entries.length && !result.awaitingFile)) {
      throw new Error('공용 품셈 목차에 표시할 항목이 없습니다.');
    }
    sharedCatalogs.set(key, result);
  }
  return sharedCatalogs.get(key);
}

async function matchesSharedManual(file,baseline) {
  if (!baseline.pdfHash || !globalThis.crypto?.subtle) return false;
  const digest = await crypto.subtle.digest('SHA-256',await file.arrayBuffer());
  return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('') === baseline.pdfHash;
}

async function inspectManual(file) {
  if (busy) return;
  const job = ++inspectionJob;
  const key = sourceDiscipline;
  const savedMeta = el('manual-meta').textContent;
  running(true);
  status('품셈 원본 확인 중',0);
  catalogError();
  try {
    const baseline = await sharedCatalog(key);
    if (job !== inspectionJob) return;
    const shared = await matchesSharedManual(file,baseline);
    if (job !== inspectionJob) return;
    const result = shared ? baseline : await inspectFile({kind:'catalog', standard:key, manual:file, baseline}, (message, percent) => {
      el('manual-meta').textContent = message;
      status(message, percent);
    });
    if (job !== inspectionJob) return;
    cancelInspection = undefined;
    let persistenceError = '';
    const state = {file,result};
    if (sourceState?.file && result.pdfHash !== sourceState.result.pdfHash) {
      const {file:oldFile,result:oldResult} = sourceState;
      state.previous = {file:oldFile,result:oldResult};
    } else if (sourceState?.previous) {
      state.previous = sourceState.previous;
    }
    try {
      running(true,false);
      await saveManual(key,state);
    } catch {
      persistenceError = '이 브라우저에 변경사항을 저장하지 못했습니다. 새로고침하면 이전 원본으로 돌아올 수 있습니다.';
    }
    revisions.set(key,state);
    applySourceRevision(key,state);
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
  const source = standards[sourceDiscipline];
  const formats = source.formats ?? ['pdf'];
  if (!formats.some(ext=>file.name.toLowerCase().endsWith('.'+ext)) || !file.size || file.size > maxPdf) {
    catalogError('50MB 이하의 ' + source.name + ' 전체 ' + formats.join(' 또는 ').toUpperCase() + '를 선택해 주세요.');
    return;
  }
  inspectManual(file);
};

async function readStandardSource(key) {
  if (!revisions.has(key)) revisions.set(key,await loadManual(key).catch(() => null));
  const saved = revisions.get(key);
  if (saved?.file && saved.result?.entries?.length) {
    if (saved.result.schema !== 2 && saved.result.pdfHash) {
      const shared = await sharedCatalog(key).catch(() => null);
      if (shared?.pdfHash === saved.result.pdfHash) saved.result = shared;
    }
    return saved;
  }
  return {result:await sharedCatalog(key)};
}

async function loadCatalog(key) {
  if (busy || catalogPending || sourcePending) return;
  catalogPending = true;
  updateAvailability();
  contentsError();
  try {
    const state = await readStandardSource(key);
    setContents(key,state);
    if (!sourceState && key === sourceDiscipline) setSourceStandard(key,state);
    status('변환 준비됨',0);
  } catch (error) {
    contentsError(error.message);
    updateStandardControls('catalog',discipline);
    if (!selected) el('preview-meta').textContent = '품셈 목차를 읽지 못했습니다.';
  } finally {
    catalogPending = false;
    updateAvailability();
  }
}

async function loadSourceStandard(key, action) {
  if (busy || catalogPending || sourcePending) return;
  sourcePending = true;
  updateAvailability();
  catalogError();
  try {
    if (action === 'reset') {
      const result = await sharedCatalog(key);
      await deleteManual(key);
      revisions.set(key,null);
      applySourceRevision(key,{result});
    } else if (action === 'restore') {
      const {file,result,previous} = sourceState;
      const state = {...previous,previous:{file,result}};
      await saveManual(key,state);
      revisions.set(key,state);
      applySourceRevision(key,state);
    } else {
      setSourceStandard(key,await readStandardSource(key));
    }
  } catch (error) {
    catalogError(error.message);
    updateStandardControls('source',sourceDiscipline);
  } finally {
    sourcePending = false;
    updateAvailability();
  }
}

for (const [panel,load] of [['catalog',loadCatalog],['source',loadSourceStandard]]) {
  const field = el(panel+'-field');
  field.replaceChildren(...Object.entries(fields).map(([id,{label}])=>new Option(label,id)));
  field.onchange = () => load(fields[field.value].documents[0]);
  const document = el(panel+'-document');
  document.onchange = () => load(document.value);
  updateStandardControls(panel,'landscape');
}
el('reset-manual').onclick = () => loadSourceStandard(sourceDiscipline,'reset');
el('restore-manual').onclick = () => loadSourceStandard(sourceDiscipline,'restore');
el('reanalyze-manual').onclick = () => inspectManual(sourceState.file);
el('catalog-query').oninput = showCatalog;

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
function factorSettings(kind, entry) {
  const key = entryKey(kind,entry);
  if (!coefficientSettings.has(key)) coefficientSettings.set(key,{values:{},useAlternative:false});
  return coefficientSettings.get(key);
}

function addFactorField(label, key, control) {
  const field = document.createElement('label');
  field.textContent = label;
  control.dataset.coefficient = key;
  field.append(control);
  el('coefficient-inputs').append(field);
  return control;
}

function projectAreaValue() {
  try {
    return readNumber('project_area','사업면적',{empty:true});
  } catch {
    return null;
  }
}

function refreshWorkload(calculation) {
  if (el('workload-summary').hidden) return;
  const digits = workloadDigits({entry:selected,kind:discipline});
  const result = appliedWorkload(selected.rows,{...calculation,digits});
  const write = (element,value) => {
    const text = typeof value === 'number' ? numberFormat.format(value) : value;
    if (element.textContent !== text) element.textContent = text;
  };
  const renderValues = (row, values) => {
    for (const [index,cell] of [...row.cells].slice(-6).entries()) write(cell,values[index] ?? '');
  };
  const rows = el('preview-rows').rows;
  for (const [index,row] of result.detail.entries()) {
    renderValues(rows[index],row.values);
    rows[index].classList.toggle('workload-pending',row.pending);
  }
  const total = result.total ?? '–';
  renderValues(el('workload-totals'),[...result.totals,total]);
  write(el('workload-total'),total);
  const label = result.pending ? '계산된 작업량 합계' : '적용 작업량 합계';
  write(el('workload-total-label'),label);
  write(el('workload-footer-label'),result.pending ? '계산된 합계' : '합계');
  write(el('workload-state'),result.pending ? '입력 대기 업무 ' + numberFormat.format(result.pending) + '개' : '');
}

function refreshFactorOutputs() {
  scheduleFeePreview();
  const area = projectAreaValue();
  el('linked-area').value = area == null ? '–' : numberFormat.format(area);
  if (selected?.resources) {
    renderQuantityPreview(readQuantity({entry:selected,kind:discipline},area));
    return;
  }
  if (!selected?.factors || selected.reviewOnly) return;
  const calculation = sectionFactors({entry:selected,kind:discipline},area);
  refreshWorkload(calculation);
  const {plan,coefficients,exponent} = calculation;
  if (plan) {
    for (const {symbol,value,manual} of plan.results) {
      if (manual) continue;
      const output = el('coefficient-inputs').querySelector('output[data-coefficient="' + symbol + '"]');
      if (output) output.value = value == null ? '–' : numberFormat.format(value);
    }
    const formulas = el('applied-formulas');
    formulas.replaceChildren(...plan.results.map(result=>{
      const line = document.createElement('li');
      const name = document.createElement('strong');
      name.textContent = result.label + ' ';
      line.append(name,result.description || plan.labels.get(result.missing) + ' 선택 후 표시');
      return line;
    }));
    return;
  }
  if (!selected?.rule) return;
  const bf = selected.rule === 'bf';
  const values = {
    exponent,
    areaFactor:coefficients['①'],
    siteFactor:coefficients['㉮'],
    difficultyFactor:coefficients[bf ? '㉮' : '㉯'],
    facilityFactor:coefficients['㉯'],
  };
  for (const output of el('coefficient-inputs').querySelectorAll('output')) {
    const value = values[output.dataset.coefficient];
    if (Object.hasOwn(values,output.dataset.coefficient)) output.value = value == null ? '–' : value.toFixed(1);
  }
}

function renderReferences(entry) {
  const panel = el('coefficient-details');
  const content = el('coefficient-pages');
  const pages = entry?.reference ?? [];
  el('coefficient-reference').hidden = !pages.length;
  panel.querySelector('summary').textContent = '환산·보정계수 원본 기준' +
    (pages.length ? ' · PDF ' + pages.map(({page})=>page).join(', ') + '쪽' : '');
  panel.open = false;
  content.replaceChildren();
  const hash = catalog.pdfHash;
  const kind = discipline;
  const sourceURL = manualURL;
  const referenceKey = panel.dataset.entry;
  panel.ontoggle = async () => {
    if (!panel.open || content.childElementCount || !pages.length) return;
    for (const {page,lines} of pages) {
      const group = document.createElement('div');
      group.className = 'coefficient-page';
      const heading = document.createElement('strong');
      heading.textContent = 'PDF ' + page + '쪽';
      const fallback = document.createElement('p');
      fallback.textContent = lines.join('\n');
      const link = document.createElement('a');
      link.className = 'reference-link';
      link.href = sourceURL + '#page=' + page;
      link.target = '_blank';
      link.rel = 'noopener';
      link.textContent = '원본 쪽 열기';
      group.append(heading,link,fallback);
      content.append(group);
      referenceManifest ??= fetch(new URL('./factor-references.json?v=factors1', import.meta.url))
        .then(response => response.ok ? response.json() : null).catch(() => null);
      const assets = (await referenceManifest)?.[kind];
      if (panel.dataset.entry !== referenceKey) return;
      if (assets?.pdfHash !== hash || !assets?.pages.includes(page)) continue;
      const image = document.createElement('img');
      image.loading = 'lazy';
      image.alt = entry.title + ' 환산·보정계수 원본 표 (' + page + '쪽)';
      fallback.hidden = true;
      image.onerror = () => {
        image.remove();
        fallback.hidden = false;
      };
      image.src = new URL('factor-pages/' + kind + '-' + page + '.webp',import.meta.url).href;
      group.append(image);
    }
  };
}

function renderCoefficients() {
  const entry = selected;
  el('workload-factors').dataset.standard = discipline;
  el('coefficient-inputs').replaceChildren();
  el('applied-formula-panel').hidden = true;
  el('factor-title').textContent = entry?.title ?? '';
  const settings = entry ? factorSettings(discipline,entry) : {values:{},useAlternative:false};
  const output = (label,key,value = '–') => {
    const element = document.createElement('output');
    element.value = value;
    addFactorField(label,key,element);
  };
  const number = (label,key,value = '',integer = false) => {
    const field = document.createElement('input');
    field.inputMode = integer ? 'numeric' : 'decimal';
    field.value = settings.values[key] ?? value;
    field.oninput = () => {
      if (key === 'facilityArea' || discipline === 'national') applyGrouping(field);
      settings.values[key] = field.value;
      field.removeAttribute('aria-invalid');
      refreshFactorOutputs();
    };
    addFactorField(label,key,field);
  };
  const select = (label,key,choices,initial = '') => {
    const field = document.createElement('select');
    field.add(new Option('선택',''));
    for (const [value,description] of choices) field.add(new Option(description,value));
    field.value = settings.values[key] ?? initial;
    field.onchange = () => {
      settings.values[key] = field.value;
      if (key === 'site' || discipline === 'national' || key === 'harbor' ||
          selected?.quantities?.some(field=>field.when?.key === key)) {
        if (key === 'site') delete settings.values.difficulty;
        renderCoefficients();
        el('coefficient-inputs').querySelector('[data-coefficient="' + key + '"]')?.focus({preventScroll:true});
      } else {
        field.removeAttribute('aria-invalid');
        refreshFactorOutputs();
      }
    };
    addFactorField(label,key,field);
  };
  const difficultyOptions = levels => (levels ?? []).map(({label},index) => [String(index),label]);
  const automatic = entry?.factors && appliedFactorPlan(discipline,entry,settings.values,projectAreaValue());
  let guidance = '원본 기준을 펼쳐 이 항목의 계수를 확인하고 적용값을 입력하세요.';
  if (entry?.reviewOnly) {
    guidance = entry.reviewOnly;
  } else if (entry?.resources) {
    const calculation = readQuantity({entry,kind:discipline},projectAreaValue());
    for (const field of calculation.fields) {
      if (field.hidden || field.automatic) continue;
      if (field.area || field.derived || field.expression != null) output(field.label,field.key,field.value == null ? '–' : numberFormat.format(field.value));
      else if (field.choices) select(field.label,field.key,field.choices,String(field.initial ?? ''));
      else number(field.label,field.key,String(field.initial ?? ''),field.integer);
    }
    guidance = entry.guidance;
    if (discipline !== 'geotechnical') {
      const category = wageCategory(discipline);
      guidance += ' ' + laborLabels[category] + ' ' + laborYear[category] + '년 노임단가를 적용합니다.';
    }
  } else if (entry?.rule === 'area') {
    output('기준면적 (㎡)','baseArea','5,000');
    output('승수','exponent');
    output('환산계수 ①','areaFactor');
    select('대상지 성격 ㉮','site',Object.entries(siteTypes).map(([key,site]) => [key,site.label]));
    select('업무 난이도 ㉯','difficulty',difficultyOptions(siteTypes[settings.values.site]?.difficulty));
    output('보정계수 ㉮','siteFactor');
    output('보정계수 ㉯','difficultyFactor');
    guidance = '사업면적이 5,000㎡ 이하면 승수 0.7, 초과하면 0.4를 적용합니다. ② 식은 1.0입니다.';
  } else if (entry?.rule === 'bf') {
    output('환산계수 ① (식)','fixed','1.0');
    number('공원시설 면적 (㎡)','facilityArea');
    output('시설면적 보정계수 ㉯','facilityFactor');
    select('업무 난이도 ㉮','difficulty',difficultyOptions(bfDifficulty));
    output('난이도 보정계수 ㉮','difficultyFactor');
    guidance = '공원시설 면적은 단위공원 한 곳의 시설면적입니다.';
  } else if (automatic) {
    const plan = automatic;
    for (const control of plan.controls) {
      if (control.choices) select(control.label,control.key,control.choices,control.value);
      else number(control.label,control.key,'',control.integer);
    }
    for (const result of plan.results) {
      if (!result.manual) output(result.label,result.symbol);
    }
    el('applied-formula-panel').hidden = false;
    if (plan.reviewed) guidance = plan.guidance;
  } else if (entry?.factors) {
    for (const {symbol,label,default:value} of entry.factors) {
      if (value == null) number(label + ' ' + symbol,symbol);
      else output(label + ' ' + symbol,symbol,Number(value).toFixed(1));
    }
  } else if (entry) {
    guidance = '품셈 원본의 저장 원본 다시 확인을 눌러 항목별 기준을 읽어 주세요.';
  }
  if (entry?.factors && !entry.reviewOnly) number('적용비율 (%)','ratio','100');
  el('coefficient-help').textContent = entry ? guidance : '';
  el('alternate-grade').hidden = Boolean(entry?.reviewOnly || !entry?.rows.some(row => row.alternative != null));
  el('use-alternate').checked = settings.useAlternative;
  el('use-alternate').onchange = event => {
    settings.useAlternative = event.target.checked;
    refreshFactorOutputs();
  };
  refreshFactorOutputs();
  const referenceKey = entry ? catalog.pdfHash + manualURL + entryKey(discipline,entry) : '';
  if (el('coefficient-details').dataset.entry !== referenceKey) {
    el('coefficient-details').dataset.entry = referenceKey;
    renderReferences(entry);
  }
}

function calculationError(item, key, label) {
  const error = new Error(key === 'saved'
    ? '품셈 원본에서 저장 원본 다시 확인을 눌러 주세요.'
    : item.entry.title + '의 ' + label + ' 값을 확인해 주세요.');
  error.item = item;
  error.symbol = key;
  return error;
}

function appliedFactorPlan(kind,entry,values,projectArea) {
  const hash = catalogHashes.get(kind);
  if (kind === 'national') return nationalPlan(entry,hash,values,projectArea);
  return environmentPlan(kind,entry,hash,values,projectArea);
}

function sectionFactors(item, projectArea) {
  const {entry,kind} = item;
  const {values,useAlternative} = factorSettings(kind,entry);
  const coefficients = {};
  let missing;
  let facilityArea;
  let exponent;
  const plan = appliedFactorPlan(kind,entry,values,projectArea);
  const set = (symbol,value,key,label) => {
    coefficients[symbol] = value;
    if (value == null) missing ??= [key,label];
  };
  if (entry.rule === 'area') {
    const design = designAreaFactor(projectArea);
    exponent = design.exponent;
    const site = siteTypes[values.site];
    const difficulty = site?.difficulty[values.difficulty];
    set('①',design.factor,'project_area','사업면적');
    coefficients['②'] = 1;
    set('㉮',site?.factor,'site','대상지 성격');
    set('㉯',difficulty?.factor,'difficulty','업무 난이도');
  } else if (entry.rule === 'bf') {
    facilityArea = numeric(values.facilityArea);
    const areaFactor = bfAreaFactor(facilityArea);
    const difficulty = bfDifficulty[values.difficulty];
    Object.assign(coefficients,{'①':1,'㉮':difficulty?.factor,'㉯':areaFactor});
    if (areaFactor == null) missing = ['facilityArea','공원시설 면적'];
    else if (!difficulty) missing = ['difficulty','업무 난이도'];
  } else if (plan) {
    for (const result of plan.results) {
      set(result.symbol,result.value,result.missing ?? result.symbol,plan.labels.get(result.missing) ?? result.label);
    }
  } else {
    for (const {symbol,default:value} of entry.factors) {
      set(symbol,value ?? numeric(values[symbol]),symbol,symbol + ' 계수 적용값');
    }
  }
  const percentage = numeric(values.ratio ?? '100');
  if (percentage == null) missing ??= ['ratio','적용비율'];
  const ratio = percentage == null ? null : percentage / 100;
  return {kind,coefficients,ratio,facilityArea,useAlternative,missing,plan,exponent};
}

function sectionFor(item, projectArea) {
  const {entry,kind} = item;
  if (entry.resources) {
    const plan = readQuantity(item,projectArea);
    if (plan.missing) {
      if (plan.missing.automatic) validWages(wageCategory(kind));
      throw calculationError(item,plan.missing.area ? 'project_area' : plan.missing.key,plan.missing.label);
    }
    const category = wageCategory(kind);
    const notes = kind==='geotechnical' ? entry.notes : [
      '적용 노임단가 ' + laborLabels[category] + ' ' + laborYear[category] + '년',...entry.notes,
    ];
    return {kind,title:entry.title,pages:entry.pages,factorPages:entry.factorPages,notes,
      quantityPlan:{fields:plan.fields,rows:entry.resources,rounding:entry.rounding ?? 6}};
  }
  if (!entry.factors) throw calculationError(item,'saved');
  const {coefficients,ratio,facilityArea,useAlternative,missing,plan} = sectionFactors(item,projectArea);
  if (missing) throw calculationError(item,...missing);
  return {title:entry.title,kind,rule:entry.rule,rows:entry.rows,notes:entry.notes ?? [],
    pages:entry.pages,factorPages:entry.factorPages,coefficients,ratio,
    rounding:entry.rounding,facilityArea,nationalCalculation:plan && (plan.workbook ?? nationalWorksheet(plan)),useAlternative};
}

function readQuantity({entry,kind},area) {
  const {values} = factorSettings(kind,entry);
  return quantityPlan(entry,values,area,laborValues('construction'),kind==='survey' ? laborValues('survey') : {});
}

function renderQuantityPreview({rows,total,subtotal,fields,formulas}) {
  const display = value => value == null ? '–' : typeof value === 'number' ? numberFormat.format(value) : value;
  el('quantity-rows').replaceChildren(...rows.map(row=>{
    const tr = document.createElement('tr');
    for (const value of [row.label,row.rateLabel,row.basisUnit ? row.unit+'/'+row.basisUnit : row.unit,row.basis,row.units,row.rate,row.amount]) {
      tr.insertCell().textContent = display(value);
    }
    return tr;
  }));
  el('quantity-total').textContent = display(total);
  el('quantity-subtotal').textContent = display(subtotal);
  for (const field of fields) {
    const output = el('coefficient-inputs').querySelector('output[data-coefficient="' + field.key + '"]');
    if (output) output.value = display(field.value);
  }
  el('applied-formula-panel').hidden = !formulas.length;
  const additional = rows.some(row=>row.additions?.length) ? ' + 별도 가산 인·일' : '';
  const list = [{label:'적용 작업량',text:'(기준인원수 × 업무별 환산·보정계수' + additional + ') × 적용비율'},...formulas];
  el('applied-formulas').replaceChildren(...list.map(({label,text,value})=>{
    const line = document.createElement('li');
    const name = document.createElement('strong');
    name.textContent = label + ' ';
    line.append(name,text + (value==null ? '' : ' = ' + display(value)));
    return line;
  }));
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
input('project_area').addEventListener('input', () => applyGrouping(input('project_area')));
input('construction_cost').addEventListener('input', () => {
  applyGrouping(input('construction_cost'));
  scheduleFeePreview();
});
input('project_area').addEventListener('input',refreshFactorOutputs);
input('optional').addEventListener('change', () => {
  const selected = Boolean(input('optional').value);
  el('construction').hidden = !selected;
  el('road-standard').hidden = !selected;
  scheduleFeePreview();
});

function wageCategory(kind) {
  return standards[kind].wage ?? 'construction';
}

function laborYears(category) {
  return Object.keys(category==='survey' ? surveyLabor : rates).sort((a,b)=>Number(b)-Number(a));
}

function laborRecord(category) {
  return category==='survey' ? surveyLabor[laborYear.survey] : rates[laborYear[category]];
}

function laborValues(category) {
  const record = laborRecord(category);
  const edits = laborEdits.get(category + '-' + laborYear[category]);
  const value = (key,base) => edits?.has(key) ? numeric(edits.get(key)) : base;
  if (category==='survey') {
    return Object.fromEntries(Object.entries(record.rates).map(([key,base])=>[key,value(key,base)]));
  }
  const defaults = category==='environment' ? record.environment : record.rates;
  return defaults.map((base,index)=>value(index,base));
}

function rateInputs() {
  const category = el('labor-category').value;
  const year = laborYear[category];
  const record = laborRecord(category);
  const amounts = laborValues(category);
  const editKey = category + '-' + year;
  if (!laborEdits.has(editKey)) laborEdits.set(editKey,new Map());
  const edits = laborEdits.get(editKey);
  el('labor-year').replaceChildren(...laborYears(category).map(value=>new Option(value + '년',value)));
  el('labor-year').value = year;
  el('show-rates').textContent = laborLabels[category] + ' ' + year + '년 노임단가';
  const names = category==='survey' ? Object.keys(amounts) : labels;
  el('rates').replaceChildren(...names.map((name,i)=>{
    const key = category==='survey' ? name : i;
    const label = document.createElement('label');
    label.textContent = name;
    const field = document.createElement('input');
    field.name = 'rate' + i;
    field.inputMode = 'numeric';
    field.value = edits.get(key) ?? numberFormat.format(amounts[key]);
    field.addEventListener('input',()=>{
      applyGrouping(field);
      edits.set(key,field.value);
      refreshFactorOutputs();
    });
    label.append(field);
    return label;
  }));
  el('labor-effective').textContent = record.effective + ' 적용';
  const notice = el('labor-notice');
  notice.hidden = !record.source;
  if (record.source) notice.href = record.source;
  const assistantNotice = el('survey-assistant-notice');
  assistantNotice.hidden = !record.assistantSource;
  if (record.assistantSource) assistantNotice.href = record.assistantSource;
  if (selected?.resources) renderCoefficients();
  else refreshFactorOutputs();
}

function sectionRates(kind) {
  return laborValues(wageCategory(kind));
}

function validWages(category) {
  const values = laborValues(category);
  if (Object.values(values).some(value=>!Number.isSafeInteger(value) || value<=0)) {
    el('labor-category').value = category;
    rateInputs();
    showRateEditor(true);
    el('rates').querySelector('input')?.focus();
    throw new Error(laborLabels[category] + ' 노임단가에 양의 정수 금액을 입력해 주세요.');
  }
  return values;
}

el('labor-category').addEventListener('change',()=>{
  el('labor-state').hidden = true;
  rateInputs();
});
el('labor-year').addEventListener('change',()=>{
  laborYear[el('labor-category').value] = el('labor-year').value;
  rateInputs();
});
rateInputs();


function showRateEditor(open) {
  el('rate-editor').hidden = !open;
  el('show-rates').setAttribute('aria-expanded', String(open));
}

el('show-rates').onclick = () => showRateEditor(el('rate-editor').hidden);

function readRateUpdate(catalog) {
  const entries = Object.entries(catalog.years ?? {});
  if (!entries.length || !['verified','pending','unavailable'].includes(catalog.check)) {
    throw new Error('노임단가 자료를 확인할 수 없습니다.');
  }
  for (const [year,record] of entries) {
    if (!/^20\d{2}$/.test(year) || !/^20\d{2}-\d{2}-\d{2}$/.test(record?.effective) ||
        !record.effective.startsWith(year + '-') || !Number.isFinite(Date.parse(record.effective)) ||
        [record.rates,record.environment].some(list=>list?.length !== labels.length ||
          !list.every(value=>Number.isSafeInteger(value) && value > 0))) {
      throw new Error('노임단가 적용연도 또는 금액을 확인할 수 없습니다.');
    }
    if (record.source) {
      const source = new URL(record.source);
      if (source.origin !== 'https://www.etis.or.kr' || source.pathname !== '/bbsView.do') {
        throw new Error('노임단가 공표처를 확인할 수 없습니다.');
      }
    }
  }
  return Object.fromEntries(entries);
}

el('edit-rates').onclick = async () => {
  if (checkingRates) return;
  const category = el('labor-category').value;
  if (category==='survey') {
    showRateEditor(true);
    const status = el('labor-state');
    const link = document.createElement('a');
    link.href = surveyNotices;
    link.target = '_blank';
    link.rel = 'noopener';
    link.textContent = '협회 조사결과';
    status.replaceChildren('내장 공표본은 ' + laborYears(category)[0] + '년 적용 자료입니다. ',link);
    status.hidden = false;
    return;
  }
  checkingRates = true;
  updateAvailability();
  showRateEditor(true);
  const status = el('labor-state');
  status.hidden = false;
  status.textContent = '공식 공표 자료 확인 중';
  try {
    const response = await fetch(new URL('./labor-rates.json',import.meta.url),{
      cache:'no-store',signal:AbortSignal.timeout(12000),
    });
    if (!response.ok) throw new Error('공표 자료를 불러올 수 없습니다.');
    const latest = await response.json();
    const verified = readRateUpdate(latest);
    const latestYear = Object.keys(verified).sort().at(-1);
    const checked = Date.parse(latest.checkedAt);
    const recent = Number.isFinite(checked) && Date.now() - checked < 3 * 86400000;
    Object.assign(rates,verified);
    if (latest.check === 'verified' && recent && latestYear === laborYears(category)[0]) {
      laborYear[category] = latestYear;
      rateInputs();
      status.textContent = latestYear + '년이 최신 공표입니다. ' + rates[latestYear].effective + ' 적용';
    } else {
      rateInputs();
      status.textContent = latest.check === 'pending'
        ? '새 공표의 단가를 확인하는 중입니다. 현재 입력값을 사용합니다.'
        : '최신 공표 확인이 지연되고 있습니다. 확인된 자료는 ' + laborYears(category)[0] + '년까지입니다.';
    }
  } catch {
    status.textContent = '공표 자료를 불러오지 못했습니다. 현재 입력값을 사용합니다.';
  } finally {
    checkingRates = false;
    updateAvailability();
  }
};

const icons = {
  up: '<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>',
  down: '<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/>',
  remove: '<path d="m18 6-12 12M6 6l12 12"/>',
};
function orderTools(name, index, length, change) {
  const controls = document.createElement('div');
  controls.className = 'order-tools';
  for (const [kind, title, offset, disabled] of [
    ['up', '위로 이동', -1, index === 0],
    ['down', '아래로 이동', 1, index === length - 1],
    ['remove', '목록에서 제외', 0, false],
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
  scheduleFeePreview();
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
    const controls = orderTools(item.entry.title, i, included.length, offset => {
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
  updateAvailability();
}

el('clear-included').onclick = () => {
  included.length = 0;
  renderIncluded();
  el('catalog-heading').focus();
};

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

const indemnityOptions = setupIndemnityEditor(()=>{
  const selected = included.map(({key,entry})=>({key,title:entry.title}));
  const optional = input('optional');
  if (optional.value) selected.push({key:'road-'+optional.value,title:optional.selectedOptions[0].textContent+' (도로요율)'});
  return selected;
},scheduleFeePreview,options=>{
  renderIndemnityPreview(el('indemnity-draft-preview'),options,readDesignFee());
});

function workloadDigits({entry,kind}) {
  return entry.rounding === 1 ? 1 : 2;
}

function readDesignFee() {
  const method = input('optional').value;
  if (!method) return null;
  try {
    return roadFee(method,readNumber('construction_cost','공사비',{min:1}));
  } catch {
    return null;
  }
}

function feeRow(label,value,key) {
  const row = document.createElement('div');
  row.className = 'fee-row';
  if (key) row.dataset.fee = key;
  const name = document.createElement('span');
  name.textContent = label;
  const amount = document.createElement('strong');
  amount.textContent = value;
  row.append(name,amount);
  return row;
}

function feeNote(message) {
  const note = document.createElement('p');
  note.className = 'subtle fee-note';
  note.textContent = message;
  return note;
}

const wonAmount = value=>numberFormat.format(value) + '원';

function renderDesignPreview(result) {
  const target = el('design-fee-preview');
  target.hidden = !input('optional').value;
  if (target.hidden) return;
  if (!result) {
    target.replaceChildren(feeNote('공사비를 입력하면 설계 대가를 표시합니다.'));
    return;
  }
  target.replaceChildren(
    feeRow('공사비 (부가세 제외)',wonAmount(result.net),'net'),
    feeRow('적용요율',result.rate.toFixed(2)+'%','rate'),
    feeRow('설계 대가',wonAmount(result.amount),'total'),
  );
}

function readIndemnityAmounts(options,design) {
  const area = projectAreaValue();
  const amounts = included.map((item,index)=>{
    if (options.groups[index] === 'exclude') return 0;
    if (item.entry.resources) return readQuantity(item,area).total;
    if (!item.entry.factors || item.entry.reviewOnly) return null;
    const calculation = sectionFactors(item,area);
    if (calculation.missing) return null;
    const workload = appliedWorkload(item.entry.rows,{...calculation,digits:workloadDigits(item)});
    return netServiceAmount(workload,sectionRates(item.kind));
  });
  if (input('optional').value) amounts.push(design?.amount ?? null);
  return amounts;
}

function renderIndemnityPreview(target,options,design) {
  if (!options) {
    target.replaceChildren(feeNote('입력값을 확인해 주세요.'));
    return;
  }
  const result = indemnityPreview(readIndemnityAmounts(options,design),options);
  if (result.empty) {
    target.replaceChildren(feeNote('공제 산정 대상이 선택되면 표시합니다.'));
    return;
  }
  const rows = [];
  for (const [key,label] of [['analysis','분석'],['design','실시설계']]) {
    const group = result[key];
    const amount = group.pending ? '계산 대기' : group.needsQuote ? '견적 필요'
      : group.empty ? '대상 없음' : wonAmount(group.amount);
    rows.push(feeRow(label,amount,key));
    if (group.pending) rows.push(feeNote('품셈 보정·노임 또는 공사비 입력을 확인하세요.'));
    else if (!group.empty) {
      const rate = group.rate == null ? '–' : group.rate.toFixed(3) + '%';
      rows.push(feeNote('적용요율 ' + rate + ' · 순용역금액 ' + wonAmount(group.net)));
    }
  }
  rows.push(feeRow('공제료 합계',result.total == null ? '–' : wonAmount(result.total),'total'));
  target.replaceChildren(...rows);
}

function scheduleFeePreview() {
  if (feePreviewQueued) return;
  feePreviewQueued = true;
  queueMicrotask(()=>{
    feePreviewQueued = false;
    const design = readDesignFee();
    renderDesignPreview(design);
    renderIndemnityPreview(el('indemnity-preview'),indemnityOptions(),design);
  });
}

function options(projectArea) {
  const payload = {area:projectArea};
  const optional = input('optional').value;
  const cost = optional ? readNumber('construction_cost', '공사비 (부가세 포함)', {min:1}) : null;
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
    ...payload, output: output + '.xlsx', optional,indemnity:indemnityOptions(),
    area_text: payload.area === null ? null : numberFormat.format(payload.area) + '㎡',
    project_area: projectArea === null ? null : numberFormat.format(projectArea),
    construction_cost: cost === null ? null : String(cost),
    labor_rate_year: Number(laborYear.construction),
    labor_rates: validWages('construction'),
  };
}

function updateAvailability() {
  const changingStandard = initializing || catalogPending || sourcePending;
  el('convert').disabled = busy || changingStandard || checkingRates;
  el('edit-rates').disabled = busy || checkingRates;
  for (const control of standardControls) control.disabled = busy || changingStandard;
  el('choose-manual').disabled = busy || changingStandard;
  el('reset-manual').disabled = busy || changingStandard;
  el('restore-manual').disabled = busy || changingStandard;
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
  el('manual-meta').textContent = sourceState ? manualMeta(sourceState) : '';
  if (!selected) el('preview-meta').textContent = '선택된 품셈 항목 없음';
  running(false); status('변환 취소됨',0); el('convert').focus();
};
form.onsubmit = async ev => {
  ev.preventDefault();
  if (busy || initializing || catalogPending || sourcePending || checkingRates) return;
  showError();
  try {
    if (!included.length) {
      el('catalog-heading').focus();
      throw new Error('품셈 목차에서 엑셀에 포함할 항목을 체크해 주세요.');
    }
    const projectArea = readNumber('project_area', '사업면적', {empty:true});
    const sections = included.map(item => {
      const section = sectionFor(item,projectArea);
      if (standards[item.kind].wage === 'environment') {
        section.laborRates = validWages('environment');
        section.laborYear = Number(laborYear.environment);
      }
      return section;
    });
    const settings = options(projectArea);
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
    worker.postMessage({files:[], template, options:settings, sections});
  } catch (error) {
    running(false); status('입력 확인 필요',0);
    if (error.item) {
      await previewIncluded(error.item);
      const field = error.symbol === 'project_area' ? input('project_area')
        : error.symbol === 'saved' ? el('reanalyze-manual')
        : el('coefficient-inputs').querySelector(`[data-coefficient="${error.symbol}"]`);
      field?.setAttribute('aria-invalid','true');
      field?.focus();
    }
    showError(error.message);
  }
};
updateAvailability();
Promise.all([initTemplate(), loadCatalog('landscape')]).then(() => {
  initializing = false;
  el('choose-template').disabled = false;
  updateAvailability();
});
