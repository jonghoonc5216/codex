const filters = document.querySelector('#filters');
const queryInput = document.querySelector('#query');
const regionInput = document.querySelector('#region');
const yearInput = document.querySelector('#year');
const resetButton = document.querySelector('#reset');
const results = document.querySelector('#results-count');
const panel = document.querySelector('#results-panel');
const agenciesBody = document.querySelector('#agencies');
const pages = document.querySelector('#pages');
const pageLabel = document.querySelector('#page-label');
const previous = document.querySelector('#previous');
const next = document.querySelector('#next');
const pageSize = 24;
const regionAliases = {
  '11': '서울특별시', '26': '부산광역시', '27': '대구광역시', '28': '인천광역시',
  '29': '광주광역시', '30': '대전광역시', '31': '울산광역시', '36': '세종특별자치시',
  '41': '경기도', '43': '충청북도', '44': '충청남도', '46': '전라남도',
  '47': '경상북도', '48': '경상남도', '50': '제주특별자치도', '51': '강원특별자치도',
  '52': '전북특별자치도 전라북도', JG: '전남광주통합특별시',
};

function element(tag, text, className) {
  const item = document.createElement(tag);
  if (text) item.textContent = text;
  if (className) item.className = className;
  return item;
}

function externalLink(container, label, href) {
  if (!href) return;
  const url = new URL(href);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return;
  const link = element('a', label);
  link.href = url.href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  container.append(link);
}

function normalize(value) {
  return value.normalize('NFKC').toLocaleLowerCase('ko').replace(/\s+/g, '');
}

function matches(words, text) {
  const label = normalize(text);
  return words.every(word => label.includes(word));
}

function renderBudget(cell, agency) {
  const links = element('div', '', 'link-list');
  if (agency.budget) {
    const budget = agency.budget;
    externalLink(links, '예산서 공개 페이지', budget.url);
    const source = budget.year ? `${budget.source} · ${budget.year}년 공시 링크` : budget.source;
    cell.append(links, element('div', source, 'link-source'));
  } else {
    cell.append(element('div', '예산서 주소 미확인', 'muted'), links);
  }
  externalLink(links, '기관 홈페이지', agency.homepage);
  if (agency.archive) {
    externalLink(links, `${agency.archive.year}년 공시 링크`, agency.archive.url);
  }
}

function renderFiles(cell, files, expand) {
  if (!files.length) {
    cell.append(element('span', '목록에서 확인', 'muted'));
    return;
  }

  const details = element('details');
  details.open = expand;
  details.append(element('summary', `원문 ${files.length}개`));
  const list = element('ul', '', 'files');
  for (const file of files) {
    const item = element('li');
    const title = element('div', file.label, 'file-title');
    title.append(element('small', `${file.year}년 ${file.type} ${file.approval}`));
    if (file.filename && file.filename !== file.label) title.append(element('small', file.filename));
    item.append(title);
    externalLink(item, file.url ? '원문 열기' : '공식 목록에서 받기', file.url || file.source);
    list.append(item);
  }
  details.append(list);
  cell.append(details);
}

function makeRow(agency, region, files, expand) {
  const row = element('tr');
  const org = row.insertCell();
  org.append(element('span', `${region} · ${agency.kind}`, 'agency-region'), element('strong', agency.name));
  renderBudget(row.insertCell(), agency);
  renderFiles(row.insertCell(), files, expand);
  return row;
}

function restoreFilters() {
  const params = new URLSearchParams(location.search);
  queryInput.value = params.get('q') || '';
  regionInput.value = params.get('region') || '';
  yearInput.value = params.get('year') || '';
  if (regionInput.selectedIndex < 0) regionInput.value = '';
  if (yearInput.selectedIndex < 0) yearInput.value = '';
}

function shareFilters() {
  const url = new URL(location.href);
  for (const [key, field] of [['q', queryInput], ['region', regionInput], ['year', yearInput]]) {
    const value = field.value.trim();
    if (value) url.searchParams.set(key, value);
    else url.searchParams.delete(key);
  }
  history.replaceState(history.state, '', url);
}

