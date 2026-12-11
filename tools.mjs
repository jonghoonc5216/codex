export const WORKSPACE_VERSION='5.0.0';
export const TOOLS=[
  {id:'prespec',name:'나라장터 사전규격',short:'사전규격',file:'prespec.html'},
  {id:'bids',name:'나라장터 입찰공고',short:'입찰공고',file:'bids.html'},
  {id:'plans',name:'공공기관 발주계획',short:'발주계획',file:'plans.html'},
  {id:'participation',name:'참여검토 (접근제한)',short:'참여검토',file:'participation.html'},
  {id:'contracts',name:'계약검색',short:'계약검색',file:'contracts.html'}
];
export function alertStoreKey(tool){return tool==='plans'?'saman.plans.web.v1.state':tool==='bids'?'saman.bid.web.v1.state':'saman.prespec.web.v2.state';}
