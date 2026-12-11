import {analyzeLocal,analyzeAi} from './review-analysis.mjs';
import {compareReviewCompany} from './review-comparison.mjs';
import {experienceRule} from './review-local.mjs';
export async function processAnalysis(input,{apiKey,model,kind='local'}={}){
 const {basis,documents,options,overrides,project}=input;
 let analysis=kind==='ai'?await analyzeAi(documents,basis.profile,{apiKey,model}):analyzeLocal(documents,basis.profile,{selections:options.selections});
 if(!options.refreshFields){for(const key of ['sachek','bunchaek','qualifications','similarServices'])if(Object.hasOwn(overrides,key))analysis.fields[key]=overrides[key];analysis.conditions??={};analysis.conditions.experience=experienceRule(analysis.fields.similarServices);analysis.warnings.push('직접 수정한 조건을 유지하여 이 PC에서 회사자료와 대조했습니다.');}
 if(kind==='local'){analysis.comparison=compareReviewCompany(analysis,{...basis,project});analysis.fields.result=analysis.comparison.text;}
 analysis.processingLocation='team-pc';analysis.decision='needs_confirmation';return analysis;
}
