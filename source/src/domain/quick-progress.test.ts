import {describe,it,expect} from 'vitest';
import type {Item} from '../../shared/types';
import {createDemoItems} from '../data/demo-items';
import {aggregateReport,DEFAULT_REPORTS} from './reporting';
import {buildQuickProgress} from './quick-progress';
import {renderQuickProgress} from '../features/reports/quick-progress-print';

const row=(id:string,patch:Partial<Item>={}):Item=>({...createDemoItems(1)[0],recordId:id,documentKind:'NQ',type:'QPPL',department:'Sở A',room:'Phòng A',partyLevel:'BTV',progressBuild:'Đã có QĐ',progressParty:'Đã có TBKL',progressCouncil:'Hoàn thành',isDropped:false,archivedAt:null,...patch});
describe('quick leadership report',()=>{
  it('uses each canonical report scope, excludes dropped/archived and counts NQ only for issuance',()=>{
    const items=[row('a'),row('b',{progressBuild:'Sở chưa trình',progressParty:'VP đang thực hiện',progressCouncil:'Sở chưa trình'}),row('c',{documentKind:'BC',type:'BC',progressBuild:'Sở chưa trình',progressParty:'Không phải trình',partyLevel:'Không',progressCouncil:'Sở chưa trình'}),row('d',{isDropped:true}),row('e',{archivedAt:'2026-11-30'}),row('f',{type:'HC',progressBuild:'Sở chưa trình',partyLevel:'Không',progressCouncil:'VP đang xử lý'})];
    const report=buildQuickProgress(items);
    expect(report.stages.map(s=>[s.required,s.completed,s.source,s.office])).toEqual([[2,1,1,0],[2,1,0,1],[3,1,1,1]]);
    expect(report.total).toEqual({required:7,completed:3,source:2,office:2,next:0,other:0});
    expect(report.departments[0]).toMatchObject({label:'Sở A',source:[1,0,1],office:[0,1,1],total:4});
    expect(report.rooms[0].total).toBe(4);
    for(const [i,id] of ['build','party','nq'].entries()){
      const old=aggregateReport(items,DEFAULT_REPORTS.find(c=>c.id===id)!,'department');
      expect([report.stages[i].required,report.stages[i].completed]).toEqual([old.total,old.completedCount]);
    }
  });
  it('counts next/unknown separately, keeps blank statuses consistent, groups unassigned and reconciles all totals',()=>{
    const items=[row('a',{department:'',room:'',progressBuild:'Đã trình, chờ QĐ',progressParty:'Đã gửi ĐU',progressCouncil:'Lạ'}),row('b',{department:'Sở B',room:'',progressParty:'',progressCouncil:'VP đang thực hiện'})];
    const r=buildQuickProgress(items);
    expect(r.total).toEqual({required:6,completed:1,source:1,office:1,next:2,other:1});
    expect(r.rooms[0]).toMatchObject({label:'Chưa phân công',total:2});
    expect(r.departments.map(x=>x.label)).toEqual(['Sở B']);
    for(const s of r.stages)expect(s.required).toBe(s.completed+s.source+s.office+s.next+s.other);
    for(const rows of [r.departments,r.rooms])expect(rows.reduce((sum,r)=>sum+r.total,0)).toBe(r.total.source+r.total.office);
  });
  it('uses the canonical group registry aliases',()=>{
    const r=buildQuickProgress([row('a',{department:'Sở cũ',progressCouncil:'Sở chưa trình'}),row('b',{department:'Sở mới',progressCouncil:'VP đang xử lý'})],{department:[{id:'group:department:000000000000000000000000',label:'Sở mới',aliases:['Sở cũ']}]});
    expect(r.departments).toHaveLength(1);
    expect(r.departments[0]).toMatchObject({label:'Sở mới',total:2});
  });
  it('escapes data in the print document and uses portrait A4',()=>{
    const data=buildQuickProgress([row('a',{department:'<script>alert(1)</script>',progressCouncil:'Sở chưa trình'})]);
    const html=renderQuickProgress(data,{at:new Date('2026-11-30T15:00:00Z'),loadedAt:'22:00',sourceLabel:'Test'});
    expect(html).toContain('@page{size:A4 portrait');
    expect(html).toContain('22:00, ngày 30/11/2026');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>');
  });
});
