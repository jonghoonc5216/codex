"use strict";

const byId = (id) => document.getElementById(id);
const number = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 1 });
const maxSize = 64 * 1024 * 1024;
const published = location.origin === "https://jonghoonc5216.github.io";
const apiBase = published ? "http://127.0.0.1:8769" : "";
const state = {
  connected: false, launching: false, rememberedKey: false, savingKey: false,
  outdatedTool: false,
  file: null, token: null, busy: false, regions: [], preview: null, summary: {},
  selected: new Set(), excluded: new Set(), included: new Set(), cuts: new Map(),
  hatchChoices: [],
};
const canvas = byId("map");
const view = { zoom: 1, x: 0, y: 0, drag: null };
const layerFields = { boundary: "boundaryLayer", parcels: "parcelLayer", labels: "labelLayer", admin: "adminLayer" };

function showStatus(text, kind = "") {
  const status = byId("status");
  status.textContent = text;
  status.className = kind ? `status ${kind}` : "status";
  status.hidden = !text;
}

function hasCredentials() {
  return Boolean(byId("apiKey").value.trim())
    || (state.rememberedKey && byId("rememberKey").checked);
}

function refreshControls() {
  const busy = state.busy || state.savingKey;
  byId("file").disabled = state.busy;
  byId("analyze").disabled = busy || !state.connected || !state.file;
  byId("resolve").disabled = busy || !state.connected || !state.regions.length || !hasCredentials();
  byId("generate").disabled = busy || !state.connected || !state.regions.length || !hasCredentials()
    || state.regions.some(({ input }) => !/^\d{10}$/.test(input.value));
  for (const id of ["rememberKey", "apiKey", "outputName", "adminName", "adminScope", "renameSource", "renameName", ...Object.values(layerFields)]) {
    byId(id).disabled = busy;
  }
  for (const { input } of state.regions) input.disabled = state.busy;
  byId("applyLayers").disabled = busy || !state.connected || !state.token;
  const renameSource = byId("renameSource").value;
  const renameName = byId("renameName").value.trim();
  byId("renameLayer").disabled = busy || !state.connected || !state.token
    || !renameSource || !renameName || renameName === renameSource;
  byId("apiKey").placeholder = state.rememberedKey && byId("rememberKey").checked
    ? "이 PC에 저장된 키 사용" : "개인 API 키 입력";
  byId("hatchTemplate").disabled = busy;
  byId("hatchMetres").disabled = busy;
  byId("hatchSplit").disabled = busy || !state.token;
  byId("analyzeHatches").disabled = busy || !state.connected || !state.token || !byId("hatchTemplate").files.length;
  byId("exportHatches").disabled = busy || !state.connected || !state.hatchChoices.some(({ input }) => input.value);
  for (const { input } of state.hatchChoices) input.disabled = busy;
  refreshSelection();
}

function authFields() {
  return {
    apiKey: byId("apiKey").value,
    useStored: state.rememberedKey && byId("rememberKey").checked,
  };
}

