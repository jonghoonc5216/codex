# L-품셈내역 웹

GitHub Pages 경로: [품셈내역](https://jonghoonc5216.github.io/codex/품셈내역/)

1. 사내에서 별도로 제공한 `품셈내역_웹용_양식_v1.3.0.zip`을 준비합니다.
2. 브라우저에서 양식 ZIP을 그대로 선택하고 PDF를 추가합니다.
3. 사업 정보와 면적·계수·노임단가를 확인하고 PDF 순서를 지정합니다.
4. 변환 완료 창에서 엑셀을 내려받습니다. 결과 엑셀은 Excel에서 열 때 산식을 다시 계산합니다.

## 범위

- PDF, 양식, 입력 정보 및 결과는 변환 서버에 업로드하지 않습니다. 변환은 브라우저의 별도 작업 스레드에서 실행됩니다.
- 최초 실행에는 인터넷이 필요합니다. 실행 구성요소를 jsDelivr와 PyPI에서 내려받습니다. 새로고침한 뒤에는 로컬 파일을 다시 선택해야 합니다.
- 스캔 이미지 PDF의 OCR, 로컬 폴더 감시, 저장 폴더 직접 선택은 지원하지 않습니다. 다운로드 위치는 브라우저 설정을 따릅니다.
- PDF는 20개, 합계 50MB까지 등록할 수 있습니다. 사용한 PDF의 표 구조와 엑셀 산출물을 검토한 뒤 업무에 사용하세요.
- 표준품셈 PDF, 회사 양식, 시험 결과, 업무 데이터는 이 저장소에 올리지 않습니다. 웹 앱은 공식 양식 파일의 해시를 확인합니다.

## 유지보수

- `converter.py`는 Windows v1.3.0에서 변환 엔진만 가져온 코드입니다. `python prepare-engine.py <원본 pdf_formula_converter.py 경로>`로 갱신합니다.
- 캐시 없이 로컬 확인: 저장소 루트에서 `node scripts/preview.mjs`를 실행한 후 `http://127.0.0.1:4173/품셈내역/`로 접속합니다.
- Pages 공개 목록은 `public-files.mjs`로 제한합니다.
- 구성요소: [Pyodide 0.29.3](https://github.com/pyodide/pyodide), [pdfplumber 0.11.10](https://github.com/jsvine/pdfplumber), [pdfminer.six 20260107](https://github.com/pdfminer/pdfminer.six), [openpyxl 3.1.5](https://openpyxl.readthedocs.io/), et_xmlfile 2.0.0. 암호화 PDF 처리 의존성과 문자 인코딩 라이브러리는 Pyodide 배포본을 사용합니다.
