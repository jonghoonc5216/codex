'use strict';

const pcHelp = document.getElementById('pcHelp');
const showPcHelp = () => {
  if (!pcHelp.open) pcHelp.showModal();
};

document.getElementById('openPcHelp').addEventListener('click', showPcHelp);

// Show the local entry point before the desktop app's input checks run.
for (const id of [
  'inspectPages', 'checkPublication', 'collectPublished',
  'search', 'research', 'exportSelected', 'exportAll',
]) {
  document.getElementById(id).addEventListener('click', (event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
    showPcHelp();
  }, { capture: true });
}

async function budgetPagesApi(path, method) {
  if (method === 'GET' && path === '/api/state') {
    const response = await fetch('./catalog/public-state.json');
    if (!response.ok) {
      document.getElementById('connection').textContent = '공개 현황 로드 실패';
      throw new Error('전국 기관 공개 현황을 불러오지 못했습니다. 화면을 새로고침하세요.');
    }
    return response.json();
  }

  showPcHelp();
  throw new Error('내 PC에서 예산서 프로그램을 실행해 주세요.');
}
