import {describe,it,expect} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {readFileSync} from 'node:fs';
import {createDemoItems} from '../src/data/demo-items';
import {buildQuickProgress} from '../src/domain/quick-progress';
import {QuickProgressReport} from '../src/features/reports/QuickProgressReport';

describe('Quick leadership report as a native navigation page',()=>{
  it('renders all three native tables and counts directly, without a print modal',()=>{
    const items=createDemoItems(24);
    const data=buildQuickProgress(items);
    const html=renderToStaticMarkup(<QuickProgressReport items={items} sourceLabel="Test" loadedAt="09:00"/>);
    for(const table of ['stages','departments','rooms'])
      expect(html).toContain('data-quick-report-table="'+table+'"');
    expect(html).toContain('data-quick-count="completed">'+data.total.completed+' / '+data.total.required);
    expect(html).toContain('data-quick-count="source">'+data.total.source);
    expect(html).toContain('data-quick-count="office">'+data.total.office);
    expect(html).toContain('In / PDF');
    expect(html).not.toContain('<iframe');
    expect(html).not.toContain('<dialog');
  });
  it('does not present zero as confirmed data before a source load',()=>{
    const html=renderToStaticMarkup(<QuickProgressReport items={[]} sourceLabel="Test" loadedAt=""/>);
    expect(html).toContain('Chưa có dữ liệu đã đọc');
    expect(html).not.toContain('data-quick-report-table');
    expect(html).toContain('disabled=""');
  });
  it('has a distinct admin-only navigation route and no report trigger in overview',()=>{
    const app=readFileSync(new URL('../src/app/App.tsx',import.meta.url),'utf8');
    expect(app).toContain("['quick-report','Báo cáo nhanh']");
    expect(app).toContain("adminTools&&page==='quick-report'&&<QuickProgressReport");
    expect(app.match(/<QuickProgressReport /g)).toHaveLength(1);
    expect(app).toContain("page!=='quick-report'&&<div className=\"page-heading\">");
    expect(app).toContain('workspace.items} groupIdentities={catalog.groupIdentities}');
  });
});