async function init() {
  const response = await fetch(new URL('./catalog/catalog.json', import.meta.url));
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const { agencies, regions, registryDate, listingDate, sources } = await response.json();
  const collator = new Intl.Collator('ko-KR');
  for (const [code, name] of Object.entries(regions)) regionInput.add(new Option(name, code));
  const years = new Set(agencies.flatMap(agency => agency.files.map(file => file.year)));
  for (const year of [...years].sort((a, b) => b - a)) yearInput.add(new Option(`${year}년`, year));

  document.querySelector('#registry-source').href = sources.registry;
  document.querySelector('#budget-source').href = sources.lofin;
  document.querySelector('#archive-source').href = sources.api;
  document.querySelector('#directory-date').textContent = listingDate
    ? `기관 명부 ${registryDate} · 원문 목록 확인 ${listingDate}`
    : `기관 명부 ${registryDate}`;

  const byRegion = Object.keys(regions);
  const ordered = [...agencies].sort((a, b) =>
    byRegion.indexOf(a.region) - byRegion.indexOf(b.region) ||
    (Number(b.kind === '광역') - Number(a.kind === '광역')) ||
    collator.compare(a.name, b.name));
  let page = 0;

  function render() {
    const words = queryInput.value.trim().split(/\s+/).filter(Boolean).map(normalize);
    const region = regionInput.value;
    const year = yearInput.value;
    const matchesList = [];
    let countFiles = 0;
    for (const agency of ordered) {
      if (region && agency.region !== region) continue;
      const agencyLabel = `${regions[agency.region]} ${regionAliases[agency.region] || ''} ${agency.name}`;
      const hasAgencyMatch = matches(words, agencyLabel);
      const files = agency.files.filter(file =>
        (!year || String(file.year) === year) &&
        (hasAgencyMatch || matches(words, `${agencyLabel} ${file.label} ${file.filename}`)));
      if (!hasAgencyMatch && !files.length) continue;
      matchesList.push({ agency, files });
      countFiles += files.length;
    }

    const pageCount = Math.ceil(matchesList.length / pageSize);
    page = Math.max(0, Math.min(page, pageCount - 1));
    const body = document.createDocumentFragment();
    for (const { agency, files } of matchesList.slice(page * pageSize, (page + 1) * pageSize)) {
      body.append(makeRow(agency, regions[agency.region], files, matchesList.length === 1));
    }
    agenciesBody.replaceChildren(body);
    panel.hidden = matchesList.length === 0;
    pages.hidden = pageCount <= 1;
    pageLabel.textContent = `${page + 1} / ${pageCount} 페이지`;
    previous.disabled = page === 0;
    next.disabled = page >= pageCount - 1;
    results.textContent = matchesList.length
      ? `전국 ${agencies.length}곳 중 ${matchesList.length}곳 · 확인한 원문 ${countFiles}개`
      : '검색 조건에 해당하는 기관이나 원문이 없습니다.';
  }

  function updateFilters() {
    page = 0;
    shareFilters();
    render();
  }

  restoreFilters();
  filters.addEventListener('input', updateFilters);
  filters.addEventListener('submit', event => event.preventDefault());
  filters.addEventListener('reset', event => {
    event.preventDefault();
    queryInput.value = regionInput.value = yearInput.value = '';
    updateFilters();
  });
  for (const [button, step] of [[previous, -1], [next, 1]]) {
    button.addEventListener('click', () => {
      page += step;
      render();
      results.scrollIntoView({ block: 'nearest' });
    });
  }
  for (const field of [queryInput, regionInput, yearInput, resetButton]) field.disabled = false;
  render();
}

init().catch(() => {
  results.textContent = '예산서 목록을 불러오지 못했습니다. 페이지를 새로고침하거나 지방재정365에서 확인해 주세요.';
});
