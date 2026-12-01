import type {Item} from '../../shared/types';
import {DEFAULT_REPORTS, reportItems, normalizeReportStatus} from './reporting';
import {effectiveBuildStatus} from './pr95-v5-l4-build-effective';
import {reportStage} from './report-workflow';
import {reportReferenceGroupValue, type ReportGroupIdentityRegistry} from './report-reference-identity';

export const QUICK_STAGES = [
  {id:'build', label:'Trình HĐND xây dựng NQ', short:'XD NQ'},
  {id:'party', label:'Xin ý kiến Thành ủy', short:'Thành ủy'},
  {id:'nq', label:'Trình HĐND ban hành NQ', short:'Ban hành'},
] as const;
export type QuickCounts = {required:number; completed:number; source:number; office:number; next:number; other:number};
export type QuickStageRow = QuickCounts & {label:string};
export type QuickDetailRow = {id:string; label:string; source:number[]; office:number[]; total:number};
export type QuickProgress = {stages:QuickStageRow[]; total:QuickCounts; departments:QuickDetailRow[]; rooms:QuickDetailRow[]};

const empty = ():QuickCounts => ({required:0,completed:0,source:0,office:0,next:0,other:0});
export function buildQuickProgress(items:Item[], identities?:ReportGroupIdentityRegistry):QuickProgress {
  const departments = new Map<string,QuickDetailRow>();
  const rooms = new Map<string,QuickDetailRow>();
  const total = empty();
  function add(map:Map<string,QuickDetailRow>, field:'department'|'room', item:Item, index:number, status:'source'|'office') {
    const {id,label} = reportReferenceGroupValue(item[field],field,identities);
    let row=map.get(id);
    if(!row){row={id,label,source:[0,0,0],office:[0,0,0],total:0};map.set(id,row);}
    row[status][index]++;
    row.total++;
  }
  const stages=QUICK_STAGES.map((stage,index)=>{
    // Keep business scope identical to the existing canonical reports.
    // Visual hiding/custom report titles must not change the printed totals.
    const config=DEFAULT_REPORTS.find(c=>c.id===stage.id)!;
    const counts=empty();
    for(const item of reportItems(items,config)){
      counts.required++;
      const raw=stage.id==='build'?effectiveBuildStatus(item):item[config.statusField];
      const status=reportStage(normalizeReportStatus(raw,config),config);
      if(status==='source'||status==='office'){
        counts[status]++;
        add(departments,'department',item,index,status);
        add(rooms,'room',item,index,status);
      }else if(status==='completed'||status==='next'){
        counts[status]++;
      }else{
        // Never invent a downstream milestone or silently mark an unknown as done.
        counts.other++;
      }
    }
    for(const k of Object.keys(total) as (keyof QuickCounts)[])total[k]+=counts[k];
    return {...counts,label:stage.label};
  });
  const sorted=(rows:Map<string,QuickDetailRow>)=>[...rows.values()].sort((a,b)=>b.total-a.total||a.label.localeCompare(b.label,'vi')||a.id.localeCompare(b.id));
  return {stages,total,departments:sorted(departments),rooms:sorted(rooms)};
}
