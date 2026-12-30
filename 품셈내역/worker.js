const runtime = 'https://cdn.jsdelivr.net/pyodide/v0.29.3/full/';
let engine, spreadsheet, pdfReader, builtInTemplate;

async function init() {
  importScripts(runtime + 'pyodide.js');
  const python = await loadPyodide({ indexURL: runtime });
  await Promise.all(['converter.py', 'browser_engine.py', 'catalog.py', 'catalog_tables.py', 'national_catalog.py', 'field_catalog.py', 'quantity_catalog.py', 'traffic_catalog.py', 'fee-rules.json', 'company-format.json'].map(async name => {
    const url = new URL(name, self.location.href);
    url.search = self.location.search;
    const response = await fetch(url);
    if (!response.ok) throw new Error('변환 코드 파일을 불러오지 못했습니다.');
    python.FS.writeFile('/' + name, new Uint8Array(await response.arrayBuffer()));
  }));
  python.runPython('import sys; sys.path.insert(0, "/"); import browser_engine');
  return python;
}

async function install(python, packages, dependencies = []) {
  await python.loadPackage(['micropip', ...dependencies]);
  await python.runPythonAsync(`import micropip
await micropip.install(${JSON.stringify(packages)}, deps=False)`);
}

async function loadBuiltInTemplate() {
  const url = new URL('./workbook-templates.zip', self.location.href);
  url.search = self.location.search;
  const response = await fetch(url);
  if (!response.ok) throw new Error('내장 엑셀 양식을 불러오지 못했습니다.');
  return new Uint8Array(await response.arrayBuffer());
}

self.onmessage = async ({data}) => {
  let python;
  try {
    if (!engine) self.postMessage({kind:'progress', percent:0, message:'변환 엔진 준비 중'});
    engine ??= init().catch(error => { engine = undefined; throw error; });
    python = await engine;
    if (data.kind !== 'template') {
      spreadsheet ??= install(python, ['openpyxl==3.1.5', 'et_xmlfile==2.0.0'])
        .catch(error => { spreadsheet = undefined; throw error; });
      await spreadsheet;
    }
    if ((data.kind === 'catalog' && !['disaster','survey','geotechnical'].includes(data.standard)) || data.files?.length) {
      if (!pdfReader) self.postMessage({kind:'progress', percent:0, message:'PDF 분석 도구 준비 중'});
      pdfReader ??= install(python, ['pdfminer.six==20260107', 'pdfplumber==0.11.10'], ['cryptography', 'charset-normalizer'])
        .catch(error => { pdfReader = undefined; throw error; });
      await pdfReader;
    }
  } catch (error) {
    console.error(error);
    self.postMessage({kind:'error', message:'변환 엔진을 불러오지 못했습니다. 인터넷 연결을 확인하고 다시 시도해 주세요.'});
    return;
  }
  try {
    python.globals.set('web_progress', (percent, message) => self.postMessage({kind:'progress', percent, message}));
    if (data.manual) python.FS.writeFile('/manual.pdf', new Uint8Array(await data.manual.arrayBuffer()));
    if (data.kind === 'catalog') {
      python.globals.set('web_standard',data.standard);
      python.globals.set('web_baseline',JSON.stringify(data.baseline ?? {}));
      const result = JSON.parse(python.runPython('browser_engine.inspect_catalog(web_progress, web_standard, web_baseline)'));
      self.postMessage(result.error ? {kind:'error', message:result.error} : {kind:'catalog', result});
      return;
    }
    const builtIn = !data.template;
    let templateBytes;
    if (builtIn) {
      builtInTemplate ??= loadBuiltInTemplate().catch(error => { builtInTemplate = undefined; throw error; });
      try {
        templateBytes = await builtInTemplate;
      } catch {
        self.postMessage({kind:'error', message:'내장 엑셀 양식을 불러오지 못했습니다. 연결을 확인하고 다시 시도해 주세요.'});
        return;
      }
    } else {
      templateBytes = new Uint8Array(await data.template.arrayBuffer());
    }
    python.FS.writeFile('/templates.zip', templateBytes);
    if (data.kind === 'template') {
      const result = JSON.parse(python.runPython('browser_engine.inspect_templates()'));
      self.postMessage(result.error ? {kind:'error', message:result.error} : {kind:'template'});
      return;
    }
    for (let i = 0; i < data.files.length; i += 1) {
      python.FS.writeFile('/input-' + i, new Uint8Array(await data.files[i].arrayBuffer()));
    }
    python.globals.set('web_request', JSON.stringify({
      options:data.options, names:data.files.map(file => file.name), sections:data.sections, built_in_template:builtIn,
    }));
    const result = JSON.parse(python.runPython('browser_engine.convert(web_request, web_progress)'));
    if (result.error) {
      self.postMessage({kind:'error', message:result.error});
    } else {
      const bytes = python.FS.readFile('/result.xlsx');
      self.postMessage({kind:'done', bytes, ...result}, [bytes.buffer]);
    }
  } catch (error) {
    console.error(error);
    self.postMessage({kind:'error', message:'엑셀을 만들지 못했습니다. 입력 항목을 확인하고 다시 시도해 주세요.'});
  } finally {
    for (const key of ['web_progress','web_request','web_standard','web_baseline']) {
      if (python.globals.has(key)) python.globals.delete(key);
    }
    for (const name of ['/manual.pdf', '/templates.zip', '/result.xlsx', ...(data.files || []).map((_, i) => '/input-' + i)]) {
      if (python.FS.analyzePath(name).exists) python.FS.unlink(name);
    }
  }
};
