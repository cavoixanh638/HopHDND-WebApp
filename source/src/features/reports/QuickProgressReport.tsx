import {useMemo,useRef,useState} from 'react';
import type {Item} from '../../../shared/types';
import type {ReportGroupIdentityRegistry} from '../../domain/report-reference-identity';
import {buildQuickProgress,QUICK_STAGES,type QuickCounts,type QuickProgress,type QuickDetailRow} from '../../domain/quick-progress';
import {Modal} from '../../components/Modal';
import {renderQuickProgress} from './quick-progress-print';
import './quick-progress-report.css';

const count=(value:number)=>value===0?'–':value;
const StatusCount=({value,kind,dash=false}:{value:number;kind:'source'|'office';dash?:boolean})=>
  <td className={'quick-count quick-'+kind+(value===0?' quick-zero':'')}>{dash?count(value):value}</td>;

function StageCells({row,hasOther}:{row:QuickCounts;hasOther:boolean}){
  return <>
    <td>{row.required}</td>
    <td className="quick-strong">{row.completed} / {row.required}</td>
    <StatusCount value={row.source} kind="source"/>
    <StatusCount value={row.office} kind="office"/>
    <td>{row.next}</td>
    {hasOther&&<td>{row.other}</td>}
  </>;
}
function StageTable({data}:{data:QuickProgress}){
  const hasOther=data.total.other>0;
  return <section className="quick-panel" aria-labelledby="quick-stage-heading">
    <h2 id="quick-stage-heading">I. Tổng hợp tiến độ theo từng khâu</h2>
    <div className="quick-table-scroll" tabIndex={0} aria-label="Bảng tổng hợp tiến độ">
      <table className="quick-table quick-stage-table" data-quick-report-table="stages">
        <colgroup><col className="quick-ordinal"/><col className="quick-stage-name"/><col span={hasOther?6:5}/></colgroup>
        <thead><tr><th scope="col">STT</th><th scope="col">Khâu thực hiện</th><th scope="col">Phải hoàn thành</th><th scope="col">Đã hoàn thành / Tổng</th><th scope="col" className="quick-source">Sở chưa trình</th><th scope="col" className="quick-office">Đang ở Văn phòng</th><th scope="col">Bước tiếp theo</th>{hasOther&&<th scope="col">Chưa chuẩn hóa</th>}</tr></thead>
        <tbody>{data.stages.map((row,i)=><tr key={QUICK_STAGES[i].id}><td>{i+1}</td><th scope="row" className="quick-left">{row.label}</th><StageCells row={row} hasOther={hasOther}/></tr>)}</tbody>
        <tfoot><tr><th scope="row" colSpan={2}>TỔNG CỘNG</th><StageCells row={data.total} hasOther={hasOther}/></tr></tfoot>
      </table>
    </div>
    <p className="quick-note">Tổng cộng là số lượt nội dung thực hiện qua các khâu, không phải số nghị quyết riêng biệt.</p>
    {hasOther&&<p className="quick-note quick-warning" role="status">Có {data.total.other} lượt chưa chuẩn hóa trạng thái, cần kiểm tra.</p>}
  </section>;
}
function DetailTable({data,rows,kind}:{data:QuickProgress;rows:QuickDetailRow[];kind:'departments'|'rooms'}){
  const isDepartment=kind==='departments';
  const heading=isDepartment?'II. Chi tiết nội dung tồn theo Sở, ngành':'III. Chi tiết nội dung tồn theo Phòng chuyên viên Văn phòng';
  const officeLabel=isDepartment?'Đang ở Văn phòng':'Đang xử lý tại Phòng';
  return <section className="quick-panel" aria-labelledby={'quick-'+kind+'-heading'}>
    <div className="quick-panel-heading"><h2 id={'quick-'+kind+'-heading'}>{heading}</h2><span className="quick-note">Chỉ liệt kê đơn vị còn nội dung tồn</span></div>
    <div className="quick-table-scroll" tabIndex={0} aria-label={heading}>
      <table className="quick-table quick-detail-table" data-quick-report-table={kind}>
        <colgroup><col className="quick-ordinal"/><col className="quick-unit-name"/><col span={6}/><col className="quick-total-col"/></colgroup>
        <thead><tr><th scope="col" rowSpan={2}>STT</th><th scope="col" rowSpan={2}>{isDepartment?'Sở, ngành chủ trì':'Phòng chuyên viên theo dõi'}</th><th scope="colgroup" colSpan={3} className="quick-source">{isDepartment?'Sở chưa trình':'Sở chưa trình (cần đôn đốc)'}</th><th scope="colgroup" colSpan={3} className="quick-office">{officeLabel}</th><th scope="col" rowSpan={2}>Tổng tồn</th></tr>
          <tr>{(['source','office'] as const).flatMap(status=>QUICK_STAGES.map(stage=><th scope="col" key={status+stage.id} className={'quick-'+status}>{stage.short}</th>))}</tr></thead>
        <tbody>{rows.length?rows.map((row,i)=><tr key={row.id}><td>{i+1}</td><th scope="row" className="quick-left">{row.label}</th>
          {row.source.map((value,j)=><StatusCount key={'s'+j} value={value} kind="source" dash/>)}
          {row.office.map((value,j)=><StatusCount key={'o'+j} value={value} kind="office" dash/>)}
          <td className="quick-strong">{row.total}</td></tr>):<tr><td colSpan={9} className="quick-empty">Không còn nội dung Sở chưa trình hoặc đang xử lý tại Văn phòng.</td></tr>}</tbody>
        <tfoot><tr><th scope="row" colSpan={2}>{isDepartment?'CỘNG THEO SỞ, NGÀNH':'CỘNG THEO PHÒNG CHUYÊN VIÊN'}</th>
          {data.stages.map((row,i)=><StatusCount key={'s'+i} value={row.source} kind="source"/>)}
          {data.stages.map((row,i)=><StatusCount key={'o'+i} value={row.office} kind="office"/>)}
          <td>{data.total.source+data.total.office}</td></tr></tfoot>
      </table>
    </div>
  </section>;
}

