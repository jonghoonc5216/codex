# 지자체 발주계획

[지자체 예산서 검색](https://jonghoonc5216.github.io/codex/지자체발주계획/)은 팀의 Windows 예산서 검색 프로그램과 같은 화면을 표시합니다. GitHub Pages에서 지역·기관명·연도별로 기본 공개 현황을 보고 각 기관의 공식 링크를 열 수 있습니다. 웹에 표시되는 공개 현황은 원본 프로그램에 포함된 기관 명부와 게시 확인 기록을 바탕으로 합니다.

## PC에서 수집하고 정리하기

1. 웹에서 Windows 도구 ZIP을 내려받고 전체 파일의 압축을 풉니다.
2. `01-collect.cmd`를 열고 지자체·회계연도·예산 구분을 선택해 원문을 수집합니다.
3. 수집 도구를 종료한 뒤 `02-organize.cmd`를 엽니다. 같은 기관·회계연도·예산 구분을 선택해 저장된 원문을 검색하고 엑셀로 출력할 수 있습니다.

두 도구는 각 Windows 사용자 계정의 `%LOCALAPPDATA%\MunicipalBudgetPlan\data`를 함께 사용합니다. 수집 도구에는 EXE 실행 환경이 포함되어 있습니다. 정리 도구에는 Python 3.12 이상이 필요하며 첫 실행에서 사용자 폴더에 가상환경과 필수 패키지를 설치합니다. 별도 작업 폴더를 사용하는 경우 두 시작 파일에 같은 `BUDGET_DATA_DIR` 값을 전달합니다.

## 공개 화면과 Windows 도구 갱신

웹 빌드는 `pc/budget_search/app/static`의 원본 화면과 스타일을 사용합니다. Pages에서만 쓰이는 연결 버튼과 읽기 전용 자료 연결은 `tools/pages.mjs`에서 적용합니다. 공개 현황을 갱신할 때는 원본의 기관 명부와 게시 확인 기록을 확인하고 이 폴더에서 다음 명령을 실행합니다.

```powershell
python -m pip install -r pc/budget_search/requirements.txt
python tools/build_public_state.py
```

Windows 도구의 내용이 변경된 경우에만 ZIP을 다시 만듭니다.

```powershell
python tools/package_windows.py "C:\경로\지자체_예산서검색_v1.7.exe"
```
