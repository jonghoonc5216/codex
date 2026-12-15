const dataRoot = new URL('./budget_search/app/', import.meta.url);
const regionNames = {
  '11': '서울', '26': '부산', '27': '대구', '28': '인천', '29': '광주', '30': '대전',
  '31': '울산', '36': '세종', '41': '경기', '43': '충북', '44': '충남', '46': '전남',
  '47': '경북', '48': '경남', '50': '제주', '51': '강원', '52': '전북', 'JG': '전남·광주',
};
const yearFilter = document.querySelector('#year');
const regionFilter = document.querySelector('#region');
const agencyFilter = document.querySelector('#agency');
const approvalFilter = document.querySelector('#approval');
const fileFilter = document.querySelector('#file-keyword');
const count = document.querySelector('#result-count');
const table = document.querySelector('#agency-table');
const rows = document.querySelector('#agency-rows');
const catalogStatus = document.querySelector('#catalog-status');

async function readData(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(String(response.status));
  return response.json();
}

function appendLink(container, href, label) {
  if (!/^https?:\/\//i.test(href)) return;
  const link = document.createElement('a');
  link.href = href;
  link.textContent = label;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  container.append(link);
}

function normalized(value) {
  return value.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
}

function budgetLabel(edition) {
  const type = edition.type === '추경' ? `제${edition.revision}회 추경` : edition.type;
  return `${type} ${edition.approval}`;
}

function addEdition(container, edition) {
  const section = container.appendChild(document.createElement('section'));
  section.className = 'edition';
  const header = section.appendChild(document.createElement('div'));
  header.className = 'edition-heading';
  const title = header.appendChild(document.createElement('strong'));
  title.textContent = budgetLabel(edition);
  const date = header.appendChild(document.createElement('time'));
  date.dateTime = edition.checkedAt;
  date.textContent = `${edition.checkedAt.slice(0, 10)} 확인`;
  if (!edition.verified) {
    const note = header.appendChild(document.createElement('span'));
    note.textContent = '후보 · 공식 목록에서 구분 확인';
  }
  appendLink(header, edition.source, '공식 목록');

  const list = section.appendChild(document.createElement('ul'));
  for (const file of edition.files) {
    const item = list.appendChild(document.createElement('li'));
    const label = item.appendChild(document.createElement('span'));
    label.textContent = file.label || file.name;
    if (file.url) {
      appendLink(item, file.url, '원문 열기·다운로드');
    } else {
      appendLink(item, file.source, '공식 목록에서 받기');
    }
  }
}

async function init() {
  const catalogRequest = readData(new URL('./catalog.json', import.meta.url)).catch(() => null);
  const [{ agencies }, links, catalog] = await Promise.all([
    readData(new URL('agency_registry.json', dataRoot)),
    readData(new URL('budget_links.json', dataRoot)),
    catalogRequest,
  ]);
  const officialLinks = new Map(links.map(link => [link.agency_id, link]));
  const indexed = new Map();
  const years = new Set();
  let checkedAt = '';
  for (const edition of Object.values(catalog?.entries ?? {})) {
    const editions = indexed.get(edition.agency) ?? [];
    editions.push(edition);
    indexed.set(edition.agency, editions);
    years.add(edition.year);
    if (edition.checkedAt > checkedAt) checkedAt = edition.checkedAt;
  }

  const regionCodes = [...new Set(agencies.map(agency => agency.region_code))];
  for (const code of regionCodes) {
    regionFilter.add(new Option(regionNames[code] ?? code, code));
  }
  for (const year of [...years].sort((left, right) => right - left)) {
    yearFilter.add(new Option(`${year}년`, year));
  }
  if (!years.size) yearFilter.add(new Option('전체', ''));

  catalogStatus.textContent = checkedAt
    ? `목록 최근 확인 ${checkedAt.slice(0, 10)} · 파일 링크를 찾지 못한 경우 기관의 공식 목록에서 확인할 수 있습니다.`
    : '파일 목록을 불러오지 못했습니다. 기관 공식 홈페이지에서 예산서를 확인할 수 있습니다.';

  function render() {
    const region = regionFilter.value;
    const year = Number(yearFilter.value);
    const approval = approvalFilter.value;
    const query = normalized(agencyFilter.value);
    const fileQuery = normalized(fileFilter.value);
    const matches = [];

    for (const agency of agencies) {
      const name = normalized(agency.name);
      const regionName = normalized(regionNames[agency.region_code] ?? '');
      if (region && agency.region_code !== region) continue;
      if (!name.includes(query) && !(regionName + name).includes(query)) continue;

      const related = (indexed.get(agency.id) ?? []).filter(edition =>
        edition.year === year && (!approval || edition.approval === approval));
      const editions = related.map(edition => ({
        ...edition,
        files: edition.files.filter(file => normalized(`${file.label} ${file.name}`).includes(fileQuery)),
      })).filter(edition => edition.files.length);
      const fileCount = editions.reduce((sum, edition) => sum + edition.files.length, 0);
      if (fileQuery && !fileCount) continue;
      matches.push({ agency, editions, fileCount });
    }
    matches.sort((left, right) => Number(Boolean(right.fileCount)) - Number(Boolean(left.fileCount)));

    const body = document.createDocumentFragment();
    for (const { agency, editions, fileCount } of matches) {
      const row = body.appendChild(document.createElement('tr'));
      const agencyName = row.insertCell();
      const district = agencyName.appendChild(document.createElement('small'));
      district.textContent = regionNames[agency.region_code] ?? agency.region_code;
      const name = agencyName.appendChild(document.createElement('strong'));
      name.textContent = agency.name;
      const source = row.insertCell();
      if (fileCount) {
        const detail = source.appendChild(document.createElement('details'));
        detail.open = matches.length === 1;
        const summary = detail.appendChild(document.createElement('summary'));
        summary.textContent = `예산서 파일 ${fileCount}개`;
        for (const edition of editions) addEdition(detail, edition);
      } else {
        const note = source.appendChild(document.createElement('div'));
        note.className = 'instructions';
        note.textContent = '선택한 조건에서 파일 링크 미확인';
      }
      const budget = officialLinks.get(agency.id);
      appendLink(source, budget?.url ?? agency.homepage_url, budget ? '기관 예산서 목록' : '기관 홈페이지');
    }
    rows.replaceChildren(body);
    table.hidden = matches.length === 0;
    const total = matches.reduce((sum, entry) => sum + entry.fileCount, 0);
    count.textContent = matches.length
      ? `지자체 ${matches.length}곳 · 확인한 파일 링크 ${total}개`
      : '검색 조건에 맞는 지자체 또는 예산서 파일이 없습니다.';
  }

  for (const filter of [yearFilter, regionFilter, agencyFilter, approvalFilter, fileFilter]) {
    filter.addEventListener('input', render);
    filter.disabled = filter === yearFilter && !years.size;
  }
  render();
}

init().catch(() => {
  count.textContent = '기관 목록을 불러오지 못했습니다. 페이지를 새로고침해 주세요.';
});
