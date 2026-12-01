/**
 * HĐND PR test selection v1. Keeps required workflow jobs alive while skipping
 * expensive steps ONLY for a narrowly audited set of presentation/doc changes.
 * Unknown, security, data, workflow, parser and integration changes run FULL QA.
 *
 * The PR workflow checkout must use fetch-depth: 2 so HEAD^1 is available.
 * This script never deploys, writes a GitHub status or calls a network API.
 */
import {execFileSync} from 'node:child_process';
import {appendFileSync,readFileSync} from 'node:fs';
import {isSafeOrdinaryFeatureChange} from '../../source/scripts/pages-release-policy.mjs';
import {pathToFileURL} from 'node:url';

export const SUITE_KINDS = Object.freeze({
  'verify-full': ['excel','picker','item-style','presentation','print','report','summary','critical'],
  'operational': ['excel','picker','item-style','presentation','print','report','summary','critical'],
  'excel-schema': ['excel', 'critical'],
  'original-excel': ['excel', 'critical'],
  'guest-save': ['picker', 'item-style', 'critical'],
  'two-browser': ['picker', 'critical'],
  'list-browser': ['presentation', 'picker', 'item-style', 'print', 'report', 'critical'],
  'list-ui-parity': ['presentation', 'picker', 'item-style', 'print', 'report', 'critical'],
  'simple-admin': ['presentation', 'picker', 'item-style', 'report', 'critical'],
  'status-cas': ['picker', 'critical'],
});

// One quick UI lane for CSS and specifically audited presentation-only leaves.
const quickModules=new Set([
  'source/src/features/items/ItemSummaryCards.tsx',
  'source/src/features/items/list-nowrap-widths.ts',
  'source/src/features/items/l03-width-geometry.ts',
]);
// Read-only quick report refinements: existing imports must stay fixed and
// source code must not acquire new network, storage or write capabilities.
// New files or changes in App/auth/Firebase still fall back to full QA.
const quickReportModules=new Set([
  'source/src/domain/quick-progress.ts',
  'source/src/features/reports/quick-progress-print.ts',
  'source/src/features/reports/QuickProgressReport.tsx',
]);
const quickReportTest='source/src/domain/quick-progress.test.ts';
const imports=source=>source.split('\n').filter(line=>/^\s*import\b/.test(line)).map(line=>line.trim()).sort().join('\n');
export function isSafeQuickReportChange(before,after){
  if(typeof before!=='string'||!before.trim()||typeof after!=='string'||!after.trim())return false;
  if(imports(before)!==imports(after))return false;
  return !/\b(?:fetch|WebSocket|XMLHttpRequest|EventSource|localStorage|sessionStorage|indexedDB|globalThis|process|Function|eval|require|importScripts|firebase|writeDatabase|setDoc|updateDoc|deleteDoc|runTransaction|savePermissions|sendBeacon|postMessage|onUpdate)\b|dangerouslySetInnerHTML|import\s*\(|^\s*export\s+(?:\*|\{[^}]*\})\s+from\b/m.test(after);
}
const quickTests=new Set([
  quickReportTest,
  'source/tests/pr95-ui-v2-l1-summary-render.test.tsx',
  'source/tests/pr95-v5-l2-admin-summary-diagnostics.test.tsx',
  'source/tests/pr95-v6-l3-layout.test.ts',
  'source/tests/pr95-v5-l1-layout.test.ts',
  'source/tests/real-demo-visual-parity.test.ts',
  'source/tests/item-viewport-width.test.ts',
  'source/tests/group-label-r15-ui.test.ts',
]);
const quickCss=path=>/^source\/src\/[a-zA-Z0-9_./-]+\.css$/.test(path);
const doc=path=>path==='README.md'||path==='AGENTS.md'||path==='source/AGENTS.md'||/^(?:source\/)?docs\/[a-zA-Z0-9_./-]+\.md$/.test(path);
export function isQuickUiOnly(paths){
  return Array.isArray(paths)&&paths.length>0&&paths.length<=3000&&paths.every(p=>
    typeof p==='string'&&!p.includes('..')&&(doc(p)||quickCss(p)||quickModules.has(p)||quickReportModules.has(p)||quickTests.has(p)));
}
const safePresentationModules = new Set([
  'source/src/components/ColumnResizeHandle.tsx',
  'source/src/components/useElementWidth.ts',
  'source/src/data/fit-table-columns.ts',
  'source/src/data/resize-last-column.ts',
  'source/src/features/items/compact-columns.ts',
  'source/src/features/items/list-nowrap-widths.ts',
  'source/src/features/items/l03-width-geometry.ts',
]);
const pickerPresentationModules = new Set([
  'source/src/features/items/CellPickerPopupView.tsx',
  'source/src/features/items/CellPickerPositioning.ts',
  'source/src/features/items/pr95-v5-l1-picker-placement.ts',
]);

