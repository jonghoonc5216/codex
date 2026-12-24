"use strict";

const byId = (id) => document.getElementById(id);
const number = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 1 });
const maxSize = 64 * 1024 * 1024;
const published = location.origin === "https://jonghoonc5216.github.io";
const apiBase = published ? "http://127.0.0.1:8765" : "";
const state = {
  connected: false, launching: false, rememberedKey: false, savingKey: false,
  file: null, token: null, busy: false, regions: [], preview: null,
};
const canvas = byId("map");
const view = { zoom: 1, x: 0, y: 0, pointer: null };

function showStatus(text, kind = "") {
  const status = byId("status");
  status.textContent = text;
  status.className = kind ? `status ${kind}` : "status";
  status.hidden = !text;
}

function hasCredentials() {
  return Boolean(byId("apiKey").value.trim()) || byId("useSaved").checked
    || (state.rememberedKey && byId("rememberKey").checked);
}

function refreshControls() {
  const busy = state.busy || state.savingKey;
  byId("file").disabled = state.busy;
  byId("analyze").disabled = busy || !state.connected || !state.file;
  byId("resolve").disabled = busy || !state.connected || !state.regions.length || !hasCredentials();
  byId("generate").disabled = busy || !state.connected || !state.regions.length || !hasCredentials()
    || state.regions.some(({ input }) => !/^\d{10}$/.test(input.value));
  for (const id of ["useSaved", "rememberKey", "apiKey", "domain", "outputName"]) {
    byId(id).disabled = busy;
  }
  for (const { input } of state.regions) input.disabled = state.busy;
  byId("keyLabel").hidden = byId("useSaved").checked;
  byId("apiKey").placeholder = state.rememberedKey && byId("rememberKey").checked
    ? "이 PC에 저장된 키 사용" : "개인 API 키 입력";
}

function authFields() {
  return {
    apiKey: byId("useSaved").checked ? "" : byId("apiKey").value,
    useSaved: byId("useSaved").checked,
    useStored: state.rememberedKey && byId("rememberKey").checked,
    domain: byId("domain").value,
    overrideDomain: byId("domain").dataset.edited === "true",
  };
}

function keyMessage(message = "") {
  byId("keyStatus").textContent = message || (state.rememberedKey
    ? "이 PC에 저장됨 · 새 키를 입력하면 갱신"
    : "현재 Windows 사용자 계정에 저장");
}

async function saveKeyPreference() {
  if (state.savingKey) return;
  const checkbox = byId("rememberKey");
  const remember = checkbox.checked;
  if (remember ? !hasCredentials() : !state.rememberedKey) {
    keyMessage(remember ? "키를 입력하면 저장합니다." : "");
    refreshControls();
    return;
  }
  if (!state.connected) {
    if (!remember) checkbox.checked = state.rememberedKey;
    keyMessage("PC 도구 연결 후 키 저장 설정을 바꿀 수 있습니다.");
    refreshControls();
    return;
  }
  state.savingKey = true;
  refreshControls();
  try {
    const result = await post("/api/key-preference", { ...authFields(), remember });
    state.rememberedKey = result.rememberedKey;
    if (remember) {
      byId("apiKey").value = "";
      byId("useSaved").checked = false;
      delete byId("domain").dataset.edited;
    }
    keyMessage(remember ? "" : "이 PC에 저장된 웹 버전 키를 지웠습니다.");
  } catch (error) {
    checkbox.checked = state.rememberedKey;
    keyMessage(error instanceof TypeError ? "PC 도구에 연결한 다음 다시 시도하세요." : error.message);
  } finally {
    state.savingKey = false;
    refreshControls();
  }
}

