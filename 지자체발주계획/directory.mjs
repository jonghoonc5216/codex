const dataRoot = new URL('./budget_search/app/', import.meta.url);
const regionNames = {
  '11': '서울', '26': '부산', '27': '대구', '28': '인천', '29': '광주', '30': '대전',
  '31': '울산', '36': '세종', '41': '경기', '43': '충북', '44': '충남', '46': '전남',
  '47': '경북', '48': '경남', '50': '제주', '51': '강원', '52': '전북', 'JG': '전남·광주',
};
const regionFilter = document.querySelector('#region');
const agencyFilter = document.querySelector('#agency');
const count = document.querySelector('#result-count');
const table = document.querySelector('#agency-table');
const rows = document.querySelector('#agency-rows');

async function readData(name) {
  const response = await fetch(new URL(name, dataRoot));
  if (!response.ok) throw new Error(String(response.status));
  return response.json();
}

function appendLink(cell, href, label) {
  if (!/^https?:\/\//i.test(href)) return false;
  const link = document.createElement('a');
  link.href = href;
  link.textContent = label;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  cell.append(link);
  return true;
}

function normalizeName(value) {
  return value.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
}

async function init() {
  const [{ agencies, asof }, links] = await Promise.all([
    readData('agency_registry.json'),
    readData('budget_links.json'),
  ]);
  const byAgency = new Map(links.map(link => [link.agency_id, link]));
  const regions = [...new Set(agencies.map(agency => agency.region_code))];
  for (const code of regions) {
    regionFilter.add(new Option(regionNames[code] ?? code, code));
  }

  function render() {
    const region = regionFilter.value;
    const query = normalizeName(agencyFilter.value);
    const matches = agencies.filter(agency => {
      const name = normalizeName(agency.name);
      const regionName = normalizeName(regionNames[agency.region_code] ?? '');
      return (!region || agency.region_code === region) &&
        (name.includes(query) || (regionName + name).includes(query));
    });

    const body = document.createDocumentFragment();
    for (const agency of matches) {
      const row = body.appendChild(document.createElement('tr'));
      row.insertCell().textContent = regionNames[agency.region_code] ?? agency.region_code;
      row.insertCell().textContent = agency.name;
      const source = row.insertCell();
      const budget = byAgency.get(agency.id);
      if (!appendLink(source, budget?.url, budget?.label || '예산서')) {
        appendLink(source, agency.homepage_url, '기관 홈페이지');
      }
    }
    rows.replaceChildren(body);
    table.hidden = matches.length === 0;
    count.textContent = matches.length
      ? `${matches.length}개 기관 · 목록 기준일 ${asof}`
      : '검색 조건에 맞는 기관이 없습니다.';
  }

  regionFilter.addEventListener('change', render);
  agencyFilter.addEventListener('input', render);
  regionFilter.disabled = false;
  agencyFilter.disabled = false;
  render();
}

init().catch(() => {
  count.textContent = '기관 목록을 불러오지 못했습니다. 페이지를 새로고침해 주세요.';
});