function keyMessage(message = "") {
  byId("keyStatus").textContent = message || (state.rememberedKey
    ? "이 PC에 저장됨"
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
    showStatus("PC 도구를 연결한 뒤 키 저장 설정을 바꿔주세요.", "error");
    refreshControls();
    return;
  }
  state.savingKey = true;
  refreshControls();
  try {
    const result = await post("/api/key-preference", { ...authFields(), remember });
    state.rememberedKey = result.rememberedKey;
    if (remember) byId("apiKey").value = "";
    keyMessage(remember ? "" : "이 PC에 저장된 웹 버전 키를 지웠습니다.");
  } catch (error) {
    checkbox.checked = state.rememberedKey;
    const message = error instanceof TypeError ? "PC 도구에 연결한 다음 다시 시도하세요." : error.message;
    keyMessage(message);
    showStatus(message, "error");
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
      ? "PC 도구에 연결할 수 없습니다. 상단의 PC 도구 실행을 확인해주세요."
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
  byId("parcelTools").hidden = !state.preview;
  byId("mapNote").textContent = state.preview?.limited
    ? "도면이 커서 미리보기에는 일부 경계와 문자만 표시합니다."
    : "구역계와 편입 필지 경계를 확인합니다.";
  fitMap();
}

function renderLayers(layers, roles) {
  for (const [role, id] of Object.entries(layerFields)) {
    const select = byId(id);
    const options = [];
    if (role === "boundary") options.push(new Option("자동 인식 (구역계)", ""));
    if (role === "admin") options.push(new Option("도면 레이어 사용 안 함", ""));
    for (const layer of layers) {
      if ((role === "labels" && !layer.texts) || (["boundary", "parcels"].includes(role) && !layer.polylines)) continue;
      if (role === "admin" && !layer.texts) continue;
      options.push(new Option(layer.name, layer.name));
    }
    if (!options.some((option) => option.value === roles[role])) {
      options.unshift(new Option(roles[role] + " (도면에 없음)", roles[role]));
    }
    select.replaceChildren(...options);
    select.value = roles[role];
  }
  const rows = layers.map((layer) => {
    const row = document.createElement("li");
    const title = document.createElement("span");
    const detail = document.createElement("small");
    title.textContent = layer.name;
    detail.textContent = layer.polylines || layer.texts ? `${layer.polylines} / ${layer.texts}` : "—";
    detail.title = "폴리라인 / 문자";
    row.append(title, detail);
    return row;
  });
  byId("layerRows").replaceChildren(...rows);
  const split = byId("hatchSplit");
  const previousSplit = split.value;
  split.replaceChildren(new Option("선택 안 함", ""), ...layers
    .filter((layer) => layer.polylines && ![roles.boundary, roles.parcels].includes(layer.name))
    .map((layer) => new Option(layer.name, layer.name)));
  if ([...split.options].some((option) => option.value === previousSplit)) split.value = previousSplit;
  const renameSource = byId("renameSource");
  const previousName = renameSource.value;
  renameSource.replaceChildren(new Option("레이어 선택", ""), ...layers
    .filter((layer) => !["0", "defpoints"].includes(layer.name.toLowerCase()))
    .map((layer) => new Option(layer.name, layer.name)));
  renameSource.value = [...renameSource.options].some((option) => option.value === previousName)
    ? previousName : roles.boundary;
  byId("layerCount").textContent = `레이어 목록 (${number.format(layers.length)})`;
  byId("layerSettings").hidden = false;
  byId("layerPlaceholder").hidden = true;
}

function candidateOptions() {
  const options = state.preview?.parcels || [];
  byId("parcelPicker").replaceChildren(new Option("도면 필지 선택", ""), ...options.map((parcel) => {
    const status = state.excluded.has(parcel.id) ? " (제외)" : parcel.included ? "" : " (주변)";
    return new Option((parcel.label || `필지 ${parcel.id + 1}`) + status, parcel.id);
  }));
}

function refreshSelection() {
  const selected = [...state.selected];
  const active = selected.some((id) => state.included.has(id) && !state.excluded.has(id));
  const excluded = selected.some((id) => state.excluded.has(id));
  const editable = state.connected && !state.busy && state.token;
  byId("parcelSelection").textContent = state.selected.size
    ? `${number.format(state.selected.size)}필지 선택` : "클릭으로 선택 · Shift+클릭으로 추가";
  byId("excludeParcel").disabled = !editable || !active;
  byId("includeParcel").disabled = !editable || !excluded;
  byId("cutParcel").disabled = !editable || !selected.length || selected.every((id) => state.cuts.has(id));
  byId("uncutParcel").disabled = !editable || !selected.some((id) => state.cuts.has(id));
  byId("clearSelection").disabled = !state.selected.size;
  byId("parcelPicker").value = state.selected.size === 1 ? [...state.selected][0] : "";
  const scope = byId("adminScope").value;
  const targetAvailable = scope === "assign-selected" ? active
    : scope === "assign-unassigned" ? state.summary.missing_admin_count : state.summary.included_count;
  byId("assignAdmin").disabled = !editable || !targetAvailable || !byId("adminName").value.trim();
  byId("restoreAdmin").disabled = !editable || !selected.some((id) => state.included.has(id));
}

function renderEditFiles(result) {
  for (const [kind, id] of Object.entries({ drawing: "renamedDownload", cut: "cutDownload" })) {
    const link = byId(id);
    const file = result.editFiles?.[kind];
    link.hidden = !file;
    if (file) setDownload(link, file);
  }
  const area = byId("cutArea");
  area.hidden = !state.cuts.size;
  const cuts = [...state.cuts.values()];
  const inside = cuts.reduce((sum, item) => sum + item.insideArea, 0);
  const outside = cuts.reduce((sum, item) => sum + item.outsideArea, 0);
  area.textContent = `절단 ${number.format(cuts.length)}필지 · CAD 면적 안쪽 ${number.format(inside)} / 바깥쪽 ${number.format(outside)}`;
}

function renderReview(result) {
  state.token = result.token;
  const newDrawing = Object.hasOwn(result, "preview");
  if (newDrawing) {
    state.preview = result.preview;
    state.selected.clear();
    state.included = new Set((state.preview?.parcels || []).filter((parcel) => parcel.included).map((parcel) => parcel.id));
    renderLayers(result.layers, result.roles);
    byId("mapPlaceholderMessage").textContent = result.analysisError || "도면을 분석하면 여기에 표시됩니다.";
  }
  state.excluded = new Set(result.excluded);
  state.cuts = new Map((result.cuts || []).map((cut) => [cut.id, cut]));
  renderEditFiles(result);
  byId("results").hidden = true;
  const note = byId("regionNote");
  const unassigned = byId("unassigned");
  const rows = byId("regionRows");
  const { summary } = result;
  state.summary = summary;
  byId("siteCount").textContent = number.format(summary.site_count);
  byId("parcelCount").textContent = number.format(summary.included_count);
  byId("regionCount").textContent = number.format(result.regions.length);
  byId("excludedCount").textContent = number.format(summary.excluded_count);
  byId("excludedMetric").hidden = !summary.excluded_count;
  byId("excludedLegend").hidden = !summary.excluded_count;
  byId("adminEdit").hidden = !summary.included_count && !summary.excluded_count;
  if (summary.missing_admin_count) byId("adminEdit").open = true;
  note.textContent = result.regions.length
    ? "법정동코드 10자리 확인 또는 직접 입력"
    : summary.included_count ? "행정구역명을 직접 입력해 편입 필지에 배정하세요." : "편입 필지를 분석하면 코드를 확인할 수 있습니다.";
  unassigned.hidden = !summary.missing_admin_count;
  unassigned.textContent = `행정구역을 배정하지 못한 필지가 ${number.format(summary.missing_admin_count)}개 있습니다.`;
  const previousCodes = new Map(state.regions.map(({ name, input }) => [name, input]));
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
    const previous = previousCodes.get(region.name);
    input.value = previous?.value ?? region.code;
    if (previous?.dataset.edited) input.dataset.edited = previous.dataset.edited;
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
  candidateOptions();
  if (newDrawing) updateMap();
  else drawMap();
  refreshControls();
  const editOnly = result.analysisError && state.preview?.parcels.length;
  const message = editOnly ? "편입 필지를 자동 판정하지 못했습니다. 미리보기에서 도형을 선택해 자를 수 있습니다."
    : result.analysisError || `편입 필지 ${number.format(summary.included_count)}개${summary.excluded_count ? ` · 제외 ${number.format(summary.excluded_count)}개` : ""}`;
  showStatus(message, result.analysisError && !editOnly ? "error" : "");
}

function clearHatchResults() {
  state.hatchChoices = [];
  byId("hatchRows").replaceChildren();
  byId("hatchResult").hidden = true;
  byId("hatchDownload").hidden = true;
  byId("hatchTotal").textContent = "";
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
  state.summary = {};
  state.selected.clear();
  state.excluded.clear();
  state.included.clear();
  state.cuts.clear();
  clearHatchResults();
  byId("hatchSplit").value = "";
  renderEditFiles({});
  byId("fileName").textContent = file.name;
  byId("fileHint").textContent = `${number.format(file.size / 1024)} KB · 클릭해서 변경`;
  byId("regionTable").hidden = true;
  byId("unassigned").hidden = true;
  byId("results").hidden = true;
  byId("regionRows").replaceChildren();
  byId("layerSettings").hidden = true;
  byId("renameName").value = "";
  byId("layerRename").open = false;
  byId("layerPlaceholder").hidden = false;
  byId("excludedMetric").hidden = true;
  byId("excludedLegend").hidden = true;
  byId("adminEdit").hidden = true;
  byId("adminEdit").open = false;
  byId("adminName").value = "";
  byId("adminScope").value = "assign-unassigned";
  byId("mapPlaceholderMessage").textContent = "도면을 분석하면 여기에 표시됩니다.";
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

function mapTransform() {
  const geometry = state.preview;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  const scale = view.zoom * Math.min(width / Math.max(geometry.width + 0.34, 0.4),
    height / Math.max(geometry.height + 0.34, 0.4));
  return {
    width, height, scale,
    originX: (width - geometry.width * scale) / 2 + view.x,
    originY: (height - geometry.height * scale) / 2 + view.y,
  };
}

function drawMap() {
  const geometry = state.preview;
  if (!geometry) return;
  const { width, height, scale, originX, originY } = mapTransform();
  if (!width || !height) return;
  const density = Math.min(devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * density);
  canvas.height = Math.round(height * density);
  const ctx = canvas.getContext("2d");
  ctx.setTransform(density, 0, 0, density, 0, 0);

  function polygon(points, stroke, fill, lineWidth, dashed = false, holes = []) {
    if (points.length < 3) return;
    ctx.beginPath();
    for (const ring of [points, ...holes]) {
      if (ring.length < 3) continue;
      ctx.moveTo(originX + ring[0][0] * scale, originY + ring[0][1] * scale);
      for (let i = 1; i < ring.length; i++) {
        const [x, y] = ring[i];
        ctx.lineTo(originX + x * scale, originY + y * scale);
      }
      ctx.closePath();
    }
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill("evenodd");
    }
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lineWidth;
    ctx.setLineDash(dashed ? [5, 4] : []);
    ctx.stroke();
  }

  for (const parcel of geometry.parcels) {
    const selected = state.selected.has(parcel.id);
    const excluded = state.excluded.has(parcel.id);
    const stroke = selected ? "#1862a8" : excluded ? "#aa5e32" : parcel.included ? "#527b54" : "#91a99b";
    const fill = excluded ? "#f7e2cfdb" : parcel.included ? "#b7d994c9" : "#f3f7f0aa";
    polygon(parcel.points, stroke, fill, selected ? 2.4 : 1, excluded);
  }
  for (const cut of state.cuts.values()) {
    for (const [outer, ...holes] of cut.outside) polygon(outer, "#667772", "#d9dfdce3", 1.2, true, holes);
    for (const [outer, ...holes] of cut.inside) polygon(outer, "#176143", "#85c39bdc", 2, false, holes);
  }
  for (const points of geometry.sites) polygon(points, "#c32132", null, 2.5);
  if (byId("showLabels").checked) {
    ctx.font = '600 11px "Malgun Gothic", "Segoe UI", sans-serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    ctx.lineWidth = 3;
    ctx.strokeStyle = "#fffffff0";
    function label(text, point, color) {
      const x = originX + point[0] * scale;
      const y = originY + point[1] * scale;
      if (x < 0 || y < 0 || x > width || y > height) return;
      ctx.fillStyle = color;
      ctx.strokeText(text, x, y);
      ctx.fillText(text, x, y);
    }
    for (const item of geometry.extraLabels) label(item.text, item.point, "#42584b");
    for (let i = geometry.parcels.length - 1; i >= 0; i--) {
      const parcel = geometry.parcels[i];
      if (parcel.labelPoint && parcel.label) {
        label(parcel.label, parcel.labelPoint, state.excluded.has(parcel.id) ? "#844c2e" : "#1e382b");
      }
    }
  }
}

function zoom(factor, x = canvas.clientWidth / 2, y = canvas.clientHeight / 2) {
  const next = Math.max(0.35, Math.min(24, view.zoom * factor));
  const ratio = next / view.zoom;
  const offsetX = x - canvas.clientWidth / 2;
  const offsetY = y - canvas.clientHeight / 2;
  view.x = offsetX - (offsetX - view.x) * ratio;
  view.y = offsetY - (offsetY - view.y) * ratio;
  view.zoom = next;
  drawMap();
}

function selectParcel(id, extend = false) {
  if (!extend) state.selected.clear();
  if (id !== null) {
    if (state.selected.has(id)) state.selected.delete(id);
    else state.selected.add(id);
  }
  refreshSelection();
  drawMap();
}

function parcelAt(clientX, clientY) {
  const rect = canvas.getBoundingClientRect();
  const { scale, originX, originY } = mapTransform();
  const x = (clientX - rect.left - originX) / scale;
  const y = (clientY - rect.top - originY) / scale;
  let closest = null;
  for (const parcel of state.preview.parcels) {
    if (parcel.points.length < 3 || (closest && parcel.area >= closest.area)) continue;
    let inside = false;
    for (let i = 0, j = parcel.points.length - 1; i < parcel.points.length; j = i++) {
      const [xi, yi] = parcel.points[i];
      const [xj, yj] = parcel.points[j];
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
    }
    if (inside) closest = parcel;
  }
  return closest?.id ?? null;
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
byId("rememberKey").addEventListener("change", saveKeyPreference);
byId("apiKey").addEventListener("input", refreshControls);
byId("apiKey").addEventListener("change", () => {
  if (byId("rememberKey").checked && byId("apiKey").value.trim()) saveKeyPreference();
});
byId("zoomIn").addEventListener("click", () => zoom(1.25));
byId("zoomOut").addEventListener("click", () => zoom(0.8));
byId("fitMap").addEventListener("click", fitMap);
new ResizeObserver(drawMap).observe(byId("drawing"));
canvas.addEventListener("wheel", (event) => {
  if (!state.preview) return;
  event.preventDefault();
  const rect = canvas.getBoundingClientRect();
  const units = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? canvas.clientHeight : 1;
  const delta = Math.max(-180, Math.min(180, event.deltaY * units));
  zoom(Math.exp(-delta * 0.0025), event.clientX - rect.left, event.clientY - rect.top);
}, { passive: false });
canvas.addEventListener("pointerdown", (event) => {
  if (view.drag || event.button !== 0 || !state.preview) return;
  view.drag = { id: event.pointerId, x: event.clientX, y: event.clientY, distance: 0 };
  canvas.setPointerCapture(event.pointerId);
});
canvas.addEventListener("pointermove", (event) => {
  const drag = view.drag;
  if (drag?.id !== event.pointerId) return;
  const dx = event.clientX - drag.x;
  const dy = event.clientY - drag.y;
  drag.distance += Math.hypot(dx, dy);
  if (drag.distance < 4) return;
  canvas.classList.add("is-panning");
  view.x += dx;
  view.y += dy;
  drag.x = event.clientX;
  drag.y = event.clientY;
  drawMap();
});
canvas.addEventListener("pointerup", (event) => {
  if (view.drag?.id === event.pointerId && view.drag.distance < 4 && state.preview && !state.busy) {
    selectParcel(parcelAt(event.clientX, event.clientY), event.shiftKey);
  }
});
canvas.addEventListener("lostpointercapture", () => {
  view.drag = null;
  canvas.classList.remove("is-panning");
});

byId("showLabels").addEventListener("change", drawMap);
byId("parcelPicker").addEventListener("change", (event) => selectParcel(event.target.value === "" ? null : Number(event.target.value)));
byId("clearSelection").addEventListener("click", () => selectParcel(null));
byId("adminName").addEventListener("input", refreshSelection);
byId("adminScope").addEventListener("change", refreshSelection);

function updateReview(action) {
  run("편입 필지 재검토 중입니다.", async () => {
    const result = await post(`/api/work/${state.token}/review`, {
      action, selected: [...state.selected].filter((id) => state.included.has(id)), adminName: byId("adminName").value,
    });
    clearHatchResults();
    renderReview(result);
  });
}

byId("excludeParcel").addEventListener("click", () => updateReview("exclude"));
byId("includeParcel").addEventListener("click", () => updateReview("restore"));
byId("assignAdmin").addEventListener("click", () => updateReview(byId("adminScope").value));
byId("restoreAdmin").addEventListener("click", () => updateReview("restore-admin"));

function cutParcels(action) {
  run("구역계 기준으로 필지 경계를 계산하고 있습니다.", async () => {
    renderReview(await post(`/api/work/${state.token}/cut`, { action, selected: [...state.selected] }));
    showStatus(action === "cut" ? "절단 경계를 만들었습니다." : "선택한 필지의 자르기를 취소했습니다.");
  });
}

byId("cutParcel").addEventListener("click", () => cutParcels("cut"));
byId("uncutParcel").addEventListener("click", () => cutParcels("uncut"));
byId("renameSource").addEventListener("change", refreshControls);
byId("renameName").addEventListener("input", refreshControls);
byId("renameLayer").addEventListener("click", () => run("DXF 레이어 이름을 변경하고 있습니다.", async () => {
  const oldName = byId("renameSource").value;
  const newName = byId("renameName").value.trim();
  const result = await post(`/api/work/${state.token}/rename`, { oldName, newName });
  clearHatchResults();
  byId("renameName").value = "";
  renderReview(result);
  byId("renameSource").value = newName;
  if (!result.analysisError) showStatus(`레이어 이름 변경 · ${oldName} → ${newName}`);
}));

function analyzeDrawing() {
  run("DXF에서 구역계와 편입 필지를 읽고 있습니다.", async () => {
    const roles = Object.fromEntries(Object.entries(layerFields).map(([role, id]) => [role, byId(id).value]));
    const result = state.token
      ? await post(`/api/work/${state.token}/layers`, roles)
      : await post("/api/analysis", state.file);
    clearHatchResults();
    renderReview(result);
  });
}

byId("analyze").addEventListener("click", analyzeDrawing);
byId("applyLayers").addEventListener("click", analyzeDrawing);

for (const id of ["hatchTemplate", "hatchMetres", "hatchSplit"]) {
  byId(id).addEventListener("change", () => {
    clearHatchResults();
    refreshControls();
  });
}

byId("analyzeHatches").addEventListener("click", () => run("해치와 구역계, 지적 경계를 교차하고 있습니다.", async () => {
  const template = byId("hatchTemplate").files[0];
  if (!template || !/\.xlsx$/i.test(template.name) || template.size > 16 * 1024 * 1024) {
    throw new Error("16MB 이하의 .xlsx 양식을 선택해주세요.");
  }
  const metres = byId("hatchMetres");
  if (!metres.value || !metres.checkValidity()) throw new Error("도면 1단위당 미터 값을 확인해주세요.");
  const params = new URLSearchParams({ metres: metres.value, split: byId("hatchSplit").value });
  const result = await post(`/api/work/${state.token}/hatch-preview?${params}`, template);
  clearHatchResults();
  const rows = byId("hatchRows");
  const updateSummary = () => {
    const missing = state.hatchChoices.filter(({ input }) => !input.value).length;
    byId("hatchSummary").textContent = `${result.sheet} · ${result.boundary} · 해치 ${result.hatches.length}개 · 미지정 ${missing}개`
      + ` · 공부면적 적용 대상 ${number.format(result.registeredRows)}필지`
      + (result.missingRegisteredRows ? ` · 전체편입 중 공부면적 미확인 ${number.format(result.missingRegisteredRows)}필지` : "")
      + (result.rejected.length ? ` · 중복 제거 ${result.rejected.length}개` : "");
  };
  const options = document.createDocumentFragment();
  options.append(new Option("미지정 · 집계 제외", ""));
  for (const col of result.columns) options.append(new Option(col.label, col.id));
  const sorted = [...result.hatches].sort((a, b) => Number(Boolean(a.column)) - Number(Boolean(b.column)));
  state.hatchChoices = sorted.map((hatch) => {
    const row = rows.insertRow();
    row.insertCell().textContent = `${hatch.id} · ${hatch.layer}`;
    row.insertCell().textContent = hatch.labels.join(", ") || "—";
    row.insertCell().textContent = number.format(hatch.area);
    const input = document.createElement("select");
    input.append(options.cloneNode(true));
    input.setAttribute("aria-label", `해치 ${hatch.id}의 엑셀 시설 열`);
    input.value = hatch.column ?? "";
    row.insertCell().append(input);
    const basis = row.insertCell();
    basis.textContent = hatch.basis;
    input.addEventListener("change", () => {
      basis.textContent = Number(input.value) === hatch.column ? hatch.basis : "직접 지정";
      byId("hatchDownload").hidden = true;
      byId("hatchTotal").textContent = "";
      updateSummary();
      refreshControls();
    });
    return { id: hatch.id, input };
  });
  updateSummary();
  byId("hatchResult").hidden = false;
  showStatus("해치 분석을 완료했습니다. 시설 열을 확인해주세요.");
}));

byId("exportHatches").addEventListener("click", () => run("시설별 편입 엑셀을 작성하고 있습니다.", async () => {
  const mapping = Object.fromEntries(state.hatchChoices.map(({ id, input }) => [id, input.value ? Number(input.value) : null]));
  const result = await post(`/api/work/${state.token}/hatch-export`, { mapping });
  const link = byId("hatchDownload");
  setDownload(link, result.file);
  link.hidden = false;
  const total = result.totals;
  byId("hatchTotal").textContent = `시설 ${total.facilityCount}개 · 필지에 입력한 면적 ${number.format(total.area)}㎡`
    + ` · 전체편입 공부면적 적용 ${number.format(total.registeredRows)}필지`
    + (total.missingRegisteredRows ? ` · 공부면적 미확인 ${number.format(total.missingRegisteredRows)}필지` : "")
    + (total.unassigned ? ` · 미지정 해치 ${total.unassigned}개` : "")
    + " · 배정되지 않은 면적은 엑셀의 해치 면적 검토 시트에서 확인하세요.";
  showStatus("시설별 엑셀을 생성했습니다.");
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
    state.outdatedTool = info.app === "l-jijeok-pc" && info.protocol !== 8;
    if (info.app !== "l-jijeok-pc" || info.protocol !== 8) throw new Error();
    state.connected = true;
    state.rememberedKey = info.rememberedKey === true;
    if (state.rememberedKey) byId("rememberKey").checked = true;
    keyMessage();
    showStatus("");
    if (!state.rememberedKey && byId("rememberKey").checked && hasCredentials()) saveKeyPreference();
    return true;
  } catch {
    state.connected = false;
    if (!published) showStatus("PC 도구 연결을 확인해주세요.", "error");
    return false;
  } finally {
    refreshControls();
  }
}

function launchHelp() {
  return state.outdatedTool ? "이전 PC 도구를 닫고 새 버전으로 웹 실행 연결을 등록하세요."
    : "PC 도구 실행을 누르고 브라우저에서 열기를 선택하세요.";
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
    showConnection(state.connected ? "" : state.outdatedTool ? launchHelp()
      : "이 PC의 웹 실행 등록과 브라우저의 로컬 연결 권한을 확인하세요.");
  };
  waitForTool();
});
showConnection();
connect().then((connected) => {
  if (!state.launching) showConnection(connected ? "" : launchHelp());
});
