window.platformTaxonomy = {"departments":{"도시계획부":["도시·군기본계획","도시·군관리계획","지구단위계획","도시·군계획시설","성장관리계획","도시재생·정비계획","비도시지역·개발행위","기초조사·공간분석","인허가·심의 대응","기타 도시계획"],"도시개발부":["개발구상·타당성","도시개발사업","택지·주택단지","산업·물류단지","복합개발·역세권","토지이용·단지계획","기반시설·부지조성","사업성·사업시행","보상·환지·토지공급","인허가·협의 대응","기타 도시개발"],"조경레저부":["공원·녹지계획","도시공원 조성","조경 기본·실시설계","식재·생태복원","경관·공공디자인","관광지·관광단지","레저·휴양시설","체육·골프시설","수변·친수공간","공사비·시방·유지관리","인허가·심의 대응","기타 조경레저"]},"materialTypes":["법령·지침","서식·체크리스트","보고서·작성사례","도면·공간자료","계산·검토자료","협의·심의자료","교육·업무노하우","기타자유"],"boardPolicies":{"공지사항":{"departmentRequired":true,"allowCommon":true,"defaultDepartment":"전체공통","categoryMode":"none","defaultCategory":"전체공지","materialMode":"auto","materialTypes":["공지사항"],"defaultMaterial":"공지사항","hint":"공지사항은 공지 유형으로 자동 분류됩니다."},"프로젝트 공유":{"departmentRequired":true,"allowCommon":false,"categoryMode":"optional","defaultCategory":"프로젝트·개발","materialMode":"required","materialTypes":["프로그램·도구","개발현황","검증요청","업데이트","기타"],"defaultMaterial":"프로그램·도구","hint":"프로젝트 담당 부서와 개발·검증 유형을 선택하세요. 업무분야는 선택 사항입니다."},"나눔 배움터":{"departmentRequired":false,"allowCommon":true,"defaultDepartment":"전체공통","categoryMode":"none","defaultCategory":"나눔·배움","materialMode":"required","materialTypes":["실무질문","AI활용법","프로그램사용법","교육자료","실무노하우","기타"],"hint":"질문·교육·노하우 중 공유 목적에 맞는 유형을 선택하세요."},"아이디어⁺ 제안":{"departmentRequired":false,"allowCommon":true,"defaultDepartment":"전체공통","categoryMode":"none","defaultCategory":"업무개선·개발아이디어","materialMode":"required","materialTypes":["업무개선","자동화제안","기능요청","기타"],"hint":"업무 개선·자동화·기능 요청 중 제안 유형을 선택하세요."},"업무자료실":{"departmentRequired":true,"allowCommon":false,"categoryMode":"required","defaultCategory":"","materialMode":"required","departmentMaterialTypes":{"도시계획부":["법령·지침","서식·체크리스트","보고서·작성사례","도면·공간자료","계산·검토자료","협의·심의자료","기타자유","계획·공간분석"],"도시개발부":["법령·지침","서식·체크리스트","보고서·작성사례","도면·공간자료","계산·검토자료","협의·심의자료","기타자유","사업성·개발계획"],"조경레저부":["법령·지침","서식·체크리스트","보고서·작성사례","도면·공간자료","계산·검토자료","협의·심의자료","기타자유","설계·시방·식재"]},"hint":"담당 부서를 선택하면 해당 부서의 업무분야·자료유형이 표시됩니다."},"자유게시판":{"departmentRequired":false,"allowCommon":true,"defaultDepartment":"전체공통","categoryMode":"none","defaultCategory":"자유이야기","materialMode":"required","materialTypes":["인사·안부","일상 이야기","경험 나눔","정보 나눔","함께해요","기타 이야기"],"defaultMaterial":"일상 이야기","hint":"인사·일상·경험·정보 등 이야기 성격에 맞는 유형을 선택하세요."}}};
(() => {
  const now = new Date();
  const sampleMonth = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit',
  }).format(now);
  const day = (number, hour = '09:00') => `${sampleMonth}-${String(number).padStart(2, '0')}T${hour}:00+09:00`;
  const posts = [
    { id: 1, board: '공지사항', title: '국토개발본부 쉐어플랫폼 이용 안내', material_type: '공지사항', pinned: 1, body: '부서별 자료를 찾고 프로젝트 진행 현황과 AX 일정을 함께 살펴보세요.' },
    { id: 2, board: '프로젝트 공유', title: '공간자료 정리 도구', resource_department: '도시계획부', material_type: '프로그램·도구', body: '프로젝트에서 사용하는 공간자료의 좌표계와 파일명 점검을 돕는 도구의 예시입니다.', project: { progress: 65, stage: '내부 검증', release: 'v0.3', verification: '검증 중', changes: '좌표계 확인 항목을 추가했습니다.' } },
    { id: 3, board: '프로젝트 공유', title: '사업 검토 서식 자동화', resource_department: '도시개발부', material_type: '개발현황', body: '검토 항목을 공통 서식으로 정리하는 프로젝트의 예시입니다.', project: { progress: 35, stage: '개발', release: 'v0.1', verification: '검증 요청 전', changes: '공통 입력 항목을 정리했습니다.' } },
    { id: 4, board: '나눔 배움터', title: '지도 자료의 좌표계를 확인하는 방법', resource_department: '도시계획부', material_type: '실무노하우', body: '레이어 속성에서 원본 좌표계를 먼저 확인하고, 프로젝트 좌표계와 다를 때 변환 기준을 기록합니다.' },
    { id: 5, board: '아이디어⁺ 제안', title: '검토 회의 전 공통 체크리스트', material_type: '업무개선', idea_status: '검토중', body: '회의 전에 검토 대상과 첨부 자료를 한 장으로 정리하는 서식을 제안합니다.' },
    { id: 6, board: '업무자료실', title: '현황 조사 체크리스트', resource_department: '조경레저부', material_type: '서식·체크리스트', body: '대상지 현황, 사진 위치, 접근로와 현장 확인 사항을 정리하는 체크리스트입니다.' },
    { id: 7, board: '업무자료실', title: '공간자료 검토 항목', resource_department: '도시계획부', material_type: '계산·검토자료', body: '자료 기준일, 출처, 좌표계, 누락 항목을 기록하는 검토 예시입니다.' },
    { id: 8, board: '자유게시판', title: '자료 이름을 쉽게 찾는 방법', material_type: '정보 나눔', body: '날짜와 자료 종류를 파일명에 넣어두면 검색할 때 편리합니다.' },
  ].map(({ project, ...example }, index) => {
    const resourceDepartment = example.resource_department || '전체공통';
    const category = window.platformTaxonomy.departments[resourceDepartment]?.[0] || '';
    const updated = new Date(now.getTime() - index * 12 * 3600_000).toISOString();
    const projectMeta = JSON.stringify(project || {});
    return {
      author: 1, author_name: '예시 작성자', resource_department: resourceDepartment,
      department: resourceDepartment, category, comments: 0, files: [], replies: [],
      created: updated, updated, version: 1, project_meta: projectMeta,
      updates: project ? [{ id: example.id, meta: projectMeta, created: updated, actor_name: '예시 작성자' }] : [],
      ...example,
    };
  });

  const records = [
    { id: 1, kind: 'agenda', body: '부서별 자료 분류와 검색 방식을 검토합니다.' },
    { id: 2, kind: 'progress', body: '공간자료 정리 도구의 검증 항목을 정리했습니다.' },
    { id: 3, kind: 'minutes', body: '다음 회의에서 공통 체크리스트의 항목을 확정합니다.' },
  ].map(item => ({
    ...item, event_id: 1, event_title: 'AX 정기회의 예시', event_start_at: day(12, '14:00'),
    event_end_at: day(12, '15:00'), event_all_day: 0, created: day(12),
    author_name: '예시 작성자', files: [],
  }));

  const events = [
    { id: 1, title: 'AX 정기회의 예시', start_at: day(12, '14:00'), end_at: day(12, '15:00'), event_kind: 'meeting', location: '회의실 (예시)', description: '프로젝트 진행 상황과 자료실 분류 기준을 검토합니다.', entries: records },
    { id: 2, title: '시범 도구 검토 예시', start_at: day(22), end_at: day(23), event_kind: 'general', color: '#ddd6fe', all_day: 1, description: '시범 도구에서 확인할 항목을 정리합니다.', entries: [] },
  ].map(event => ({ created: day(1), author_name: '예시 작성자', ...event }));

  const sheetRows = [
    ['총괄', [['업무', '담당 부서', '단계', '진행률'], ['공간자료 정리 도구', '도시계획부', '내부 검증', '65%'], ['사업 검토 서식 자동화', '도시개발부', '개발', '35%']]],
    ['검증 기록', [['업무', '검증 항목', '상태'], ['공간자료 정리 도구', '입력 파일 형식', '확인 완료'], ['공간자료 정리 도구', '좌표계 표시', '검증 중']]],
  ];

  function paginate(items, query, perPage) {
    const total = items.length;
    const pages = Math.max(1, Math.ceil(total / perPage));
    const page = Math.max(1, Math.min(pages, Number.parseInt(query.get('page'), 10) || 1));
    return { total, pages, page, items: items.slice((page - 1) * perPage, page * perPage) };
  }

  function postList(query) {
    const fields = { board: 'board', department: 'resource_department', category: 'category', materialType: 'material_type', ideaStatus: 'idea_status' };
    const term = (query.get('q') || '').trim().toLowerCase();
    const matching = posts.filter(post => {
      const filtersMatch = Object.entries(fields).every(([parameter, field]) => {
        const value = query.get(parameter);
        return !value || post[field] === value;
      });
      return filtersMatch && [post.title, post.body, post.author_name].some(value => value.toLowerCase().includes(term));
    });
    if (query.get('sort') === 'oldest') matching.reverse();
    if (query.get('board') === '공지사항') matching.sort((a, b) => (b.pinned || 0) - (a.pinned || 0));
    const { items, ...summary } = paginate(matching, query, 20);
    return { ...summary, posts: items };
  }

  function recordList(query) {
    const term = (query.get('q') || '').trim().toLowerCase();
    const matching = records.filter(record => {
      const date = record.created.slice(0, 10);
      return (!query.get('kind') || query.get('kind') === record.kind)
        && (!query.get('context') || query.get('context') === String(record.event_id))
        && (!query.get('from') || query.get('from') <= date)
        && (!query.get('to') || query.get('to') >= date)
        && [record.body, record.event_title, record.author_name].some(value => value.toLowerCase().includes(term));
    });
    return paginate(matching, query, 20);
  }

  function workbook() {
    const sheets = sheetRows.map(([name, rows], order) => ({
      id: `demo-${order}`, name, order, status: Number(order === 0), row: rows.length + 3, column: rows[0].length + 1,
      config: { columnlen: { 0: 210, 1: 180, 2: 105, 3: 80 } },
      celldata: rows.flatMap((row, r) => row.map((value, c) => ({
        r, c, v: { v: value, m: value, ct: { t: 's', fa: '@' }, ...(r === 0 ? { bl: 1, bg: '#edf3f8' } : {}) },
      }))),
    }));
    return { revision: 1, sheets };
  }

  window.platformPreviewRequest = function (path, options = {}) {
    if ((options.method || 'GET').toUpperCase() !== 'GET') {
      throw new Error('예시 화면에서는 자료를 저장할 수 없습니다.');
    }
    const [route, search = ''] = path.split('?');
    const query = new URLSearchParams(search);
    switch (route) {
      case '/status':
        return { needsSetup: false, publicReadOnly: true, publicWriteEnabled: false, loginRequired: false };
      case '/me':
        return { user: { id: -1, name: '방문자', role: 'member', publicReadOnly: true }, csrf: '' };
      case '/taxonomy':
        return window.platformTaxonomy;
      case '/posts':
        return postList(query);
      case '/board-activity':
      case '/my-feedback':
        return [];
      case '/notifications/unread-count':
        return { count: 0 };
      case '/quick-stories':
        return paginate([{ id: 1, author: 1, name: '예시 작성자', department: '도시개발부', body: '업무자료를 찾기 쉽게 부서별로 분류했습니다.', created: day(1) }], query, 5);
      case '/ax/events':
        return { canViewDetails: true, events: events.filter(event => event.start_at.startsWith(query.get('month') || sampleMonth)) };
      case '/ax/records':
        return recordList(query);
      case '/ax/workbook':
        return workbook();
    }
    if (/^\/posts\/\d+$/.test(route)) {
      const post = posts.find(item => String(item.id) === route.split('/').at(-1));
      if (post) return post;
    }
    if (/^\/ax\/events\/\d+$/.test(route)) {
      const event = events.find(item => String(item.id) === route.split('/').at(-1));
      if (event) return event;
    }
    throw new Error('예시 자료가 없습니다.');
  };
})();