/** Only explicitly audited paths may avoid all safety/integration suites. */
export function classifyPath(path) {
  if (typeof path !== 'string' || !path || path.includes('\\') || path.includes('..') || path.startsWith('/')) return 'critical';
  // Workflow / script / policy edits are ALWAYS full matrix, even for this script.
  if (path.startsWith('.github/') || path.startsWith('qa-standards/')) return 'critical';
  if (path === 'README.md' || path.startsWith('docs/') || path.startsWith('source/docs/') || path.endsWith('.md')) return 'docs';
  if(path==='source/src/features/items/ItemSummaryCards.tsx')return 'summary';
  if(quickReportModules.has(path)||path===quickReportTest)return 'report';
  if (path === 'source/src/features/items/list-print.ts' || path === 'source/src/presentation/print-layout.json') return 'print';
  if (path === 'source/src/presentation/ui-presentation.json') return 'picker';
  if (pickerPresentationModules.has(path)) return 'picker';
  if (safePresentationModules.has(path)) return 'presentation';
  // CSS cannot change Firebase Rules or write logic, but may change guest/admin affordances.
  if (path.startsWith('source/src/') && path.endsWith('.css')) {
    return path.startsWith('source/src/features/items/') ? 'item-style' : 'presentation';
  }
  if (/^source\/src\/qa\/[a-zA-Z0-9_./-]+\.(?:ts|tsx|css)$/.test(path)) return 'presentation';
  if (path === 'source/tests/list-print.test.ts') return 'print';
  if (/^source\/tests\/(?:pr95-v5-l1-layout|pr95-v6-l3-layout|real-demo-visual-parity|item-viewport-width|group-label-r15-ui)\.test\.tsx?$/.test(path)) return 'presentation';
  // Only the no-write/report rendering module family is known to be side-effect free.
  if (/^source\/src\/features\/reports\/Report(?:Table|View)\.tsx$/.test(path)) return 'report';
  // Parser/source-schema changes are tested by both Excel suites and by full QA.
  if (/^source\/src\/data\/business-excel(?:-schema-fingerprint)?\.ts$/.test(path)) return 'critical';
  // Do not infer safety from a filename: any other path can affect security or data.
  return 'critical';
}

export function decideScope(suite, changedPaths) {
  if (!Object.hasOwn(SUITE_KINDS, suite)) throw new Error('Unknown QA suite: ' + suite);
  if (!Array.isArray(changedPaths) || changedPaths.length < 1 || changedPaths.length > 3000) {
    return {run: true, reason: 'missing-or-oversized-diff', kinds: ['critical']};
  }
  const kinds = [...new Set(changedPaths.map(classifyPath))].sort();
  // Preserve check names but skip irrelevant expensive work. Screen CSS also
  // keeps the existing separate print regression. Other quick edits need only
  // the primary Verify source job.
  if(isQuickUiOnly(changedPaths)){
    const run=suite==='list-browser'&&changedPaths.some(quickCss);
    return {run,reason:run?'quick-ui-print-regression':'quick-ui-covered-by-verify',kinds};
  }
  // A summary leaf mixed with an unrecognized change is not quick.
  const run=kinds.includes('summary')||kinds.some(kind=>SUITE_KINDS[suite].includes(kind));
  return {run, reason: run ? 'affected-or-unknown' : 'not-affected-by-allowlisted-changes', kinds};
}

/**
 * HEAD is GitHub's synthetic pull_request MERGE commit. Compare against first
 * parent (base) to include the complete PR diff. Missing parent/fetch fails open.
 */