async function post(url, data) {
  const upload = data instanceof File;
  const response = await fetch(apiBase + url, {
    method: "POST",
    headers: {
      "X-Cadastral-Request": "1",
      "Content-Type": upload ? "application/octet-stream" : "application/json",
    },
    body: upload ? data : JSON.stringify(data),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

async function run(message, action) {
  if (state.busy) return;
  state.busy = true;
  refreshControls();
  const started = performance.now();
  showStatus(message, "working");
  const timer = setInterval(() => {
    const seconds = Math.floor((performance.now() - started) / 1000);
    showStatus(`${message} (${seconds}초)`, "working");
  }, 1000);
  try {
    await action();
  } catch (error) {
    if (error instanceof TypeError && published) {
      state.connected = false;
      showConnection();
    }
    showStatus(error instanceof TypeError
      ? "로컬 프로그램에 연결할 수 없습니다. 실행 창을 확인해주세요."
      : error.message, "error");
  } finally {
    clearInterval(timer);
    state.busy = false;
    refreshControls();
  }
}

function warnings(id, messages) {
  const details = byId(id);
  const list = details.querySelector("ul");
  list.replaceChildren(...messages.map((message) => {
    const item = document.createElement("li");
    item.textContent = message;
    return item;
  }));
  details.hidden = !messages.length;
  details.open = false;
}

function updateMap() {
  canvas.hidden = !state.preview;
  byId("mapPlaceholder").hidden = Boolean(state.preview);
  byId("mapTools").hidden = !state.preview;
  byId("mapNote").textContent = state.preview?.limited
    ? "도면이 커서 미리보기에는 일부 경계만 표시합니다."
    : "구역계와 편입 필지 경계를 확인합니다.";
  fitMap();
}

function renderAnalysis(result) {
  state.token = result.token;
  state.preview = result.preview;
  byId("results").hidden = true;
  const note = byId("regionNote");
  const unassigned = byId("unassigned");
  const rows = byId("regionRows");
  const { summary } = result;
  byId("siteCount").textContent = number.format(summary.site_count);
  byId("parcelCount").textContent = number.format(summary.included_count);
  byId("regionCount").textContent = number.format(result.regions.length);
  note.textContent = result.regions.length
    ? "법정동코드 10자리 확인 또는 직접 입력"
    : "행정구역을 배정하지 못했습니다. 도면의 연속도_행정구역_리 레이어를 확인하세요.";
  unassigned.hidden = !summary.missing_admin_count;
  unassigned.textContent = `행정구역을 배정하지 못한 필지가 ${number.format(summary.missing_admin_count)}개 있습니다.`;
  rows.replaceChildren();
  state.regions = result.regions.map((region) => {
    const row = rows.insertRow();
    row.insertCell().textContent = region.name;
    row.insertCell().textContent = `${number.format(region.count)}필지`;
    const input = document.createElement("input");
    input.className = "code";
    input.type = "text";
    input.inputMode = "numeric";
    input.maxLength = 10;
    input.placeholder = "10자리 입력";
    input.value = region.code;
    input.setAttribute("aria-label", `${region.name} 법정동코드`);
    input.addEventListener("input", () => {
      input.value = input.value.replace(/[^0-9]/g, "");
      input.dataset.edited = "true";
      refreshControls();
    });
    row.insertCell().append(input);
    return { name: region.name, input };
  });
  byId("regionTable").hidden = !state.regions.length;
  warnings("codeWarnings", []);
  updateMap();
  showStatus(`도면 분석 완료 · 편입 필지 ${number.format(summary.included_count)}개`);
}

function setFile(file) {
  if (!file || state.busy) return;
  if (!/\.dxf$/i.test(file.name) || !file.size || file.size > maxSize) {
    showStatus("64MB 이하의 DXF 파일을 선택해주세요.", "error");
    return;
  }
  state.file = file;
  state.token = null;
  state.regions = [];
  state.preview = null;
  byId("fileName").textContent = file.name;
  byId("fileHint").textContent = `${number.format(file.size / 1024)} KB · 클릭해서 변경`;
  byId("regionTable").hidden = true;
  byId("unassigned").hidden = true;
  byId("results").hidden = true;
  byId("regionRows").replaceChildren();
  byId("regionNote").textContent = "분석 후 법정동코드 10자리 확인";
  for (const id of ["siteCount", "parcelCount", "regionCount"]) byId(id).textContent = "—";
  warnings("codeWarnings", []);
  showStatus("");
  updateMap();
  refreshControls();
}

function renderResults(result) {
  const { files, summary } = result;
  const failed = summary.lookups - summary.matched;
  const parts = [
    `조서 ${number.format(summary.sheets)}개 시트, ${number.format(summary.rows)}개 행`,
    `완전 ${number.format(summary.full)} / 부분 ${number.format(summary.partial)}`,
    `V-World ${number.format(summary.matched)}/${number.format(summary.lookups)}건 조회`,
    `${number.format(summary.elapsed)}초 소요`,
  ];
  if (failed) parts.push(`미조회 ${number.format(failed)}건`);
  byId("resultNote").textContent = parts.join(" · ");
  const zipDownload = byId("zipDownload");
  setDownload(zipDownload, files.zip);
  const names = { xlsx: "편입토지조서", review: "지적검토 도면", owner: "소유자별현황도", land: "지목별현황도" };
  const list = byId("downloadList");
  list.replaceChildren(...Object.entries(names).map(([kind, label]) => {
    const item = document.createElement("li");
    const link = document.createElement("a");
    setDownload(link, files[kind]);
    link.textContent = label;
    const extension = document.createElement("strong");
    extension.textContent = `${kind === "xlsx" ? "XLSX" : "DXF"} ↓`;
    link.append(extension);
    item.append(link);
    return item;
  }));
  warnings("resultWarnings", result.warnings);
  byId("results").hidden = false;
  showStatus("신규 파일 4개를 생성했습니다.");
  byId("results").scrollIntoView({ block: "nearest" });
}

function setDownload(link, file) {
  link.href = apiBase + file.url;
  link.download = file.name;
  link.onclick = published ? (event) => {
    event.preventDefault();
    run("결과 파일을 읽고 있습니다.", async () => {
      const response = await fetch(link.href, { headers: { "X-Cadastral-Request": "1" } });
      if (!response.ok) throw new Error((await response.json()).error);
      const objectUrl = URL.createObjectURL(await response.blob());
      const download = document.createElement("a");
      download.href = objectUrl;
      download.download = file.name;
      document.body.append(download);
      download.click();
      download.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 30000);
      showStatus("");
    });
  } : null;
}

function fitMap() {
  view.zoom = 1;
  view.x = 0;
  view.y = 0;
  drawMap();
}

function drawMap() {
  const geometry = state.preview;
  if (!geometry) return;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (!width || !height) return;
  const density = Math.min(devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * density);
  canvas.height = Math.round(height * density);
  const ctx = canvas.getContext("2d");
  ctx.setTransform(density, 0, 0, density, 0, 0);
  const scale = view.zoom * Math.min(width / Math.max(geometry.width + 0.34, 0.4),
    height / Math.max(geometry.height + 0.34, 0.4));
  const originX = (width - geometry.width * scale) / 2 + view.x;
  const originY = (height - geometry.height * scale) / 2 + view.y;

  function polygon(points, stroke, fill, lineWidth) {
    if (points.length < 3) return;
    ctx.beginPath();
    ctx.moveTo(originX + points[0][0] * scale, originY + points[0][1] * scale);
    for (const [x, y] of points.slice(1)) ctx.lineTo(originX + x * scale, originY + y * scale);
    ctx.closePath();
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lineWidth;
    ctx.stroke();
  }

  for (const parcel of geometry.parcels) {
    if (!parcel.included) polygon(parcel.points, "#91a99b", "#f3f7f0aa", 0.8);
  }
  for (const parcel of geometry.parcels) {
    if (parcel.included) polygon(parcel.points, "#527b54", "#b7d994c9", 1);
  }
  for (const points of geometry.sites) polygon(points, "#245d40", null, 2.4);
}

function zoom(factor) {
  view.zoom = Math.max(0.35, Math.min(12, view.zoom * factor));
  drawMap();
}

const drop = byId("drop");
drop.addEventListener("dragover", (event) => {
  event.preventDefault();
  if (!state.busy) drop.classList.add("is-dragging");
});
drop.addEventListener("dragleave", () => drop.classList.remove("is-dragging"));
drop.addEventListener("drop", (event) => {
  event.preventDefault();
  drop.classList.remove("is-dragging");
  setFile(event.dataTransfer.files[0]);
});
byId("file").addEventListener("change", (event) => {
  setFile(event.target.files[0]);
  event.target.value = "";
});
byId("useSaved").addEventListener("change", () => {
  refreshControls();
  if (byId("rememberKey").checked && byId("useSaved").checked) saveKeyPreference();
});
byId("rememberKey").addEventListener("change", saveKeyPreference);
byId("apiKey").addEventListener("input", refreshControls);
byId("apiKey").addEventListener("change", () => {
  if (byId("rememberKey").checked && byId("apiKey").value.trim()) saveKeyPreference();
});
byId("domain").addEventListener("change", () => {
  byId("domain").dataset.edited = "true";
  if (byId("rememberKey").checked && hasCredentials()) saveKeyPreference();
});
byId("zoomIn").addEventListener("click", () => zoom(1.25));
byId("zoomOut").addEventListener("click", () => zoom(0.8));
byId("fitMap").addEventListener("click", fitMap);
new ResizeObserver(drawMap).observe(byId("drawing"));
canvas.addEventListener("pointerdown", (event) => {
  if (view.pointer !== null || event.button !== 0) return;
  view.pointer = event.pointerId;
  canvas.setPointerCapture(event.pointerId);
  canvas.classList.add("is-panning");
});
canvas.addEventListener("pointermove", (event) => {
  if (view.pointer !== event.pointerId) return;
  view.x += event.movementX;
  view.y += event.movementY;
  drawMap();
});
canvas.addEventListener("lostpointercapture", () => {
  view.pointer = null;
  canvas.classList.remove("is-panning");
});

byId("analyze").addEventListener("click", () => run("DXF에서 구역계와 편입 필지를 읽고 있습니다.", async () => {
  renderAnalysis(await post("/api/analysis", state.file));
}));
byId("resolve").addEventListener("click", () => run("V-World에서 법정동코드를 조회하고 있습니다.", async () => {
  const result = await post(`/api/work/${state.token}/codes`, authFields());
  for (const { name, input } of state.regions) {
    if (result.codes[name] && (!input.value || input.dataset.edited !== "true")) input.value = result.codes[name];
  }
  warnings("codeWarnings", result.warnings);
  const count = state.regions.filter(({ input }) => /^\d{10}$/.test(input.value)).length;
  showStatus(`법정동코드 ${count}/${state.regions.length}개 입력됨${result.warnings.length ? " · 자동 확인 메시지를 확인하세요." : ""}`);
}));
byId("generate").addEventListener("click", () => run("V-World 조회 후 엑셀과 DXF를 작성하고 있습니다.", async () => {
  const codes = Object.fromEntries(state.regions.map(({ name, input }) => [name, input.value]));
  const result = await post(`/api/work/${state.token}/generate`, {
    ...authFields(), codes, outputName: byId("outputName").value,
  });
  renderResults(result);
}));

function showConnection(message = "") {
  const label = byId("connectionLabel");
  label.lastChild.textContent = state.connected ? " PC 도구 연결 완료"
    : state.launching ? " PC 도구 연결 확인 중…" : " PC 도구 연결 필요";
  const help = byId("connectionHelp");
  help.textContent = message;
  help.hidden = !published || !message;
  const launch = byId("launchTool");
  launch.hidden = !published;
  launch.setAttribute("aria-disabled", String(state.launching || state.connected));
}

async function connect() {
  try {
    const response = await fetch(apiBase + "/api/config", {
      headers: { "X-Cadastral-Request": "1" },
      signal: AbortSignal.timeout(2000),
    });
    if (!response.ok) throw new Error();
    const info = await response.json();
    if (info.app !== "l-jijeok-pc" || info.protocol !== 2) throw new Error();
    state.connected = true;
    state.rememberedKey = info.rememberedKey === true;
    byId("savedLabel").hidden = !info.savedKey;
    if (state.rememberedKey) byId("rememberKey").checked = true;
    if (!info.savedKey) byId("useSaved").checked = false;
    keyMessage();
    showStatus("");
    if (!state.rememberedKey && byId("rememberKey").checked && hasCredentials()) saveKeyPreference();
    return true;
  } catch {
    state.connected = false;
    if (!published) showStatus("PC 도구 실행 창을 확인해주세요.", "error");
    return false;
  } finally {
    refreshControls();
  }
}

byId("launchTool").addEventListener("click", (event) => {
  if (state.launching || state.connected) {
    event.preventDefault();
    return;
  }
  state.launching = true;
  showConnection("브라우저에서 열기를 선택하고 로컬 연결 권한을 요청하면 허용하세요.");
  const waitForTool = async () => {
    const deadline = Date.now() + 24000;
    do {
      await new Promise((done) => setTimeout(done, 900));
      if (await connect()) break;
    } while (Date.now() < deadline);
    state.launching = false;
    showConnection(state.connected ? "" : "이 PC의 웹 실행 등록과 브라우저의 로컬 연결 권한을 확인하세요.");
  };
  waitForTool();
});
showConnection();
connect().then((connected) => {
  if (!state.launching) showConnection(connected ? "" : "PC 도구 실행을 누르고 브라우저에서 열기를 선택하세요.");
});
