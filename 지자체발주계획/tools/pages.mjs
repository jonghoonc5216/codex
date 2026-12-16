import { copyFile, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

function replaceRequired(source, from, to) {
  if (!source.includes(from)) throw new Error('Municipal budget UI changed: ' + from);
  return source.replace(from, to);
}

export async function buildBudgetPages(source, destination) {
  const original = join(source, 'pc', 'budget_search', 'app', 'static');

  let html = await readFile(join(original, 'index.html'), 'utf8');
  html = replaceRequired(html, 'href="/static/style.css"', 'href="./static/style.css"');
  html = replaceRequired(
    html,
    '<script src="/static/app.js" defer></script>',
    '<link rel="stylesheet" href="./static/pages.css"><script src="./static/pages.js" defer></script><script src="./static/app.js" defer></script>',
  );
  html = replaceRequired(
    html,
    '<span id="connection">연결 중</span>',
    '<div class="budget-pc-links"><span id="connection">공개 현황 불러오는 중</span><div><a href="./download/municipal-budget-tools-win64.zip">PC 도구 다운로드</a><button id="openPcHelp" type="button">PC 프로그램 열기</button></div></div>',
  );
  html = replaceRequired(html, '</body>', `<dialog id="pcHelp" aria-labelledby="pcHelpTitle">
    <h2 id="pcHelpTitle">내 PC에서 예산서 프로그램 실행</h2>
    <p>게시 여부 재확인, 자동수집, 저장 원문 검색과 엑셀 출력은 각자의 PC에서 실행합니다.</p>
    <ol>
      <li><a href="./download/municipal-budget-tools-win64.zip">Windows 도구 ZIP</a>을 내려받고 전체 파일의 압축을 풉니다.</li>
      <li>수집할 때는 <code>01-collect.cmd</code>를 실행합니다. 수집을 마치고 도구를 닫은 뒤 <code>02-organize.cmd</code>를 열면 같은 자료를 검색하고 엑셀로 출력할 수 있습니다.</li>
    </ol>
    <div class="row"><a href="http://127.0.0.1:8000/" target="_blank" rel="noopener noreferrer">실행 중인 PC 프로그램 열기</a><form method="dialog"><button>닫기</button></form></div>
    <p class="muted">실행 중인 프로그램의 포트가 8000과 다르면 실행 시 자동으로 열린 탭을 사용하세요.</p>
  </dialog></body>`);

  let app = await readFile(join(original, 'app.js'), 'utf8');
  // Only the publication build replaces the loopback API.
  const localTransport = app.indexOf('function renderRequestProgress()');
  const nextFunction = app.indexOf('function guard(fn)');
  if (localTransport < 0 || nextFunction <= localTransport) throw new Error('Municipal budget UI transport changed');
  app = app.slice(0, localTransport)
    + "async function api(path,data,method='POST'){ return budgetPagesApi(path,method); }\n"
    + app.slice(nextFunction);
  app = replaceRequired(app, 'const requestOperations=new Map();let operationSequence=0;', '');
  app = replaceRequired(app, 'let state,token,runId', 'let state,runId');
  app = replaceRequired(app, 'state=s;token=s.token;', 'state=s;');
  app = replaceRequired(app, "textContent='로컬 저장소 연결됨'", "textContent='전국 공개 현황'");
  app = replaceRequired(app, "'자료 저장경로: '+s.data_dir", "'예산 원문은 각자의 PC에 저장합니다.'");
  app = replaceRequired(
    app,
    "setInterval(guard(async()=>{if(state?.jobs.some(j=>['대기','실행중'].includes(j.status)))await refresh()}),2500);",
    '',
  );

  await copyFile(join(original, 'style.css'), join(destination, 'static', 'style.css'));
  await writeFile(join(destination, 'index.html'), html, 'utf8');
  await writeFile(join(destination, 'static', 'app.js'), app, 'utf8');
}