export function changedPathsFromCheckout(cwd = process.cwd()) {
  const opts = {cwd, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe']};
  const parents = execFileSync('git', ['rev-list', '--parents', '-n', '1', 'HEAD'], opts).trim().split(/\s+/);
  if (parents.length !== 3) throw new Error('HEAD is not a 2-parent pull request merge commit');
  const output = execFileSync('git', ['diff', '--no-renames', '--name-only', '-z', 'HEAD^1', 'HEAD', '--'], opts);
  return output.split('\0').filter(Boolean);
}

export function evaluateCheckout(suite,{eventName=process.env.GITHUB_EVENT_NAME,cwd=process.cwd(),from}={}){
  if(!Object.hasOwn(SUITE_KINDS,suite))throw Error('Unknown QA suite: '+suite);
  const full=(reason,detail)=>({run:true,reason,kinds:['critical'],files:0,...(detail?{detail}: {})});
  const opts={cwd,encoding:'utf8',maxBuffer:4*1024*1024,stdio:['ignore','pipe','pipe']};
  const git=(...args)=>execFileSync('git',args,opts);
  try{
    let paths,base;
    if(eventName==='pull_request'&&!from){
      paths=changedPathsFromCheckout(cwd);base=git('rev-parse','HEAD^1').trim();
    }else if(eventName==='push'&&(from||suite==='operational')&&process.env.GITHUB_REF==='refs/heads/main'){
      base=from??JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH,'utf8')).before;
      if(!/^[0-9a-f]{40}$/.test(base)||/^0+$/.test(base))return full('unknown-push-base');
      git('merge-base','--is-ancestor',base,'HEAD');
      paths=git('diff','--no-renames','--name-only','-z',base,'HEAD','--').split('\0').filter(Boolean);
      // --from is only used by publisher AFTER its auto release history gate.
      if(from)paths=paths.filter(p=>p!=='index.html'&&p!=='version.json'&&!p.startsWith('assets/'));
    }else return full('non-pr-event-full-qa');
    if(isQuickUiOnly(paths)){
      for(const path of paths.filter(p=>quickModules.has(p))){
        if(!isSafeOrdinaryFeatureChange(path,git('show',base+':'+path),git('show','HEAD:'+path)))
          return full('quick-ui-source-boundary-rejected');
      }
    }
    const quick=isQuickUiOnly(paths);
    if(quick){
      for(const path of paths.filter(p=>quickReportModules.has(p))){
        if(!isSafeQuickReportChange(git('show',base+':'+path),git('show','HEAD:'+path)))
          return full('quick-report-source-boundary-rejected');
      }
    }
    const reportOnly=quick&&paths.some(p=>quickReportModules.has(p)||p===quickReportTest)&&
      paths.every(p=>doc(p)||quickReportModules.has(p)||p===quickReportTest);
    return {...decideScope(suite,paths),files:paths.length,reportOnly};
  }catch(error){return full('diff-unavailable-run-all',String(error).slice(0,180));}
}

function main() {
  const [flag,suite,fromFlag,from,...extra]=process.argv.slice(2);
  if(flag!=='--suite'||!Object.hasOwn(SUITE_KINDS,suite)||extra.length||
     (fromFlag&&(fromFlag!=='--from'||suite!=='verify-full'||!from))) {
    console.error('Usage: node .github/scripts/ci-pr-scope.mjs --suite <' + Object.keys(SUITE_KINDS).join('|') + '>');
    process.exitCode = 2;
    return;
  }
  const decision = evaluateCheckout(suite,{from});
  const status = decision.run ? 'RUN' : 'NOT_APPLICABLE';
  console.log(`HOPHDND_QA_SCOPE suite=${suite} status=${status} reason=${decision.reason} kinds=${decision.kinds.join(',')} changed_files=${decision.files}`);
  if (decision.detail) console.warn('Diff unavailable; full suite required: ' + decision.detail);
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `run=${decision.run ? 'true' : 'false'}\nreport_only=${decision.reportOnly===true?'true':'false'}\n`);
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY,
      `### HĐND PR suite: ${suite}\n- **${status}** (${decision.reason}); changed files: ${decision.files}; kinds: ${decision.kinds.join(', ')}.\n` +
      (!decision.run ? '- Heavy steps: **NOT_RUN / NOT_APPLICABLE**, not a test PASS. Existing job check remains available for branch rules.\n' : '') +
      '- Unknown, auth, Firebase, permissions, importer and workflow changes run full QA. Pages release workflow is independent.\n');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();