export function QuickProgressReport({items,groupIdentities,sourceLabel,loadedAt,disabled=false,demo=false}:{
  items:Item[];groupIdentities?:ReportGroupIdentityRegistry;sourceLabel:string;loadedAt:string;disabled?:boolean;demo?:boolean;
}){
  // Screen always follows confirmed workspace items. Print snapshots the SAME model
  // at click time, so subsequent realtime updates cannot change an open print preview.
  const data=useMemo(()=>buildQuickProgress(items,groupIdentities),[items,groupIdentities]);
  const [preview,setPreview]=useState('');
  const [ready,setReady]=useState(false);
  const frame=useRef<HTMLIFrameElement>(null);
  const open=()=>{
    setReady(false);
    setPreview(renderQuickProgress(data,{at:new Date(),sourceLabel,loadedAt,demo}));
  };
  return <section className="quick-report-page" aria-label="Báo cáo nhanh tiến độ" data-quick-report-page>
    <div className="quick-report-header">
      <div><h1>Báo cáo nhanh tiến độ chuẩn bị nội dung trình kỳ họp HĐND</h1>
        <p>Trọng tâm: Sở chưa trình và đang xử lý tại Văn phòng</p>
        {loadedAt&&<span className="quick-note">Dữ liệu cập nhật: {loadedAt}</span>}
      </div>
      <button type="button" className="button ghost quick-report-print" disabled={disabled||!loadedAt} onClick={open}>In / PDF</button>
    </div>
    {demo&&<p className="quick-warning" role="status">Dữ liệu mẫu — không sử dụng làm báo cáo chính thức.</p>}
    {!loadedAt?<p className="quick-panel" role="status">Chưa có dữ liệu đã đọc để tổng hợp báo cáo.</p>:<>
      {disabled&&<p className="quick-note quick-warning" role="status">Đang chờ xác nhận dữ liệu mới nhất. Tạm khóa in báo cáo.</p>}
      <div className="quick-kpis" aria-label="Tổng hợp số lượng">
        <article className="quick-kpi"><span>Hoàn thành / Tổng cần làm</span><strong data-quick-count="completed">{data.total.completed} / {data.total.required}</strong><small>lượt nội dung</small></article>
        <article className="quick-kpi quick-kpi-source"><span>Sở, ngành chưa trình</span><strong data-quick-count="source">{data.total.source}</strong><small>lượt nội dung</small></article>
        <article className="quick-kpi quick-kpi-office"><span>Đang xử lý tại Văn phòng</span><strong data-quick-count="office">{data.total.office}</strong><small>lượt nội dung</small></article>
      </div>
      <StageTable data={data}/>
      <DetailTable data={data} rows={data.departments} kind="departments"/>
      <DetailTable data={data} rows={data.rooms} kind="rooms"/>
    </>}
    {preview&&<Modal title="Báo cáo nhanh tiến độ — Xem trước bản in" onClose={()=>setPreview('')} style={{width:'min(1000px,96vw)',maxWidth:'96vw'}}>
      <div className="quick-print-toolbar">
        <span className="muted">A4 dọc · Số liệu cố định tại thời điểm mở bản in.</span>
        <button type="button" className="button primary" disabled={!ready} onClick={()=>{const w=frame.current?.contentWindow;if(w){w.focus();w.print();}}}>In / Lưu PDF</button>
      </div>
      <iframe ref={frame} title="Xem trước báo cáo nhanh A4" srcDoc={preview} onLoad={()=>setReady(true)} style={{display:'block',width:'100%',height:'min(76vh,1100px)',border:0,background:'#e7ebf0'}}/>
    </Modal>}
  </section>;
}
