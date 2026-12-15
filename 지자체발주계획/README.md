# 지자체 발주계획

[팀 공용 예산서 검색](https://jonghoonc5216.github.io/codex/지자체발주계획/)은 GitHub Pages에서 열립니다. 기관명·지역·파일명으로 공개 자료를 찾고, 회계연도로 확인된 원문을 좁힐 수 있습니다. 예산서 원문은 각 기관의 공식 주소에서 열립니다.

기관 명부는 행정안전부 자료에 행정구역 변경을 반영한 수집 프로그램의 명부입니다. 기관의 예산서 메뉴가 확인된 경우 해당 링크를 사용하고, 나머지는 지방재정365 공시 색인의 링크를 보완에 사용합니다. 2025년 공시 링크의 연도는 색인의 기준이며 새 회계연도 자료가 공개됐는지는 연결된 페이지에서 확인합니다.

- [행정안전부 행정구역 명부](https://www.mois.go.kr/frt/bbs/type001/commonSelectBoardArticle.do?bbsId=BBSMSTR_000000000055&nttId=128138)
- [공공데이터포털의 지방재정365 예산서 링크](https://www.data.go.kr/data/15138708/openapi.do)
- [2025년 지방재정365 링크 공개 색인](https://huggingface.co/datasets/eddmpython/cleangov-local-documents)

원문 목록은 회계연도와 예산 구분을 확인한 공개 문서 링크만 담습니다. 별도 다운로드 양식이 있는 원문은 기관의 공식 목록으로 연결됩니다.

## 수집과 정리

1. 웹에서 Windows 도구 ZIP 전체를 압축 해제합니다.
2. `01-collect.cmd`에서 지자체와 회계연도, 예산 구분을 선택하고 공식 원문을 수집합니다.
3. 수집 도구를 종료하고 `02-organize.cmd`를 엽니다. 같은 기관·회계연도·예산 구분으로 저장된 원문을 검색하고 엑셀로 정리합니다.

두 도구는 각 Windows 사용자 계정의 `%LOCALAPPDATA%\MunicipalBudgetPlan\data`를 함께 사용합니다. 수집 도구는 EXE에 실행 환경이 포함되어 있습니다. 정리 도구에는 Python 3.12 이상이 필요하며 첫 실행에서 사용자 폴더에 별도 가상환경과 필수 패키지를 설치합니다. 기존 사용자 자료 대신 새 작업 폴더를 사용하거나, 자사 PC에서 사용할 이미 지정된 경로가 있으면 두 시작 파일에 동일한 `BUDGET_DATA_DIR`을 전달할 수 있습니다.

## 카탈로그와 배포 파일 갱신

이 폴더에서 실행합니다. 원문 확인 작업은 공식 공개 목록만 읽습니다.

```powershell
python -m pip install -r pc/budget_search/requirements.txt
python tools/build_catalog.py --year 2027
python tools/package_windows.py "C:\경로\지자체_예산서검색_v1.7.exe"
```

`--agency`로 기관을 지정하면 그 기관만 원문 목록을 다시 확인합니다. 웹 빌드는 승인된 정적 파일과 Windows ZIP을 배포합니다. 개인 PC의 예산서 DB, 수집 원문, 검토 내역과 로그는 각각의 PC 저장소에서 관리합니다.
