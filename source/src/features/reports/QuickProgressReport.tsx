import {useRef,useState} from 'react';
import type {Item} from '../../../shared/types';
import type {ReportGroupIdentityRegistry} from '../../domain/report-reference-identity';
import {buildQuickProgress} from '../../domain/quick-progress';
import {Modal} from '../../components/Modal';
import {renderQuickProgress} from './quick-progress-print';

export function QuickProgressReport({items,groupIdentities,sourceLabel,loadedAt,disabled=false,demo=false}:{
  items:Item[];groupIdentities?:ReportGroupIdentityRegistry;sourceLabel:string;loadedAt:string;disabled?:boolean;demo?:boolean;
}){
  const [preview,setPreview]=useState('');
  const [ready,setReady]=useState(false);
  const frame=useRef<HTMLIFrameElement>(null);
  const open=()=>{
    setReady(false);
    // Freeze the same confirmed snapshot and extraction time until the user closes.
    setPreview(renderQuickProgress(buildQuickProgress(items,groupIdentities),{at:new Date(),sourceLabel,loadedAt,demo}));
  };
  return <>
    <button type="button" className="button primary" disabled={disabled||!loadedAt} onClick={open}>Báo cáo nhanh (In / PDF)</button>
    {preview&&<Modal title="Báo cáo nhanh tiến độ" onClose={()=>setPreview('')} style={{width:'min(1000px,96vw)',maxWidth:'96vw'}}>
      <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8,padding:'8px 12px'}}>
        <span className="muted">A4 dọc · Dữ liệu đã xác nhận tại thời điểm mở báo cáo.</span>
        <button type="button" className="button primary" disabled={!ready} onClick={()=>{const w=frame.current?.contentWindow;if(w){w.focus();w.print();}}}>In / Lưu PDF</button>
      </div>
      <iframe ref={frame} title="Xem trước báo cáo nhanh A4" srcDoc={preview} onLoad={()=>setReady(true)} style={{display:'block',width:'100%',height:'min(76vh,1100px)',border:0,background:'#e7ebf0'}}/>
    </Modal>}
  </>;
}
