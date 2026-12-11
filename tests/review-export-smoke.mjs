import {mkdir,writeFile,readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {buildReviewWorkbook,exportReviews} from '../scripts/review-export.mjs';
import {initialReview} from '../review-core.mjs';
const data=initialReview();Object.assign(data,{overrides:{sachek:'조경분야',qualifications:'학술연구용역 등록 업체\n지역 제한 예외는 공고서 원문 확인',similarServices:'최근 5년 · 정원 기본계획 및 타당성조사\n준공금액 2억원 이상',jointVenture:'CNC',result:'공고서 참가자격과 실적 조건 확인. 공동도급 별도 협의.',decision:'needs_confirmation'},confirmation:'면허·실적 증빙과 원문 예외 조항 확인 필요',completedAt:'2026-12-09T06:30:00Z',completedBy:'최종훈'});
const {evaluateExperience}=await import('../experience-core.mjs');const {experienceFixture,experienceInput}=await import('./reference-fixtures.mjs');data.overrides.bunchaek='도로·공항분야, 도시분야';data.companyReference={label:'회사 자격 확인본',serial:2,effectiveDate:'2026-12-10'};data.experience={...evaluateExperience(experienceFixture(),experienceInput()),reference:{label:'실적 확인본',serial:3,effectiveDate:'2026-12-10'}};
data.companyExperience={count:data.experience.company.counts.condition_0,reference:data.experience.reference,notes:['실적 후보는 계약·용역 분류 증빙 확인 필요']};
const records=[{project:{id:'one',source:'prespec',title:'나주 국제정원박람회 기본계획 및 타당성조사 용역(협상)',budget:200000000,date:'2026-12-01T08:52:00Z',deadline:'2026-12-06T14:59:00Z',announcer:'전남광주통합특별시 나주시',organization:'전남광주통합특별시 나주시',number:'R26-1',link:'https://www.g2b.go.kr/'},data,documents:[{name:'제안요청서.hwpx',status:'ready'}]},
{project:{id:'two',source:'bids',title:'=HYPERLINK("https://invalid.example", "수식 주입 방지 확인")',budget:null,date:'2026-11-11T01:00:00Z',organization:'시험기관',number:'R26-2'},data:initialReview(),documents:[]}];
await mkdir(new URL('./output/',import.meta.url),{recursive:true});
const {workbook,SpreadsheetFile}=await buildReviewWorkbook(records);const output=await SpreadsheetFile.exportXlsx(workbook);await output.save(fileURLToPath(new URL('./output/review-export-smoke.xlsx',import.meta.url)));
const image=await workbook.render({sheetName:'2026년 12월',range:'F1:I32',scale:1.2,format:'png'});await writeFile(new URL('./output/review-export-preview.png',import.meta.url),Buffer.from(await image.arrayBuffer()));
const buffer=await exportReviews(records);await writeFile(new URL('./output/review-export-worker.xlsx',import.meta.url),buffer);
console.log('Excel workbook and worker export produced:',buffer.length);
