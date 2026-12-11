export const experienceFixture=()=>({sheet:'data1',unit:'백만원',companies:['삼안','타사'],technicians:['기술자 가','기술자 나'],warnings:[],records:[
 {row:3,company:'삼안',completed:'2024-12-01',nature:'공공',law:'정원법',lawDetail:'지방정원',service:'정원 기본계획',amountTotal:200,amountShare:100,technicians:['기술자 가']},
 {row:4,company:'삼안',completed:'2024-12-01',nature:'공공',law:'정원법',lawDetail:'지방정원',service:'정원 기본계획',amountTotal:200,amountShare:100,technicians:['기술자 가']},
 {row:5,company:'타사',completed:'2023-01-01',nature:'공공',law:'도시공원법',lawDetail:'근린공원',service:'도시공원 조성계획',amountTotal:300,amountShare:0,technicians:['기술자 가','기술자 나']},
 {row:6,company:'삼안',completed:'2010-01-01',nature:'공공',law:'정원법',lawDetail:'',service:'오래된 정원계획',amountTotal:900,amountShare:400,technicians:['기술자 가']},
 {row:7,company:'삼안',completed:'2025-01-01',nature:'민간',law:'정원법',lawDetail:'',service:'민간 정원계획',amountTotal:400,amountShare:200,technicians:['기술자 가']},
 {row:8,company:'삼안',completed:null,nature:'공공',law:'정원법',lawDetail:'',service:'준공일 미확인 정원',amountTotal:null,amountShare:null,technicians:['기술자 나']}
]});
export const experienceInput=()=>({date:'2026-12-10',years:5,minYearsAgo:'',minTotal:100,minShare:'',company:'삼안',sachek:'기술자 가',bunchaek:'기술자 나',requirements:[{scope:'similarServices',keywords:'정원',required:1},{scope:'sachek',keywords:'정원, 공원',required:2},{scope:'bunchaek',keywords:'공원',required:1}]});
