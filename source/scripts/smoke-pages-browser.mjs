// Headless Chromium smoke against a locally served, built Pages TEST artifact.
// Real demo Firebase Auth + RTDB emulators serve synthetic versioned rows.
// This script never touches production Firebase or Google Sheets.
import {spawn,spawnSync} from 'node:child_process';
import {createServer} from 'node:http';
import {readFileSync,mkdtempSync,writeFileSync,rmSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import * as XLSX from 'xlsx';

// L3-AUDIT-GAP-01: the pages-test Firebase bootstrap is pinned to demo-hdnd
// on loopback 9000/9099. A separate runtime-only Emulator config MUST load
// the immutable exclusive-candidate Rules file rather than firebase.json's
// old database.rules.json. Keep the original source Rules entirely unchanged.
// Run the real Rules with both emulators for the full Chrome smoke.
const EMULATOR_PROJECT='demo-hdnd';
const EMULATOR_DB='http://127.0.0.1:9000';
const EMULATOR_AUTH='http://127.0.0.1:9099';
const EMULATOR_NAMESPACE='demo-hdnd';
const EMULATOR_ROOT=EMULATOR_DB+'/.json?ns='+EMULATOR_NAMESPACE;
// Admin Bearer owner is used ONLY to install exact Rules and seed synthetic
// localhost demo data. All guest assertions use genuine anonymous ID tokens.
const EXCLUSIVE_RULES_FILE=resolve('firebase/database.exclusive-candidate.rules.json');
const expectedRules=JSON.parse(readFileSync(EXCLUSIVE_RULES_FILE,'utf8'));
const rulesDigest=createHash('sha256').update(JSON.stringify(expectedRules)).digest('hex');
// Firebase resolves the rules relative to its --config file: use an ABSOLUTE
// source Rules path and a temporary isolated config; never change firebase.json.
// The Firebase CLI determines its project root from the config location.
// Put this runtime-only config UNDER source/, not /tmp/, to preserve the
// existing project root while selecting the exclusive candidate Rules file.
const emulatorConfigDir=mkdtempSync(join(resolve('.'),'.pr95-browser-exclusive-rules-'));
const emulatorConfigFile=join(emulatorConfigDir,'firebase.json');
writeFileSync(emulatorConfigFile,JSON.stringify({
  database:{rules:EXCLUSIVE_RULES_FILE},
  functions:[
    {source:'../cell-edit-service',codebase:'pr142-cell-edit',runtime:'nodejs22'},
    {source:'../parent-commit-service',codebase:'parent-v2',runtime:'nodejs22'}
  ],
  emulators:{
    database:{host:'127.0.0.1',port:9000},
    auth:{host:'127.0.0.1',port:9099},
    functions:{host:'127.0.0.1',port:5001},
    ui:{enabled:false},
    singleProjectMode:true
  }
},null,2));
const PRIVATE_MARKER='PR95_PRIVATE_EMULATOR_ONLY_NEVER_EXPOSE';
const SMOKE_OPERATION='pr95_browser_smoke_20261030';
const SMOKE_GENERATION='gen_'+SMOKE_OPERATION;
const INACTIVE_GENERATION='gen_pr95_browser_inactive_20261030';
const firebaseRows=[
  {displayCode:'NQ01',stt:1,content:'Nội dung kiểm thử smoke',
    department:'Sở kiểm thử',type:'QPPL',partyLevel:'BTV',
    progressParty:'Sở chưa trình',progressBuild:'Trình xây dựng NQ',
    progressCouncil:'Đã trình HĐND',specialist:'Chuyên viên mẫu',
    room:'Phòng mẫu',vpLeader:'PCVP Nguyễn Ngọc Hùng',
    ubndLeader:'PCT Trần Văn Quân',specificProgress:'Sở đang thực hiện',
    note:'Ghi chú nguồn O'},
  // This is a genuine Firebase item, not a malformed empty Excel row:
  // required content/displayCode are set to a dash, optional fields remain empty.
  {displayCode:'—',stt:2,content:'—',department:'',type:'QPPL',
    partyLevel:'',progressParty:'',progressBuild:'',progressCouncil:'',
    specialist:'',room:'',vpLeader:'',ubndLeader:'',specificProgress:'',note:''},
  ...Array.from({length:52},(_,i)=>({
    displayCode:'NQ'+(i+3),stt:i+3,content:'Nội dung kiểm thử thêm '+(i+3),
    department:'Sở kiểm thử',type:'QPPL',partyLevel:'',
    progressParty:'',progressBuild:'',progressCouncil:'',
    specialist:'',room:'',vpLeader:'',ubndLeader:'',specificProgress:'',note:''
  }))
].map((row,index)=>({
  recordId:'pr95_smoke_'+String(index+1).padStart(3,'0'),
  documentKind:'NQ',isDropped:false,revision:1,...row
}));
const firebaseSeed={hdnd:{datasetV2:{
  active:{generationId:SMOKE_GENERATION,operationId:SMOKE_OPERATION,
    revision:1,rowCount:firebaseRows.length,digest:'a'.repeat(64)},
  generations:{
    [SMOKE_GENERATION]:{items:Object.fromEntries(firebaseRows.map(row=>[row.recordId,row]))},
    [INACTIVE_GENERATION]:{items:{private_stale_row:{...firebaseRows[0],
      recordId:'private_stale_row',displayCode:'SECRET_STALE',content:PRIVATE_MARKER}}}
  },
  permissions:{[SMOKE_GENERATION]:{columns:{}}},
  candidates:{[SMOKE_OPERATION]:PRIVATE_MARKER+' candidate'},
  backups:{[SMOKE_OPERATION]:PRIVATE_MARKER+' backup'},
  legacyBackups:{[SMOKE_OPERATION]:PRIVATE_MARKER+' legacy backup'},
  operations:{[SMOKE_OPERATION]:{
    status:'COMMITTED',from:'legacy',to:SMOKE_GENERATION,at:Date.now()}}
}}};
let emulator=null,emulatorOutput='';
let verifyExclusiveRules=async()=>{throw Error('Exclusive Rules verifier not initialized');};
const emulatorsReady=async()=>{
  for(let attempt=0;attempt<160;attempt++){
    if(emulator?.exitCode!==null)
      throw Error('Isolated Firebase emulator exited early: '+emulatorOutput.slice(-3500));
    try{
      // Firebase Emulator Hub is the authoritative ready/port registry.
      // The Auth account-list REST route is not a general health endpoint.
      const reply=await fetch('http://127.0.0.1:4400/emulators',
        {signal:AbortSignal.timeout(850)});
      if(reply.ok){
        const available=await reply.json();
        if(available?.auth?.port===9099&&available?.database?.port===9000&&
          available?.functions?.port===5001&&
          ['127.0.0.1','localhost'].includes(available.auth.host)&&
          ['127.0.0.1','localhost'].includes(available.database.host))
          return;
      }
    }catch{}
    await sleep(250);
  }
  throw Error('Demo RTDB/Auth emulator never became ready: '+emulatorOutput.slice(-3500));
};
async function startAndSeedFirebase(){
  emulator=spawn(process.execPath,[
    'node_modules/firebase-tools/lib/bin/firebase.js','emulators:start',
    '--project',EMULATOR_PROJECT,'--only','database,auth,functions','--config',emulatorConfigFile
  ],{stdio:['ignore','pipe','pipe'],env:{...process.env,
    FIREBASE_CLI_EXPERIMENTS:'webframeworks',CI:'true',
    PARENT_COMMIT_ENABLED:'true',PARENT_DATABASE_URL:'https://demo-hdnd.firebaseio.com',
    PARENT_ALLOWED_ORIGINS:'http://127.0.0.1:'+port}});
  for(const stream of [emulator.stdout,emulator.stderr])
    stream?.on('data',chunk=>{emulatorOutput=(emulatorOutput+String(chunk)).slice(-8000);});
  emulator.on('error',error=>{emulatorOutput+=' SPAWN: '+error.message;});
  await emulatorsReady();
  // Management endpoint is admin-only: use Authorization Bearer owner
  // (the ?auth=owner query alone returns HTTP 403 for /.settings/rules.json).
  // NEVER PUT/overwrite any Rules. Require byte-equivalent JSON tree via GET.
  const config=JSON.parse(readFileSync(emulatorConfigFile,'utf8'));
  const original=JSON.parse(readFileSync(resolve('firebase.json'),'utf8'));
  if(config.database?.rules!==EXCLUSIVE_RULES_FILE||config.functions?.length!==2||
    original.database?.rules===EXCLUSIVE_RULES_FILE||
    expectedRules.rules?.hdnd?.datasetV2?.['.read']===undefined)
    throw Error('Candidate Rules Emulator configuration is not isolated');
  console.log('BROWSER_EXCLUSIVE_RULES_CONFIGURED',JSON.stringify({
    source:'firebase/database.exclusive-candidate.rules.json',sha256:rulesDigest,
    absoluteRulesPath:EXCLUSIVE_RULES_FILE,emulatorConfig:emulatorConfigFile,
    project:EMULATOR_PROJECT,namespace:EMULATOR_NAMESPACE
  }));
  // The demo database starts with open fallback Rules until its ruleset is
  // explicitly installed. Install the EXACT unchanged candidate JSON into
  // this disposable localhost-only emulator. This neither rewrites the
  // checked-in file nor contacts/deploys to any production Firebase project.
  const settings=EMULATOR_DB+'/.settings/rules.json?ns='+EMULATOR_NAMESPACE;
  const adminHeaders={Authorization:'Bearer owner'};
  const initial=await fetch(settings,{headers:adminHeaders,signal:AbortSignal.timeout(8000)});
  if(!initial.ok)throw Error('Cannot inspect initial demo Emulator Rules: HTTP '+initial.status);
  const startupRules=await initial.json();
  if(!isDeepStrictEqual(startupRules,expectedRules)){
    console.log('BROWSER_EXCLUSIVE_RULES_STARTUP_GAP_DETECTED',JSON.stringify({
      actualSha256:createHash('sha256').update(JSON.stringify(startupRules)).digest('hex'),
      candidateSha256:rulesDigest,
      actualRootRead:startupRules?.rules?.['.read']??null,
      note:'default Emulator rules do not prove exclusive-candidate loaded'
    }));
  }
  const install=await fetch(settings,{
    method:'PUT',headers:{...adminHeaders,'Content-Type':'application/json'},
    body:JSON.stringify(expectedRules),signal:AbortSignal.timeout(8000)
  });
  if(!install.ok)throw Error('Cannot load unchanged exclusive Rules into isolated Emulator: HTTP '+
    install.status+' '+(await install.text()).slice(0,280));
  verifyExclusiveRules=async phase=>{
    const live=await fetch(settings,{headers:adminHeaders,signal:AbortSignal.timeout(8000)});
    if(!live.ok)throw Error('Cannot GET actual Emulator Rules ('+phase+'): '+live.status);
    const actual=await live.json();
    const actualSha=createHash('sha256').update(JSON.stringify(actual)).digest('hex');
    if(!isDeepStrictEqual(actual,expectedRules))
      throw Error('L3-AUDIT-GAP-01: Rules changed/mismatch during '+phase+
        ': expected='+rulesDigest+' actual='+actualSha);
    console.log('BROWSER_EXCLUSIVE_RULES_LOADED_EXACT_PASS',JSON.stringify({
      phase,source:'firebase/database.exclusive-candidate.rules.json',
      candidateSha256:rulesDigest,actualRulesSha256:actualSha,
      verifiedFrom:'live RTDB GET /.settings/rules.json with Authorization Bearer owner',
      method:'PUT exact unchanged candidate into disposable demo Emulator only',
      project:EMULATOR_PROJECT,namespace:EMULATOR_NAMESPACE
    }));
  };
  await verifyExclusiveRules('before-auth-and-browser');
  const response=await fetch(EMULATOR_ROOT,{method:'PUT',headers:{
    'Content-Type':'application/json',Authorization:'Bearer owner'
  },body:JSON.stringify(firebaseSeed),signal:AbortSignal.timeout(8000)});
  if(!response.ok)throw Error('Could not seed isolated RTDB: HTTP '+response.status+
    ' '+(await response.text()).slice(0,500));
  const readback=await fetch(EMULATOR_ROOT,{
    headers:{Authorization:'Bearer owner'},signal:AbortSignal.timeout(8000)});
  if(!readback.ok)throw Error('Could not read synthetic RTDB seed back');
  const actual=await readback.json();
  const active=actual?.hdnd?.datasetV2?.active;
  const rows=actual?.hdnd?.datasetV2?.generations?.[SMOKE_GENERATION]?.items;
  if(active?.operationId!==SMOKE_OPERATION||active?.generationId!==SMOKE_GENERATION||
    Object.keys(rows??{}).length!==54||rows?.pr95_smoke_001?.displayCode!=='NQ01')
    throw Error('Firebase seed server readback failed (generation/row mismatch)');
  console.log('FIREBASE_BROWSER_SEED_VERIFIED',JSON.stringify({
    project:EMULATOR_PROJECT,namespace:EMULATOR_NAMESPACE,
    generationId:active.generationId,operationId:active.operationId,
    rowCount:Object.keys(rows).length,source:'REAL RTDB EMULATOR V2'}));
  // Real anonymous Authentication Emulator ID token; no owner token for
  // positive/negative authorization assertions. All paths have seeded data.
  const login=await fetch(EMULATOR_AUTH+'/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-test-key',{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({returnSecureToken:true}),signal:AbortSignal.timeout(8000)
  });
  if(!login.ok)throw Error('Guest Emulator Auth sign-in rejected: '+login.status);
  const principal=await login.json();
  if(typeof principal.idToken!=='string'||!principal.localId)
    throw Error('Auth Emulator did not issue an anonymous guest token');
  const request=async path=>{
    const url=EMULATOR_DB+path+'.json?ns='+EMULATOR_NAMESPACE+
      '&auth='+encodeURIComponent(principal.idToken);
    return fetch(url,{signal:AbortSignal.timeout(8000)});
  };
  const activeRead=await request('/hdnd/datasetV2/active');
  if(!activeRead.ok||!isDeepStrictEqual(await activeRead.json(),firebaseSeed.hdnd.datasetV2.active))
    throw Error('Anonymous guest cannot read actual active generation pointer');
  const generationRead=await request('/hdnd/datasetV2/generations/'+SMOKE_GENERATION+'/items');
  if(!generationRead.ok){
    throw Error('Anonymous guest cannot read active generation items: HTTP '+generationRead.status);
  }
  const guestRows=await generationRead.json();
  if(Object.keys(guestRows??{}).length!==firebaseRows.length||
    guestRows?.pr95_smoke_001?.displayCode!=='NQ01')
    throw Error('Anonymous guest active-generation readback does not match seed');
  const deniedPaths=[
    '/hdnd/datasetV2',
    '/hdnd/datasetV2/candidates/'+SMOKE_OPERATION,
    '/hdnd/datasetV2/backups/'+SMOKE_OPERATION,
    '/hdnd/datasetV2/legacyBackups/'+SMOKE_OPERATION,
    '/hdnd/datasetV2/operations/'+SMOKE_OPERATION,
    '/hdnd/datasetV2/generations/'+INACTIVE_GENERATION+'/items',
    '/hdnd/editors'
  ];
  for(const path of deniedPaths){
    const denial=await request(path);
    const responseBody=await denial.text();
    if(denial.status!==401||!/permission denied/i.test(responseBody)||
      responseBody.includes(PRIVATE_MARKER))
      throw Error('Guest private RTDB read was not denied at '+path+
        ': HTTP '+denial.status+' body='+responseBody.slice(0,200));
  }
  console.log('BROWSER_EXCLUSIVE_RULES_GUEST_READ_PASS',JSON.stringify({
    principal:'anonymous Emulator Auth',generationId:SMOKE_GENERATION,
    activeRead:true,visibleRows:Object.keys(guestRows).length,privatePathsDenied:deniedPaths.length,
    checks:deniedPaths,configuredRulesSha256:rulesDigest
  }));
  // Independent witness after exact byte-equivalent live Rules GET.
  console.log('BROWSER_EXCLUSIVE_RULES_RUNTIME_WITNESS_PASS',JSON.stringify({
    source:'firebase/database.exclusive-candidate.rules.json',
    sha256:rulesDigest,guestReadActive:true,guestReadCurrentGeneration:true,
    deniedPrivatePaths:deniedPaths.length,
    contrast:'legacy firebase/database.rules.json grants hdnd/.read to authenticated guests',
    method:'exact live Rules GET + isolated config + anonymous Auth/RTDB permission assertions'
  }));
}

const appRoot=resolve('dist-pages-test');
const qaRoot=resolve('dist-compact-qa');
// The protected Pages publish job builds compact QA before running this smoke,
// but the full source CI builds both artifacts. Build the missing isolated
// pages-test bundle on demand; NEVER use production Pages assets or endpoints.
let html;
try{
  html=readFileSync(resolve(appRoot,'index.html'));
}catch(error){
  if(error?.code!=='ENOENT')throw error;
  console.log('BROWSER_PAGES_TEST_ARTIFACT_MISSING_BUILDING');
  const result=spawnSync(process.platform==='win32'?'npm.cmd':'npm',
    ['run','build:pages:test'],{
      cwd:process.cwd(),stdio:'inherit',timeout:180000,env:{...process.env,CI:'true'}
    });
  if(result.error||result.status!==0)
    throw Error('BROWSER_PAGES_TEST_BUILD_FAIL: '+(result.error?.message??result.status));
  html=readFileSync(resolve(appRoot,'index.html'));
  console.log('BROWSER_PAGES_TEST_ARTIFACT_AUTO_BUILT_PASS');
}
const server=createServer((req,res)=>{
  try{
    const pathname=new URL(req.url??'/', 'http://127.0.0.1').pathname;
    const qa=pathname.startsWith('/compact-qa/');
    const root=qa?qaRoot:appRoot;
    const localPath=qa?pathname.slice('/compact-qa'.length):pathname;
    const file=localPath==='/'?resolve(root,qa?'compact-qa.html':'index.html'):resolve(root,'.'+localPath);
    if(!file.startsWith(root+'/')&&!file.startsWith(root+'\\'))throw Error('Invalid path');
    const meta=statSync(file);
    if(!meta.isFile())throw Error('Not a file');
    const mime=file.endsWith('.js')?'text/javascript; charset=utf-8':file.endsWith('.css')?'text/css; charset=utf-8':'text/html; charset=utf-8';
    res.writeHead(200,{'content-type':mime,'Cache-Control':'no-store'});res.end(readFileSync(file));
  }catch{res.writeHead(404);res.end();}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const port=server.address().port;
const candidates=['google-chrome','google-chrome-stable','chromium','chromium-browser'];
const binary=process.env.CHROME_PATH||
  (process.platform==='win32'?'C:/Program Files/Google/Chrome/Application/chrome.exe':
    candidates.find(name=>spawnSync('which',[name],{encoding:'utf8'}).status===0));
if(!binary){server.close();throw Error('Chromium/Chrome not found on runner');}
const userDir=mkdtempSync(join(tmpdir(),'hophdnd-ui-'));
let chrome;
let chromeErrors='';
// GitHub hosted runners intermittently hang before creating DevToolsActivePort
// with --remote-debugging-port=0. Reserve an isolated loopback port and probe
// CDP directly; retry with a fresh profile and alternate headless flags only
// when launch fails. Browser assertions must still run and pass.
async function reservePort(){
  const probe=createServer();
  await new Promise((resolve,reject)=>{
    probe.once('error',reject);
    probe.listen(0,'127.0.0.1',resolve);
  });
  const result=probe.address().port;
  await new Promise((resolve,reject)=>probe.close(err=>err?reject(err):resolve()));
  return result;
}
async function launchChrome(){
  const strategies=[
    {mode:'new',flags:['--headless=new','--no-zygote']},
    {mode:'fallback',flags:['--headless','--disable-software-rasterizer']}
  ];
  for(let attempt=0;attempt<strategies.length;attempt++){
    const mode=strategies[attempt];
    const debugPort=await reservePort();
    const profile=join(userDir,'profile-'+attempt);
    chromeErrors='';
    chrome=spawn(binary,[...mode.flags,'--no-sandbox','--disable-dev-shm-usage',
      '--disable-gpu','--disable-extensions','--disable-background-networking',
      '--no-first-run','--no-default-browser-check',
      '--remote-debugging-address=127.0.0.1','--remote-debugging-port='+debugPort,
      '--window-size=1600,1000','--user-data-dir='+profile,'about:blank'],
      {stdio:['ignore','ignore','pipe'],env:{...process.env,DBUS_SESSION_BUS_ADDRESS:''}});
    chrome.stderr?.on('data',chunk=>{chromeErrors=(chromeErrors+String(chunk)).slice(-5000);});
    chrome.on('error',error=>{chromeErrors+=' SPAWN: '+error.message;});
    for(let i=0;i<140;i++){
      if(chrome.exitCode!==null)break;
      try{
        const response=await fetch('http://127.0.0.1:'+debugPort+'/json/list',
          {signal:AbortSignal.timeout(900)});
        if(response.ok){
          const tabs=await response.json();
          if(tabs.some(t=>t.type==='page')){
            console.log('CHROME_DEBUG_READY',JSON.stringify({mode:mode.mode,attempt:attempt+1}));
            return tabs;
          }
        }
      }catch{}
      await sleep(150);
    }
    const reason='Attempt '+(attempt+1)+' ('+mode.mode+') Chrome CDP unavailable; exit='+
      chrome.exitCode+' binary='+binary+' stderr='+chromeErrors.slice(-1300);
    console.warn('CHROME_START_RETRY',reason);
    chrome.kill('SIGKILL');
    if(attempt===strategies.length-1)throw Error(reason);
  }
  throw Error('Chrome launch strategies exhausted');
}
let ws;
let seq=0;
const pending=new Map();
let interceptError=null;
const forbiddenNetwork=[];
function send(method,params={}){
  return new Promise((resolve,reject)=>{
    const id=++seq;pending.set(id,{resolve,reject});
    ws.send(JSON.stringify({id,method,params}));
    setTimeout(()=>{if(pending.has(id)){pending.delete(id);reject(Error('CDP timeout: '+method));}},16000);
  });
}
async function evaluate(expression){
  const res=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
  if(res.exceptionDetails)throw Error('Evaluate error: '+JSON.stringify(res.exceptionDetails));
  return res.result?.value;
}
async function eventually(expression,why,tries=75){
  for(let i=0;i<tries;i++){
    if(interceptError)throw interceptError;
    try{
      if(await evaluate(expression))return;
    }catch(error){
      // Page.reload can invalidate a Chrome execution context between CDP
      // request and response. Retry ONLY that known transient navigation race;
      // do not swallow syntax, styling, permission or application errors.
      const message=String(error?.message??error);
      if(!/Inspected target navigated or closed|Execution context was destroyed|Cannot find context with specified id/.test(message))
        throw error;
    }
    await sleep(200);
  }
  if(why.startsWith('Report hover transition')){
    const probe=await evaluate(`(()=>{
      const node=document.querySelector('#report-cell-3d-probe td.report-clickable-cell');
      if(!node)return {exists:false};
      const rect=node.getBoundingClientRect(),style=getComputedStyle(node);
      return {exists:true,hover:node.matches(':hover'),transform:style.transform,
        animations:node.getAnimations({subtree:true}).map(a=>({state:a.playState,time:a.currentTime})),
        rect:{x:rect.x,y:rect.y,width:rect.width,height:rect.height},
        hit:document.elementFromPoint(rect.x+rect.width*.8,rect.y+rect.height/2)?.className};
    })()`);
    console.log('REPORT_HOVER_TIMEOUT_DIAGNOSTIC',JSON.stringify(probe));
  }
  throw Error('Browser smoke failed: '+why);
}
try{
  await startAndSeedFirebase();
  const tabs=await launchChrome();
  const tab=tabs.find(t=>t.type==='page');
  if(!tab)throw Error('Chrome did not open a page');
  ws=new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve,reject)=>{ws.addEventListener('open',resolve,{once:true});ws.addEventListener('error',reject,{once:true});});
  ws.addEventListener('message',ev=>{
    const data=JSON.parse(ev.data);
    if(data.id&&pending.has(data.id)){const p=pending.get(data.id);pending.delete(data.id);data.error?p.reject(Error(JSON.stringify(data.error))):p.resolve(data.result);return;}
    if(data.method==='Network.requestWillBeSent'){
      const url=String(data.params?.request?.url??'');
      if(url.includes('docs.google.com/spreadsheets/')||
        (url.includes('hophdnd-8b7b2')&&
          ['firebaseio.com','firebasedatabase.app','googleapis.com'].some(host=>url.includes(host))))
        forbiddenNetwork.push(url);
    }
  });
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride',{width:1600,height:1000,deviceScaleFactor:1,mobile:false});
  await send('Emulation.setFocusEmulationEnabled',{enabled:true});
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+'/'});
  // UI6-R02: anonymous startup intentionally has no A01/A02 nav.
  await eventually("document.querySelector('.v3-settings-menu .v3-gear-login')!==null",
    'guest App gear shell did not render');
  // A genuine clean Chrome profile measures cold UI shell render on this runner;
  // auth and Firebase production timing must still be tested on the user's network.
  const cold=await evaluate(`(()=>{const navigation=performance.getEntriesByType('navigation')[0];
    const resources=performance.getEntriesByType('resource');
    return {shellVisibleMs:Math.round(performance.now()),
      responseEndMs:Math.round(navigation?.responseEnd??0),
      moduleFetches:resources.filter(r=>r.initiatorType==='script'||r.name.endsWith('.js')).length,
      stylesheetFetches:resources.filter(r=>r.initiatorType==='link'||r.name.endsWith('.css')).length};})()`);
  console.log('COLD_CHROME_SHELL',JSON.stringify(cold));
  // Wait for the real list after profile/data verification; no synthetic
  // guest button, test-only route injection, or admin privilege bypass.
  await eventually("!!document.querySelector('.item-data-region')&&"+
    "!document.querySelector('nav.primary-section-switcher')",
    'guest List did not mount without primary navigation',150);
  console.log('UI6_R02_REAL_GUEST_LIST_NO_NAV_PASS');
  // No temporary-source override. The actual App guest session must read the
  // seeded V2 generation via FirebaseRepository and authenticated RTDB Rules.
  await eventually("document.querySelector('.item-data-table tbody')?.textContent?.includes('NQ01')===true",
    'Firebase V2 row NQ01 did not render in the real List');
  const firebaseList=await evaluate(`(()=>{
    const rows=[...document.querySelectorAll('.item-data-table tbody tr')];
    return {rows:rows.length,hasFirst:rows.some(row=>row.textContent?.includes('NQ01')&&
      row.textContent?.includes('Nội dung kiểm thử smoke')),
      hasLast:rows.some(row=>row.textContent?.includes('NQ54')),
      hasNote:rows.some(row=>row.textContent?.includes('Ghi chú nguồn O')),
      isTemporary:document.body.textContent?.includes('Xem dữ liệu tạm')};
  })()`);
  if(firebaseList.rows!==54||!firebaseList.hasFirst||!firebaseList.hasLast||!firebaseList.hasNote)
    throw Error('Firebase V2 rows missing in List: '+JSON.stringify(firebaseList));
  if(forbiddenNetwork.length)throw Error('Production/Sheets request observed: '+JSON.stringify(forbiddenNetwork));
  console.log('FIREBASE_ONLY_LIST_REAL_BROWSER_PASS',JSON.stringify(firebaseList));
  // Report database count/aggregation witness moved to the verified admin
  // journey below. Guest has no A01/A02 or Reports route in UI V6.
  // CSS-only hover: assert that the value's ink remains exactly unchanged
  // for an editable content button and a workflow status picker.
  const inkPoints=await evaluate(`(()=>{
    const fixture=document.createElement('div');
    fixture.id='hover-ink-fixture';
    fixture.style.cssText='position:fixed;left:180px;top:170px;z-index:100000;background:white;';
    fixture.innerHTML='<table class="item-data-table"><tbody><tr><td class="editable-cell" data-col-key="content"><button class="content-button" type="button">Nội dung thử</button></td><td class="editable-cell" data-progress-tone="office"><button class="cell-value-button cell-picker-trigger" type="button">VP đang thực hiện</button></td></tr></tbody></table>';
    document.querySelector('.app-shell').append(fixture);
    return [...fixture.querySelectorAll('button')].map(button=>{
      const rect=button.getBoundingClientRect();
      return {x:rect.left+rect.width/2,y:rect.top+rect.height/2,color:getComputedStyle(button).color};
    });
  })()`);
  for(let index=0;index<inkPoints.length;index++){
    const item=inkPoints[index];
    await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:item.x,y:item.y});
    const color=await evaluate(`getComputedStyle(document.querySelectorAll('#hover-ink-fixture button')[${index}]).color`);
    if(color!==item.color)
      throw Error('Editable hover must preserve exact text ink: '+JSON.stringify({index,before:item.color,after:color}));
  }
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:7,y:7});
  await evaluate("document.querySelector('#hover-ink-fixture')?.remove()");
  console.log('EDITABLE_HOVER_INK_PRESERVED_PASS');

  // Overview report: the full clickable TD is the raised hover surface;
  // numeral stays flat, and a non-clickable/zero cell remains unchanged.
  const reportHit=await evaluate(`(()=>{
    const host=document.createElement('section');
    host.className='report-surface';host.id='report-cell-3d-probe';
    host.style.cssText='position:fixed;left:95px;top:350px;z-index:99999;width:400px;';
    host.innerHTML='<table class="data-table report-table" style="width:380px;table-layout:fixed"><tbody><tr><td class="report-number report-clickable-cell" style="width:175px;height:82px"><span class="report-cell-sizer" aria-hidden="true">12</span><button type="button" class="count-button count-drill"><span>12</span></button></td><td class="report-number" style="width:175px;height:82px">—</td></tr></tbody></table>';
    document.querySelector('.app-shell').appendChild(host);
    const clickable=host.querySelector('td.report-clickable-cell'),box=clickable.getBoundingClientRect();
    return {x:box.left+box.width*.8,y:box.top+box.height/2};
  })()`);
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',...reportHit});
  // A wall-clock delay can expire before a throttled runner has painted the
  // final transition frame. Keep the exact geometry/shadow assertions below;
  // wait for the real CSS animations to finish instead of sampling mid-flight.
  await eventually(`(()=>{
    const td=document.querySelector('#report-cell-3d-probe td.report-clickable-cell');
    return td?.matches(':hover')&&td.getAnimations({subtree:true}).every(a=>a.playState==='finished')&&
      Math.abs(new DOMMatrixReadOnly(getComputedStyle(td).transform).m42+3)<.01;
  })()`,'Report hover transition did not settle at its final position');
  const reportFullCell=await evaluate(`(()=>{
    const root=document.querySelector('#report-cell-3d-probe');
    const td=root.querySelector('td.report-clickable-cell'),button=td.querySelector('button'),
      badge=button.querySelector('span'),empty=root.querySelector('td:not(.report-clickable-cell)');
    const tdCss=getComputedStyle(td),badgeCss=getComputedStyle(badge),emptyCss=getComputedStyle(empty);
    return {hover:td.matches(':hover'),wholeLift:new DOMMatrixReadOnly(tdCss.transform).m42,
      wholeShadow:tdCss.boxShadow,badgeLift:new DOMMatrixReadOnly(badgeCss.transform).m42,
      badgeShadow:badgeCss.boxShadow,emptyLift:new DOMMatrixReadOnly(emptyCss.transform).m42,
      targetWidth:button.getBoundingClientRect().width,cellWidth:td.getBoundingClientRect().width};
  })()`);
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:12,y:12});
  await eventually(`(()=>{
    const td=document.querySelector('#report-cell-3d-probe td.report-clickable-cell');
    return !td.matches(':hover')&&td.getAnimations({subtree:true}).every(a=>a.playState==='finished')&&
      Math.abs(new DOMMatrixReadOnly(getComputedStyle(td).transform).m42)<.01;
  })()`,'Report hover transition did not reset');
  const reportReset=await evaluate(`new DOMMatrixReadOnly(getComputedStyle(
    document.querySelector('#report-cell-3d-probe td.report-clickable-cell')).transform).m42`);
  await evaluate("document.querySelector('#report-cell-3d-probe')?.remove()");
  if(!reportFullCell.hover||Math.abs(reportFullCell.wholeLift+3)>.3||
    !reportFullCell.wholeShadow.includes('8px 16px')||
    Math.abs(reportFullCell.badgeLift)>.2||reportFullCell.badgeShadow!=='none'||
    Math.abs(reportFullCell.emptyLift)>.2||Math.abs(reportReset)>.3||
    reportFullCell.targetWidth<reportFullCell.cellWidth-8)
    throw Error('Overview must lift whole actionable count cell, not just numeral: '+
      JSON.stringify({reportFullCell,reportReset}));
  console.log('REPORT_FULL_CELL_3D_PASS',JSON.stringify(reportFullCell));
  const layoutAndBlanks=await evaluate(`(()=>{
    const shell=document.querySelector('.app-shell'),card=document.querySelector('.item-list-card'),
      viewport=document.querySelector('.item-list-card .table-wrap'),table=document.querySelector('.item-data-table');
    if(!shell||!card||!viewport||!table)return false;
    const shellStyle=getComputedStyle(shell),usable=shell.clientWidth-parseFloat(shellStyle.paddingLeft)-parseFloat(shellStyle.paddingRight);
    const listRows=[...document.querySelectorAll('.item-data-table tbody tr')];
    const blank=listRows.find(row=>row.querySelector('td:first-child')?.textContent?.trim()==='—');
    return Math.abs(card.getBoundingClientRect().width-usable)<=3&&
      table.getBoundingClientRect().width>=viewport.clientWidth-3&&
      !!blank&&blank.querySelectorAll('td').length>=5&&
      [...blank.querySelectorAll('td')].some(cell=>cell.textContent?.trim()==='—')&&
      !/Chưa phân công|Chưa chọn|thiếu mã/.test(blank.textContent??'');
  })()`);
  if(!layoutAndBlanks)throw Error('List/card width diverged or valid blank Firebase fields are not shown as dash');
  const fullExcelColumns=await evaluate(`(()=>{
    const header=[...document.querySelectorAll('.item-heading-row th')].map(node=>node.querySelector('.column-heading-label')?.textContent?.trim()??'');
    const values=document.querySelector('.item-data-table tbody tr')?.textContent??'';
    return header.includes('Tiến độ 3 khâu')&&header.includes('Nội dung trình')&&
      header.includes('Tiến độ hiện tại')&&header.includes('Ghi chú')&&
      !header.includes('Đã thẩm tra chưa')&&
      values.includes('Sở đang thực hiện')&&values.includes('Ghi chú nguồn O');
  })()`);
  if(!fullExcelColumns)throw Error('Mandatory UI groups must retain all existing source values, N/O and no phantom columns');

  // The owner has made history and table font adjustment Admin-only.
  const guestHistory=await evaluate(`(()=>{
    const table=document.querySelector('.item-data-table');
    return {notes:!!table?.querySelector('td[data-col-key="note"]'),
      progress:!!table?.querySelector('td[data-col-key="specificProgress"]'),
      history:table?.querySelectorAll('.cell-history-action').length??-1,
      font:document.querySelectorAll('.list-font-controls').length,
      dialog:!!document.querySelector('dialog[aria-label^="Lịch sử sửa đổi"]')};
  })()`);
  if(!guestHistory.notes||!guestHistory.progress||guestHistory.history!==0||guestHistory.font!==0||guestHistory.dialog)
    throw Error('Guest must have current values but no history or font tools: '+JSON.stringify(guestHistory));
  console.log('GUEST_NO_HISTORY_OR_FONT_CONTROLS_PASS',JSON.stringify(guestHistory));
  const groupedDefault=await evaluate(`(()=>{
    const headings=[...document.querySelectorAll('.item-heading-row th')]
      .map(el=>el.querySelector('.column-heading-label')?.textContent?.trim());
    const search=document.querySelector('input[aria-label="Tìm kiếm không dấu"]');
    const departments=document.querySelector('select[aria-label="Lọc Sở, ngành"]');
    const rooms=document.querySelector('select[aria-label="Lọc Phòng"]');
    const advance=document.querySelector('details.list-filter-other');
    const oldRow=document.querySelector('.item-column-filter-row');
    const stt=document.querySelector('.item-heading-row th[data-column-key="stt"]');
    const row=document.querySelector('.item-data-table tbody tr');
    const doc=row?.querySelector('td[data-col-key=content]');
    const stages=row?.querySelector('td[data-col-key=partyLevel]');
    const text=stages?.textContent??'';
    return {ok:!!search&&!!departments&&!!rooms&&!!advance&&!oldRow&&!stt&&
      headings.length===9&&new Set(headings).size===9&&
      headings.includes('Tiến độ 3 khâu')&&headings.includes('Nội dung trình')&&
      headings.includes('Tiến độ hiện tại')&&headings.includes('Ghi chú')&&
      !headings.some(x=>x.includes('Rút')||x.includes('Loại VB +'))&&
      !!doc?.querySelector('.compact-document-group')&&
      stages?.querySelectorAll('.compact-stage-row').length===3&&
      text.includes('Thành ủy')&&text.includes('Trình Xây dựng NQ')&&text.includes('Trình ban hành NQ')&&
      !document.querySelector('.source-column-visibility button'),
      headings,stages:text.slice(0,180),toolbar:!!search,stt:!!stt};
  })()`);
  if(!groupedDefault.ok)throw Error('V2 U01/U02 group projection or compact toolbar missing: '+JSON.stringify(groupedDefault));
  console.log('V2_MANDATORY_GROUPS_TOOLBAR_NO_STT_PASS',JSON.stringify(groupedDefault));

  // Current approved V2 L03 filled-pill RGB oracle (not historical transparent L1).
  const statusStyles=await evaluate(`(()=>{
    const status=document.querySelector('.item-data-table tbody td[data-col-key=partyLevel] .compact-stage-state');
    const input=document.querySelector('input[aria-label="Tìm kiếm không dấu"]');
    const selector=document.querySelector('select[aria-label="Lọc Sở, ngành"]');
    const th=document.querySelector('.item-heading-row th');
    if(!status||!input||!selector||!th)return {ok:false,reason:'missing real group controls'};
    const tones=[...document.querySelectorAll('.compact-stage-state')].slice(0,3)
      .map(el=>({tone:el.getAttribute('data-progress-tone'),background:getComputedStyle(el).backgroundColor,
        color:getComputedStyle(el).color,text:el.textContent?.trim()}));
    const colors=['not-submitted','office','done'].map(tone=>{
      const element=document.createElement('span');
      element.className='compact-stage-state';element.dataset.progressTone=tone;
      element.textContent=tone;document.querySelector('.compact-stages').append(element);
      const styles=getComputedStyle(element);
      const result={background:styles.backgroundColor,color:styles.color};
      element.remove();return result;
    });
    return {ok:status.getAttribute('data-progress-tone')==='not-submitted'&&
      status.textContent?.includes('Sở chưa trình')&&
      colors[0].background==='rgb(255, 227, 233)'&&
      colors[1].background==='rgb(255, 238, 218)'&&
      colors[2].background==='rgb(222, 243, 229)'&&
      colors[0].color==='rgb(163, 45, 70)'&&
      colors[1].color==='rgb(128, 83, 31)'&&
      colors[2].color==='rgb(37, 100, 65)'&&
      !!input&&!!selector&&
      getComputedStyle(th).backgroundColor==='rgb(239, 245, 249)',
      tones,colors,header:getComputedStyle(th).backgroundColor};
  })()`);
  if(!statusStyles.ok)throw Error('Grouped stage colors/header/filters regression: '+JSON.stringify(statusStyles));

  // Semantic report styling applies to both numeric totals and % completion.
  // Real CSS inheritance must not be replaced with a hardcoded color copy.
  const semanticCells=await evaluate(`(()=>{
    const root=document.createElement('section');root.id='report-semantic-probe';
    root.className='report-surface report-style-classic';
    root.style.cssText='position:fixed;left:480px;top:95px;z-index:11000';
    root.innerHTML='<table class="data-table report-table" style="width:480px;table-layout:fixed"><thead><tr><th class="report-group-heading">Sở, ngành chủ trì</th><th class="report-number-header report-percent-col">% hoàn thành</th></tr></thead><tbody><tr><th class="report-group-heading">Phòng</th><td class="report-number report-percent-col">25%</td></tr><tr><td class="report-number report-stage-source report-clickable-cell">2</td><td class="report-number report-stage-office report-clickable-cell">3</td><td class="report-number report-stage-completed report-clickable-cell">4</td></tr></tbody></table>';
    document.querySelector('.app-shell').append(root);
    const css=el=>{const c=getComputedStyle(el);return {bg:c.backgroundColor,ink:c.color,border:c.borderColor}};
    return {header:css(root.querySelector('th.report-group-heading')),
      percent:css(root.querySelector('td.report-percent-col')),
      complete:css(root.querySelector('td.report-stage-completed')),
      office:css(root.querySelector('td.report-stage-office')),
      statusCells:[...root.querySelectorAll('td.report-clickable-cell')].map(el=>({
        tone:el.className.split(' ').find(k=>k.startsWith('report-stage-')),
        rect:el.getBoundingClientRect().toJSON(),
        ink:getComputedStyle(el).color}))};
  })()`);
  if(semanticCells.header.bg!=='rgb(250, 251, 252)'||
    semanticCells.percent.bg!==semanticCells.complete.bg||
    semanticCells.percent.ink!==semanticCells.complete.ink||
    semanticCells.office.bg!=='rgb(255, 238, 218)'||
    semanticCells.office.ink!=='rgb(128, 83, 31)')
    throw Error('Semantic office/percent/header styling regression: '+JSON.stringify(semanticCells));
  const expectedBorder={ 'report-stage-source':'rgb(177, 64, 82)',
    'report-stage-office':'rgb(128, 83, 31)',
    'report-stage-completed':'rgb(37, 100, 65)'};
  for(const cell of semanticCells.statusCells){
    await send('Input.dispatchMouseEvent',{type:'mouseMoved',
      x:cell.rect.x+cell.rect.width/2,y:cell.rect.y+cell.rect.height/2});
    await new Promise(resolve=>setTimeout(resolve,240));
    const style=await evaluate(`(()=>{
      const cell=[...document.querySelectorAll('#report-semantic-probe td.report-clickable-cell')]
        .find(el=>el.classList.contains(${JSON.stringify(cell.tone)}));
      const css=getComputedStyle(cell);return {color:css.outlineColor,width:css.outlineWidth,
        lift:new DOMMatrixReadOnly(css.transform).m42};
    })()`);
    if(style.color!==expectedBorder[cell.tone]||style.width!=='2px'||Math.abs(style.lift+3)>.3)
      throw Error('Entire report count cell needs semantic 3px hover: '+JSON.stringify({cell,style}));
  }
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:6,y:6});
  await evaluate("document.querySelector('#report-semantic-probe')?.remove()");
  console.log('SEMANTIC_HOVER_COLORS_AND_COMPLETION_PASS',JSON.stringify(semanticCells));


  // Hover anywhere in a LIST editable cell: no parent ring, only a compact
  // pale inner status button ring. Uses real Chrome pointer hover, fake data.
  const hoverProbe=await evaluate(`(()=>{
    const host=document.createElement('div');
    host.id='list-edit-hover-probe';
    host.style.cssText='position:fixed;left:18px;top:96px;width:340px;z-index:20000;background:#fff;';
    host.innerHTML='<table class="data-table item-data-table" style="width:340px;table-layout:fixed"><tbody><tr><td class="editable-cell" data-progress-tone="not-submitted" style="height:86px"><button type="button" class="cell-value-button cell-picker-trigger">Sở chưa trình</button></td></tr></tbody></table>';
    document.querySelector('.app-shell').append(host);
    const td=host.querySelector('td'),control=host.querySelector('button');
    const parent=td.getBoundingClientRect(),inner=control.getBoundingClientRect();
    return {x:parent.right-7,y:parent.top+parent.height/2,
      outerWidth:parent.width,innerWidth:inner.width,
      outsideInner:parent.right-7>inner.right};
  })()`);
  if(!hoverProbe.outsideInner||hoverProbe.innerWidth>=hoverProbe.outerWidth-25)
    throw Error('List status inner editor must be compact and leave clickable parent padding: '+JSON.stringify(hoverProbe));
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:hoverProbe.x,y:hoverProbe.y});
  await new Promise(resolve=>setTimeout(resolve,270)); // let the moderate lift transition settle
  const listHoverRing=await evaluate(`(()=>{
    const td=document.querySelector('#list-edit-hover-probe td');
    const button=td?.querySelector('button');
    if(!td||!button)return {ok:false,missing:true};
    const outer=getComputedStyle(td),inner=getComputedStyle(button);
    return {ok:td.matches(':hover')&&!button.matches(':hover')&&
      outer.boxShadow==='none'&&outer.outlineStyle==='none'&&
      inner.borderTopColor==='rgb(177, 64, 82)'&&
      inner.boxShadow.includes('rgb(255, 241, 243)')&&
      inner.boxShadow.includes('8px 16px')&&
      Math.abs(new DOMMatrixReadOnly(inner.transform).m42+3)<.25&&
      inner.outlineStyle==='solid'&&inner.outlineColor==='rgb(177, 64, 82)',
      outerShadow:outer.boxShadow,outerOutline:outer.outlineStyle,
      innerBorder:inner.borderTopColor,innerShadow:inner.boxShadow,
      liftY:new DOMMatrixReadOnly(inner.transform).m42,
      hoverCell:td.matches(':hover'),hoverButton:button.matches(':hover')};
  })()`);
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:790,y:10});
  await new Promise(resolve=>setTimeout(resolve,270));
  const liftAfterLeave=await evaluate(`(()=>{
    const cell=document.querySelector('#list-edit-hover-probe td');
    const control=cell?.querySelector('button');
    return {noParentRing:getComputedStyle(cell).boxShadow==='none',
      liftY:new DOMMatrixReadOnly(getComputedStyle(control).transform).m42};
  })()`);
  await evaluate("document.querySelector('#list-edit-hover-probe')?.remove()");
  if(Math.abs(liftAfterLeave.liftY)>.25||!liftAfterLeave.noParentRing)
    throw Error('3D option B must reset after mouseleave: '+JSON.stringify(liftAfterLeave));
  if(!listHoverRing.ok)throw Error('Editable List cell must highlight only pale compact inner control when pointer is on outer cell: '+JSON.stringify({hoverProbe,listHoverRing}));
  console.log('LIST_INNER_HOVER_PASS',JSON.stringify(listHoverRing));

  // Empty permitted Note cells must be visually blank at rest; only a small
  // 14px pencil + brief tooltip appears on hover/keyboard focus.
  // The parent click forwarding remains live, with no new write permission.
  const noteProbe=await evaluate(`(()=>{
    const root=document.createElement('table');
    root.className='data-table item-data-table';root.id='hover-3d-note-probe';
    root.style.cssText='position:fixed;left:20px;top:130px;width:350px;z-index:20000;background:#fff';
    root.innerHTML='<tbody><tr><td class="editable-cell" data-col-key="note" style="width:345px;height:80px"><button type="button" class="inline-note-trigger inline-note-empty" title="Thêm ghi chú" data-add-hint="Thêm ghi chú"><svg class="inline-note-pencil" aria-hidden="true" width="14" height="14" viewBox="0 0 24 24"><path d="M12 20h9"></path><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"></path></svg></button></td></tr></tbody>';
    document.querySelector('.app-shell').append(root);
    const box=root.querySelector('td').getBoundingClientRect();
    const inner=root.querySelector('button').getBoundingClientRect();
    return {x:box.left+box.width/2,y:box.bottom-3,
      innerX:inner.left+inner.width/2,innerY:inner.top+inner.height/2,
      outsideInner:box.bottom-3>inner.bottom,
      innerWidth:inner.width,outerWidth:box.width};
  })()`);
  if(!noteProbe.outsideInner||noteProbe.innerWidth<noteProbe.outerWidth-35)
    throw Error('Note must retain whole-width editor with clickable outer TD height: '+JSON.stringify(noteProbe));
  const noteAtRest=await evaluate(`(()=>{
    const button=document.querySelector('#hover-3d-note-probe button');
    const pen=button.querySelector('.inline-note-pencil');
    const style=getComputedStyle(button),icon=getComputedStyle(pen),
      tip=getComputedStyle(button,'::after');
    return {glyph:button.textContent.trim(),iconSize:[icon.width,icon.height],
      iconOpacity:icon.opacity,border:style.borderTopWidth,
      background:style.backgroundColor,tooltipOpacity:tip.opacity};
  })()`);
  if(noteAtRest.glyph!==''||noteAtRest.iconSize.some(size=>size!=='14px')||
     noteAtRest.iconOpacity!=='0'||noteAtRest.border!=='0px'||
     noteAtRest.background!=='rgba(0, 0, 0, 0)'||noteAtRest.tooltipOpacity!=='0')
    throw Error('Empty note has an unwanted permanent icon/pill: '+JSON.stringify(noteAtRest));
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:noteProbe.x,y:noteProbe.y});
  await new Promise(resolve=>setTimeout(resolve,270));
  const notePadding=await evaluate(`(()=>{
    const cell=document.querySelector('#hover-3d-note-probe td'),button=cell.querySelector('button');
    const style=getComputedStyle(button),parent=getComputedStyle(cell);
    return {outerHovered:cell.matches(':hover'),innerHovered:button.matches(':hover'),
      cursor:parent.cursor,outerShadow:parent.boxShadow,cellBackground:parent.backgroundColor,
      liftY:new DOMMatrixReadOnly(style.transform).m42,
      iconOpacity:getComputedStyle(button.querySelector('.inline-note-pencil')).opacity,
      tooltipOpacity:getComputedStyle(button,'::after').opacity,
      buttonShadow:style.boxShadow};
  })()`);
  if(!notePadding.outerHovered||notePadding.innerHovered||notePadding.cursor!=='pointer'||
    notePadding.outerShadow!=='none'||notePadding.cellBackground!=='rgb(247, 250, 248)'||
    Math.abs(notePadding.liftY)>.25||notePadding.buttonShadow!=='none'||
    notePadding.iconOpacity!=='1'||notePadding.tooltipOpacity!=='1')
    throw Error('Note padding must reveal only a subtle pencil and tooltip: '+JSON.stringify(notePadding));
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:noteProbe.innerX,y:noteProbe.innerY});
  await new Promise(resolve=>setTimeout(resolve,270));
  const noteHover=await evaluate(`(()=>{
    const cell=document.querySelector('#hover-3d-note-probe td'),button=cell.querySelector('button');
    const style=getComputedStyle(button),tooltip=getComputedStyle(button,'::after');
    return {active:cell.matches(':hover'),innerHovered:button.matches(':hover'),
      liftY:new DOMMatrixReadOnly(style.transform).m42,
      shadow:style.boxShadow,border:style.borderTopWidth,
      tipContent:tooltip.content,tipOpacity:tooltip.opacity,
      iconOpacity:getComputedStyle(button.querySelector('.inline-note-pencil')).opacity};
  })()`);
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:790,y:10});
  await new Promise(resolve=>setTimeout(resolve,230));
  const noteAfterLeave=await evaluate(`(()=>{
    const button=document.querySelector('#hover-3d-note-probe button');
    return {iconOpacity:getComputedStyle(button.querySelector('.inline-note-pencil')).opacity,
      tipOpacity:getComputedStyle(button,'::after').opacity};
  })()`);
  await evaluate("document.querySelector('#hover-3d-note-probe')?.remove()");
  if(!noteHover.active||!noteHover.innerHovered||
    Math.abs(noteHover.liftY)>.25||noteHover.shadow!=='none'||noteHover.border!=='0px'||
    !noteHover.tipContent.includes('Thêm ghi chú')||noteHover.tipOpacity!=='1'||noteHover.iconOpacity!=='1'||
    noteAfterLeave.iconOpacity!=='0'||noteAfterLeave.tipOpacity!=='0')
    throw Error('Pencil/tooltip must appear only on hover and disappear on leave: '+
      JSON.stringify({noteAtRest,notePadding,noteHover,noteAfterLeave}));
  console.log('LIST_NOTE_PENCIL_HOVER_PASS',
    JSON.stringify({noteAtRest,notePadding,noteHover,noteAfterLeave}));

  // Guest reading typography: all four requested business-text columns must
  // inherit the SAME shared font-size, even under compact/merged wrappers.
  const guestFonts=await evaluate(`(()=>{
    const root=document.createElement('div');
    root.className='app-shell guest-view list-visual-parity';
    root.id='guest-font-parity-probe';
    root.style.cssText='position:fixed;left:-12000px;top:50px;width:900px;--table-font-size:14px';
    root.innerHTML='<table class="data-table item-data-table"><tbody><tr>'+
      '<td data-col-key="content"><div class="compact-document-content">Nội dung trình</div></td>'+
      '<td data-col-key="specificProgress"><button class="inline-note-trigger">Tiến độ hiện tại</button></td>'+
      '<td data-col-key="note"><button class="inline-note-trigger">Ghi chú</button></td>'+
      '<td data-col-key="room" class="compact-merged-cell"><div class="compact-pair-lines"><div><span class="compact-pair-tag">UBND</span><span class="compact-highlight-member">Lãnh đạo / Phòng / CV</span></div></div></td>'+
      '</tr></tbody></table>';
    document.body.appendChild(root);
    const selectors=[
      '[data-col-key="content"] .compact-document-content',
      '[data-col-key="specificProgress"] .inline-note-trigger',
      '[data-col-key="note"] .inline-note-trigger',
      '[data-col-key="room"] .compact-highlight-member',
      '[data-col-key="room"] .compact-pair-tag'
    ];
    const sizes=selectors.map(sel=>getComputedStyle(root.querySelector(sel)).fontSize);
    root.remove();
    return {sizes,allEqual:sizes.every(size=>size==='14px')};
  })()`);
  if(!guestFonts.allEqual)
    throw Error('Guest content/progress/note/personnel must share the chosen body font size: '+JSON.stringify(guestFonts));
  console.log('GUEST_READING_FONT_PARITY_PASS',JSON.stringify(guestFonts));
  // Audit the exact DOM of every CURRENTLY VISIBLE source column in the
  // authenticated-guest fixture, rather than inferring from a single CSS rule.
  // The owner's saved layout/font-size may differ from this isolated fixture.
  const visibleFontAudit=await evaluate(`(()=>{
    const table=document.querySelector('.app-shell.guest-view .item-data-table');
    const row=table?.querySelector('tbody tr.color-row')??table?.querySelector('tbody tr');
    if(!table||!row)return {error:'No visible guest ItemList row'};
    const getSize=node=>node?getComputedStyle(node).fontSize:null;
    const selectors=[
      ['id','.code'],['content','.compact-document-content'],
      ['contentMeta','.compact-document-heading'],
      ['stageLabel','.compact-stage-label'],
      ['stageStatus','.compact-stage-state'],
      ['stageLevel','.compact-stage-level'],
      ['teamText','.compact-highlight-member'],
      ['teamLabel','.compact-pair-tag'],
      ['progressText','.inline-note-trigger'],
      ['statusText','.workflow-status-value'],
      ['pickerText','.cell-picker-trigger']
    ];
    const heading=[...table.querySelectorAll('thead tr.item-heading-row th')]
      .map(th=>({key:th.getAttribute('data-column-key'),text:th.textContent.trim().slice(0,80)}));
    return {tableFont:getSize(table),
      fontVariable:getComputedStyle(table).getPropertyValue('--table-font-size').trim(),
      columns:[...row.querySelectorAll('td[data-col-key]')].map(td=>{
        const key=td.dataset.colKey;
        const segments=selectors.flatMap(([name,selector])=>{
          const found=td.querySelector(selector);
          return found?[{name,size:getSize(found)}]:[];
        });
        return {key,heading:heading.find(h=>h.key===key)?.text??'',
          cellFont:getSize(td),primaryFont:segments[0]?.size??getSize(td),segments};
      })};
  })()`);
  if(visibleFontAudit.error||!visibleFontAudit.columns?.length)
    throw Error('Guest List font audit did not find source columns: '+JSON.stringify(visibleFontAudit));
  console.log('GUEST_LIST_COLUMN_FONT_AUDIT',JSON.stringify(visibleFontAudit));

  // All List business values stay at 12px for a 13px base. The ONLY
  // deliberate 11px exception is the L03 caption (and its inline level text)
  // to keep the original 110px owner-configured rail on one line.
  const compactDisplaySize='12px';
  const l03LabelDisplaySize='11px';
  const inconsistent=visibleFontAudit.columns.flatMap(col=>{
    const target=(member)=>col.key==='partyLevel'&&
      ['primary','stageLabel','stageLevel'].includes(member)
      ?l03LabelDisplaySize:compactDisplaySize;
    const mismatches=[
      ...(col.cellFont===target('cell')?[]:[{member:'cell',size:col.cellFont}]),
      ...(col.primaryFont===target('primary')?[]:[{member:'primary',size:col.primaryFont}]),
      ...col.segments.filter(member=>member.size!==target(member.name))
        .map(member=>({member:member.name,size:member.size}))
    ];
    return mismatches.map(member=>({column:col.key,...member}));
  });
  if(visibleFontAudit.tableFont!=='13px'||inconsistent.length)
    throw Error('Guest List 12px values + 11px L03 captions must match configured 13px base: '+JSON.stringify({inconsistent,visibleFontAudit}));
  console.log('GUEST_LIST_FONT_UNIFIED_PASS',JSON.stringify({
    columns:visibleFontAudit.columns.map(col=>({key:col.key,size:col.primaryFont,segments:col.segments})),
    configured:visibleFontAudit.tableFont,rendered:compactDisplaySize
  }));

  // L03 typography contract across real guest List, synthetic readonly, and
  // granted editable ItemList. Inspect rendered pixels, not only source CSS.
  const l03TypographyProbe=String.raw`(()=>{
    const row=document.querySelector('.item-data-table tbody tr:first-child td[data-col-key="partyLevel"]');
    const stages=[...row?.querySelectorAll('.compact-stage-row')??[]];
    const records=stages.map(stage=>{
      const title=stage.querySelector('.compact-stage-title');
      const label=stage.querySelector('.compact-stage-label');
      const state=stage.querySelector('.compact-stage-state');
      const value=state?.querySelector('.workflow-status-value,.compact-part,.cell-picker-trigger,.cell-picker-value-text');
      const lc=title&&getComputedStyle(title);
      return {field:stage.dataset.stageField,label:title?.textContent?.trim(),
        whiteSpace:lc?.whiteSpace,wordBreak:lc?.wordBreak,
        labelSize:lc?.fontSize,stateSize:state&&getComputedStyle(state).fontSize,
        valueSize:value&&getComputedStyle(value).fontSize,
        labelWidth:label?.getBoundingClientRect().width,
        titleWidth:title?.getBoundingClientRect().width,
        editable:!!state?.querySelector('button.cell-picker-trigger')};
    });
    return {records,layout:row?.dataset.l03Layout??null};
  })()`;
  const verifyL03Typography=async(mode)=>{
    const result=await evaluate(l03TypographyProbe);
    const rows=result.records??[];
    const valid=rows.length===3&&
      rows.every(x=>x.whiteSpace==='nowrap'&&x.wordBreak==='normal'&&
        x.labelSize&&x.stateSize&&x.valueSize===x.stateSize)&&
      rows.filter(x=>x.field!=='progressParty').every(x=>
        x.titleWidth<=x.labelWidth+1)&&
      new Set(rows.map(x=>x.stateSize)).size===1;
    if(!valid)throw Error('L03 '+mode+' label/status font regression: '+JSON.stringify(result));
    console.log('L03_'+mode.toUpperCase()+'_SINGLE_LINE_STATUS_FONT_PASS',JSON.stringify(result));
    return result;
  };
  const l03GuestTypography=await verifyL03Typography('guest');
  // Font slider still works: 16px configuration -> 15px List; 11px stays
  // readable at its floor. Verify every edited value restores on exit.
  const compactSliderProbe=await evaluate(`(()=>{
    const table=document.querySelector('.app-shell.guest-view .item-data-table');
    const row=table?.querySelector('tbody tr.color-row');
    const id=row?.querySelector('td[data-col-key="displayCode"] .code');
    const stage=row?.querySelector('.compact-stage-state');
    if(!table||!id||!stage)return {error:'Missing live List font probe nodes'};
    const prior=table.style.getPropertyValue('--table-font-size');
    const priorPriority=table.style.getPropertyPriority('--table-font-size');
    const read=()=>({
      table:getComputedStyle(table).fontSize,
      id:getComputedStyle(id).fontSize,
      stage:getComputedStyle(stage).fontSize
    });
    try {
      table.style.setProperty('--table-font-size','16px');
      const bigger=read();
      table.style.setProperty('--table-font-size','11px');
      const floor=read();
      return {bigger,floor};
    } finally {
      if(prior)table.style.setProperty('--table-font-size',prior,priorPriority);
      else table.style.removeProperty('--table-font-size');
    }
  })()`);
  if(compactSliderProbe.error||compactSliderProbe.bigger.id!=='15px'||
    compactSliderProbe.bigger.stage!=='15px'||compactSliderProbe.floor.id!=='11px'||
    compactSliderProbe.floor.stage!=='11px')
    throw Error('Compact List must respect the font setting and minimum size: '+JSON.stringify(compactSliderProbe));
  console.log('GUEST_LIST_COMPACT_FONT_SLIDER_PASS',JSON.stringify(compactSliderProbe));
  // L04: measure the actual left edge of every label and value rail on
  // the real guest List, including the larger owner-selected font sizes.
  const staffRailProbe=String.raw`(()=>{
    const table=document.querySelector('.item-data-table');
    if(!table)return {error:'No ItemList table'};
    const prior=table.style.getPropertyValue('--table-font-size');
    const priority=table.style.getPropertyPriority('--table-font-size');
    const spread=xs=>Math.max(...xs)-Math.min(...xs);
    const sizes=[];
    try{
      const auto=table.dataset.listGroupWidths==='auto';
      for(const px of auto?[Number.parseFloat(getComputedStyle(table).fontSize)]:[11,13,16,20]){
        if(!auto)table.style.setProperty('--table-font-size',px+'px');
        const groups=[...table.querySelectorAll('tbody .compact-pair-lines')].map(group=>{
          const rows=[...group.children].map(row=>{
            const tag=row.querySelector('.compact-pair-tag');
            const value=row.querySelector(':scope > .compact-highlight-member,:scope > .compact-staff-inline-values');
            if(!tag||!value)return null;
            const t=tag.getBoundingClientRect(),v=value.getBoundingClientRect();
            return {label:tag.textContent.trim(),left:t.left,width:t.width,value:v.left,
              labelFits:tag.scrollWidth<=tag.clientWidth+1,positive:v.width>0};
          });
          if(rows.length<2||rows.some(r=>!r))return {ok:false,rows};
          return {ok:spread(rows.map(r=>r.left))<=.75&&spread(rows.map(r=>r.width))<=.75&&
            spread(rows.map(r=>r.value))<=.75&&rows.every(r=>r.labelFits&&r.positive),rows};
        });
        sizes.push({px,groups:groups.length,failures:groups.filter(g=>!g.ok)});
      }
    }finally{
      if(prior)table.style.setProperty('--table-font-size',prior,priority);
      else table.style.removeProperty('--table-font-size');
    }
    return {ok:sizes.every(s=>s.groups>0&&!s.failures.length),sizes};
  })()`;
  const verifyStaffRails=async(mode)=>{
    const result=await evaluate(staffRailProbe);
    if(!result.ok)throw Error('L04 label/value rail alignment failed '+mode+' '+JSON.stringify(result));
    console.log('L04_STAFF_RAIL_ALIGNMENT_PASS '+mode+' '+JSON.stringify(result));
  };
  // The outer rails can pass while actual text still starts 8px too far
  // left in an uneditable room. Measure first text glyphs in the real List.
  const staffTextRailProbe=String.raw`(()=>{
    const table=document.querySelector('.item-data-table');
    if(!table)return {ok:false,error:'No table'};
    const groups=[...table.querySelectorAll('tbody .compact-pair-lines')].map(group=>{
      const rows=[...group.children].map(row=>{
        const value=row.querySelector(':scope > .compact-highlight-member,:scope > .compact-staff-inline-values');
        if(!value)return null;
        const picker=value.querySelector('button.cell-picker-trigger');
        const target=picker?.querySelector('.cell-picker-value-text')??value;
        const walker=document.createTreeWalker(target,NodeFilter.SHOW_TEXT);
        let first=null;
        for(let node=walker.nextNode();node;node=walker.nextNode()){
          const index=node.textContent.search(/\S/u);
          if(index<0||node.parentElement?.closest('.cell-history-action,.cell-picker-popover,[role="alert"],[hidden]'))continue;
          const range=document.createRange();
          range.setStart(node,index);range.setEnd(node,index+1);
          const rect=[...range.getClientRects()].find(r=>r.width>0&&r.height>0);
          if(rect){first=rect.left;break;}
        }
        return {field:value.dataset.uiReferencePart??'inline',editable:!!picker,
          left:first,rail:value.getBoundingClientRect().left,padding:getComputedStyle(value).paddingLeft};
      }).filter(Boolean);
      const mixed=rows.some(r=>r.editable)&&rows.some(r=>!r.editable);
      const points=rows.map(r=>r.left);
      const complete=points.every(p=>p!==null);
      const spread=complete?Math.max(...points)-Math.min(...points):null;
      return {mixed,rows,spread,ok:complete&&spread<=.8};
    });
    const mixed=groups.filter(g=>g.mixed);
    return {ok:mixed.length>0&&mixed.every(g=>g.ok),count:mixed.length,
      hasReadonlyRoom:mixed.some(g=>g.rows.some(r=>r.field==='room'&&!r.editable)),
      failures:mixed.filter(g=>!g.ok)};
  })()`;
  const verifyStaffTextRails=async(mode)=>{
    const result=await evaluate(staffTextRailProbe);
    if(!result.ok||!result.hasReadonlyRoom)
      throw Error('L04 mixed-access text alignment failed '+mode+' '+JSON.stringify(result));
    console.log('L04_MIXED_STAFF_TEXT_ALIGNMENT_PASS '+mode+' '+JSON.stringify(result));
  };
  // Default authenticated guest fixture can legitimately have no staff group.
  // Measure it only when grouped; the explicit guest production-chrome fixture
  // below MUST contain the four real grouped fields and pass on every font size.
  if(await evaluate("!!document.querySelector('.item-data-table tbody .compact-pair-lines')"))
    await verifyStaffRails('real-guest');
  else console.log('L04_REAL_GUEST_UNGROUPED_NOT_APPLICABLE');

  // Test three adjacent NQ records with and without a user-assigned row
  // palette. Zebra + 2px separation may NOT erase the saved mint background,
  // direct status tone, or an explicitly highlighted source cell.
  const rowProbe=await evaluate(`(()=>{
    const host=document.createElement('div');host.id='resolution-row-boundary-probe';
    host.style.cssText='position:fixed;left:-12000px;top:80px;width:650px';
    host.innerHTML='<table class="data-table item-data-table" style="width:640px"><tbody>'+
      '<tr class="color-row" data-document-kind="NQ"><td data-col-key="displayCode"><span class="code">NQ01</span></td><td data-col-key="content">Nghị quyết số một</td></tr>'+
      '<tr class="color-row" data-document-kind="NQ"><td data-col-key="displayCode"><span class="code">NQ02</span></td><td data-col-key="content">Nghị quyết số hai</td></tr>'+
      '<tr class="color-row color-mint" data-document-kind="NQ"><td data-col-key="displayCode"><span class="code">NQ03</span></td><td data-col-key="content">Nghị quyết tô màu</td></tr>'+
      '<tr class="color-row" data-document-kind="BC"><td data-col-key="displayCode"><span class="code">BC04</span></td><td data-col-key="content" style="background-color:rgb(255, 249, 220)">Đã đánh dấu ô</td></tr>'+
      '</tbody></table>';
    document.querySelector('.app-shell').appendChild(host);
    const rows=[...host.querySelectorAll('tbody tr')];
    const style=(n)=>getComputedStyle(n);
    const result={
      firstBorder:style(rows[0].cells[0]).borderTopWidth,
      secondBorder:style(rows[1].cells[0]).borderTopWidth,
      nqsBorderColor:style(rows[1].cells[0]).borderTopColor,
      imperialTheme:document.querySelector('.app-shell')?.classList.contains('imperial-sky-theme')??false,
      secondBackground:style(rows[1].cells[1]).backgroundColor,
      mintBackground:style(rows[2].cells[1]).backgroundColor,
      markedBackground:style(rows[3].cells[1]).backgroundColor,
      secondIdRail:style(rows[1].cells[0]).boxShadow,
      idSize:style(rows[1].querySelector('.code')).fontSize
    };
    host.remove();return result;
  })()`);
  if(rowProbe.firstBorder!=='0px'||rowProbe.secondBorder!=='2px'||
    rowProbe.nqsBorderColor!=='rgb(183, 202, 192)'||
    rowProbe.secondBackground!==(rowProbe.imperialTheme?'rgb(245, 249, 253)':'rgb(248, 250, 249)')||
    rowProbe.mintBackground!=='rgb(229, 245, 233)'||
    rowProbe.markedBackground!=='rgb(255, 249, 220)'||
    !rowProbe.secondIdRail.includes('169, 194, 181')||rowProbe.idSize!=='12px')
    throw Error('Adjacent NQ row separation/color preservation failed: '+JSON.stringify(rowProbe));
  console.log('ADJACENT_RESOLUTION_ROWS_PASS',JSON.stringify(rowProbe));



  // Regression: textarea may remain focused for typing after pointer leaves.
  // That MUST NOT look like the active green/blue mouse-hover highlight.
  const inlineProbe=await evaluate(`(()=>{
    const host=document.createElement('div');host.id='inline-hover-off-probe';
    host.style.cssText='position:fixed;left:26px;top:103px;width:345px;z-index:20000;background:#fff;';
    host.innerHTML='<table class="data-table item-data-table" style="width:345px"><tbody><tr><td class="editable-cell" data-col-key="specificProgress"><textarea class="inline-note-textarea" rows="3">Đang xử lý</textarea></td></tr></tbody></table>';
    document.querySelector('.app-shell').append(host);
    const field=host.querySelector('textarea');
    field.focus({preventScroll:true});
    const box=field.getBoundingClientRect();
    return {x:box.left+box.width/2,y:box.top+box.height/2,focused:document.activeElement===field};
  })()`);
  if(!inlineProbe.focused)throw Error('Synthetic multiline editor could not receive focus');
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:inlineProbe.x,y:inlineProbe.y});
  const inlineHover=await evaluate(`(()=>{
    const td=document.querySelector('#inline-hover-off-probe td');
    const area=td?.querySelector('textarea');
    const style=area&&getComputedStyle(area);
    return {active:document.activeElement===area,hover:td?.matches(':hover'),
      border:style?.borderTopColor,shadow:style?.boxShadow};
  })()`);
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:790,y:10});
  const inlineAfterLeave=await evaluate(`(()=>{
    const td=document.querySelector('#inline-hover-off-probe td');
    const area=td?.querySelector('textarea');
    const style=area&&getComputedStyle(area);
    return {active:document.activeElement===area,hover:td?.matches(':hover'),
      border:style?.borderTopColor,shadow:style?.boxShadow,outline:style?.outlineStyle,
      tdShadow:td?getComputedStyle(td).boxShadow:null};
  })()`);
  await evaluate("document.querySelector('#inline-hover-off-probe')?.remove()");
  if(!inlineHover.active||!inlineHover.hover||
    inlineHover.border!=='rgb(167, 216, 237)'||
    !inlineHover.shadow.includes('rgb(221, 243, 253)')||
    !inlineAfterLeave.active||inlineAfterLeave.hover||
    inlineAfterLeave.border!=='rgb(205, 217, 212)'||
    inlineAfterLeave.shadow!=='none'||inlineAfterLeave.outline!=='none'||
    inlineAfterLeave.tdShadow!=='none')
    throw Error('Focused inline textarea kept hover highlight after pointer left: '+JSON.stringify({inlineHover,inlineAfterLeave}));
  console.log('INLINE_HOVER_LEAVE_CLEARS_HIGHLIGHT_PASS',JSON.stringify({inlineHover,inlineAfterLeave}));


  // Guest receives the palette but never an editable palette control.
  const hiddenGuestPalette=await evaluate(`!document.querySelector('.item-header-actions .status-palette-trigger')`);
  if(!hiddenGuestPalette)throw Error('Guest must not receive admin status palette editor');
  // Exercise the saved-palette entry point. L03 intentionally has dedicated
  // default colors, so mutating only generic CSS vars bypasses its real mapping.
  const paletteKey='hdnd.status-palettes.v1:pages:gen:'+SMOKE_GENERATION+':'+SMOKE_OPERATION+':1';
  const previousPalette=await evaluate(`localStorage.getItem(${JSON.stringify(paletteKey)})`);
  const customPalette={version:1,activePresetId:'',presets:[],active:{
    'not-submitted':{text:'#A10022',background:'#F1CBDB'},
    office:{text:'#80531F',background:'#FFEEDA'},
    done:{text:'#256441',background:'#DEF3E5'},
    other:{text:'#426274',background:'#F2F6F9'},otherEnabled:false
  }};
  await evaluate(`localStorage.setItem(${JSON.stringify(paletteKey)},${JSON.stringify(JSON.stringify(customPalette))})`);
  await send('Page.reload');
  await eventually(`(()=>{const node=document.querySelector('.item-data-table tbody .compact-stage-state[data-progress-tone="not-submitted"]');
    return !!node&&getComputedStyle(node).color==='rgb(161, 0, 34)'&&
      getComputedStyle(node).backgroundColor==='rgb(241, 203, 219)';})()`,
    'Saved custom palette did not reach the real guest L03 status',150);
  const paletteCascade=await evaluate(`(()=>{
    const sample=document.querySelector('.item-data-table tbody .compact-stage-state[data-progress-tone="not-submitted"]');
    return {text:getComputedStyle(sample).color,background:getComputedStyle(sample).backgroundColor,
      guestToolsHidden:!document.querySelector('.item-header-actions .status-palette-trigger')};
  })()`);
  if(!paletteCascade.guestToolsHidden)throw Error('Custom palette exposed guest Admin tools');
  console.log('SAVED_CUSTOM_L03_PALETTE_PASS',JSON.stringify(paletteCascade));
  await evaluate(previousPalette===null
    ?`localStorage.removeItem(${JSON.stringify(paletteKey)})`
    :`localStorage.setItem(${JSON.stringify(paletteKey)},${JSON.stringify(previousPalette)})`);
  await send('Page.reload');
  await eventually(`(()=>{const node=document.querySelector('.item-data-table tbody .compact-stage-state[data-progress-tone="not-submitted"]');
    return !!node&&getComputedStyle(node).color==='rgb(163, 45, 70)';})()`,
    'Default palette did not return after restoring saved state',150);
  const sortAndGuestLayout=await evaluate(`(()=>{
    const topbar=document.querySelector('.topbar');
    const nav=document.querySelector('nav.primary-section-switcher');
    const viewport=document.querySelector('.item-table-scroll');
    const summary=document.querySelector('.item-summary-grid');
    const heading=document.querySelector('.item-list-page-title');
    const toolbar=document.querySelector('.list-filter-toolbar');
    const activeBar=document.querySelector('.list-active-filters');
    const status=document.querySelector('.item-filter-status-slot');
    const cardHeader=document.querySelector('.item-data-region .card-header');
    const stt=document.querySelector('.item-heading-row th[data-column-key="stt"]');
    const sort=document.querySelector('.item-heading-row .column-sort-button');
    if(!topbar||!summary||!heading||!toolbar||!viewport||sort||stt||nav)
      return {ok:false,reason:'Guest required layout or authorization regression',
        topbar:!!topbar,summary:!!summary,heading:!!heading,toolbar:!!toolbar,viewport:!!viewport,
        sort:!!sort,stt:!!stt,nav:!!nav};
    // Reloading the saved palette starts with clear filters. A filter bar is
    // conditional on active conditions, while the table order remains fixed.
    const ordered=[topbar,summary,heading,toolbar,...(activeBar?[activeBar]:[]),viewport];
    const rects=ordered.map(x=>x.getBoundingClientRect());
    const gaps=rects.slice(1).map((r,i)=>r.top-rects[i].bottom);
    const order=ordered.slice(1).every((node,index)=>
      !!(ordered[index].compareDocumentPosition(node)&Node.DOCUMENT_POSITION_FOLLOWING));
    const localMenu=document.querySelector('.guest-compact-menu-bar .compact-columns-menu');
    // Preserve L3's semantic order and L4's strict gaps around real filter content.
    const ok=!!order&&gaps.every((gap,i)=>gap>=(i>=3?0:-2)&&gap<([100,24,30,24,30][i]))&&
      summary.querySelectorAll('[data-summary-card]').length===4&&
      document.querySelectorAll('.item-list-page-title').length===1&&
      getComputedStyle(heading).textAlign==='center'&&
      !status&&!cardHeader&&!localMenu;
    return {ok,order:!!order,gaps,summaryCards:summary.querySelectorAll('[data-summary-card]').length,
      heading:heading.textContent.trim(),headerCount:document.querySelectorAll('.item-list-page-title').length,
      hasNav:!!nav,hasEmptyStatus:!!status,hasCounterHeader:!!cardHeader,hasPersonalMenu:!!localMenu};
  })()`);
  if(!sortAndGuestLayout.ok)throw Error('Guest layout regression: '+JSON.stringify(sortAndGuestLayout));
  // V6 L3: old A01/A02 navigation-theme/hover tests run only after
  // real Firebase Emulator Google admin verification below.
  const listHeadingAndLines=await evaluate(`(()=>{
    const card=document.querySelector('.item-data-region .card-header');
    const title=document.querySelector('.item-data-region > .item-list-page-title');
    const headers=[...document.querySelectorAll('.item-heading-row th')];
    const first=headers[0],label=first?.querySelector('.column-heading-label');
    const td=document.querySelector('.item-data-table tbody td');
    const toolbar=document.querySelector('.list-filter-toolbar');
    const border=node=>node?getComputedStyle(node).borderRightWidth:null;
    return {ok:!card&&title?.textContent==='Danh sách các ND trình HĐND'&&
      !document.querySelector('.item-list-summary')&&headers.length>=9&&!!toolbar&&
      !document.querySelector('.item-column-filter-row')&&
      !document.querySelector('th[data-column-key=stt]')&&
      getComputedStyle(label).textAlign==='center'&&
      border(first)==='1px'&&border(td)==='1px',
      heading:title?.textContent,headers:headers.length,toolbar:!!toolbar,
      align:label?getComputedStyle(label).textAlign:null,
      widths:[border(first),border(td)]};
  })()`);
  if(!listHeadingAndLines.ok)throw Error('V2 list header/toolbar or subtle separators regression: '+JSON.stringify(listHeadingAndLines));
  // Current owner requirement: only verified admins receive column sort.
  const guestSortAbsent=await evaluate(`(()=>{
    const header=document.querySelector('.item-heading-row th[data-column-key="displayCode"]');
    const button=header?.querySelector('.column-sort-button');
    if(!header||button||header.classList.contains('column-movable')||header.hasAttribute('aria-sort'))return false;
    const before=[...document.querySelectorAll('.item-data-table tbody tr')].map(row=>row.querySelector('td[data-col-key="displayCode"]')?.textContent).join('|');
    header.click();header.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
    const after=[...document.querySelectorAll('.item-data-table tbody tr')].map(row=>row.querySelector('td[data-col-key="displayCode"]')?.textContent).join('|');
    return before===after&&!header.hasAttribute('aria-sort');
  })()`);
  if(!guestSortAbsent)throw Error('Guest must not see or activate column sort');
  console.log('GUEST_SORT_ABSENT_PASS');
  const guestEditMarkers=await evaluate(`document.querySelectorAll('.item-data-table tbody td.editable-cell').length`);
  if(guestEditMarkers)throw Error('Read-only guest must not see editable-cell markers');
  // Synthetic marked cell tests the one shared editing tooltip without granting
  // guest permissions or writing data; native title delay is not used.
  const instantEditCue=await evaluate(`(()=>{
    const td=document.querySelector('.item-data-table tbody td[data-col-key="room"]');
    const hint=document.getElementById('edit-shared-tooltip');
    if(!td||!hint)return {ok:false,reason:'missing table cell or singleton'};
    td.classList.add('editable-cell');
    let shown=false,hidden=false;
    try{
      td.dispatchEvent(new PointerEvent('pointerover',{bubbles:true,pointerType:'mouse'}));
      const source=td.getBoundingClientRect(),bubble=hint.getBoundingClientRect();
      const overlap=Math.max(0,Math.min(source.right,bubble.right)-Math.max(source.left,bubble.left))*
        Math.max(0,Math.min(source.bottom,bubble.bottom)-Math.max(source.top,bubble.top));
      shown=hint.matches(':popover-open')&&getComputedStyle(hint).display==='flex'&&
        hint.textContent==='Bấm để sửa'&&!td.hasAttribute('title')&&overlap===0;
      td.dispatchEvent(new PointerEvent('pointerout',{bubbles:true,pointerType:'mouse'}));
      hidden=!hint.matches(':popover-open');
    }finally{td.classList.remove('editable-cell');}
    return {ok:shown&&hidden,shown,hidden};
  })()`);
  if(!instantEditCue.ok)throw Error('Immediate edit tooltip regression: '+JSON.stringify(instantEditCue));
  // Emulate a visible history action without modifying guest permissions.
  // The shared hint should immediately switch its label and remain outside.
  const historyHint=await evaluate(`(()=>{
    const td=document.querySelector('.item-data-table tbody td[data-col-key="room"]');
    const tip=document.getElementById('edit-shared-tooltip');
    if(!td||!tip)return false;
    const btn=document.createElement('button');
    btn.type='button';btn.className='cell-history-action';
    btn.dataset.quickTooltip='Xem lần sửa gần nhất';
    td.append(btn);
    try {
      btn.dispatchEvent(new PointerEvent('pointerover',{bubbles:true,pointerType:'mouse'}));
      const a=tip.getBoundingClientRect(),b=btn.getBoundingClientRect();
      const overlap=Math.max(0,Math.min(a.right,b.right)-Math.max(a.left,b.left))*
        Math.max(0,Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top));
      return tip.matches(':popover-open')&&tip.textContent==='Xem lần sửa gần nhất'&&overlap===0;
    }finally{
      btn.dispatchEvent(new PointerEvent('pointerout',{bubbles:true,pointerType:'mouse'}));
      btn.remove();
    }
  })()`);
  if(!historyHint)throw Error('Quick history tooltip must not obscure its action');
  const cellAlignment=await evaluate(`(()=>{
    const doc=document.querySelector('.item-data-table tbody td[data-col-key=content]');
    const head=doc?.querySelector('.compact-document-heading');
    const body=doc?.querySelector('.compact-document-content');
    const whiteSpace=body?getComputedStyle(body).whiteSpace:null;
    const align=doc?getComputedStyle(doc).verticalAlign:null;
    const badge=!!doc?.querySelector('.compact-document-badge');
    const department=!!doc?.querySelector('.compact-document-department');
    // The 08/11 List design centers the L01 group within its table cell.
    // Its business content remains the first internal row and source metadata
    // stays below it. Popup positioning is tested separately.
    const rowsOrdered=!!head&&!!body&&
      body.getBoundingClientRect().bottom<=head.getBoundingClientRect().top+1;
    return {ok:!!doc&&!!head&&!!body&&whiteSpace==='pre-wrap'&&align==='middle'&&badge&&department&&rowsOrdered,
      whiteSpace,align,badge,department,rowsOrdered,head:!!head,body:!!body};
  })()`);
  if(!cellAlignment.ok)throw Error('U01 document top-row/second-row styling regression: '+JSON.stringify(cellAlignment));

  if(await evaluate("!!document.querySelector('.source-column-visibility button')"))
    throw Error('Guest must not change admin source column visibility');


  const visibleRows=await evaluate("document.querySelectorAll('.item-data-table tbody tr').length");
  if(visibleRows!==54)throw Error('All 54 Firebase V2 records should render without 50-row pagination, got '+visibleRows);
  if(await evaluate("!!document.querySelector('.pagination')"))throw Error('Legacy pagination controls should be removed');
  const sticky=await evaluate(`(()=>{
    const scroll=document.querySelector('.item-table-scroll');
    const title=scroll?.querySelector('.item-heading-row th');
    const toolbar=document.querySelector('.list-filter-toolbar');
    const search=toolbar?.querySelector('input[aria-label="Tìm kiếm không dấu"]');
    if(!scroll||!title||!toolbar||!search)return false;
    if(getComputedStyle(scroll.querySelector('thead')).position!=='sticky')return false;
    if(getComputedStyle(title).whiteSpace!=='normal')return false;
    if(document.querySelector('.item-column-filter-row,.item-sticky-search-controls'))return false;
    const before=title.getBoundingClientRect().top;
    if(scroll.scrollHeight<=scroll.clientHeight+30)return false;
    scroll.scrollTop=180;
    const after=title.getBoundingClientRect().top;
    return scroll.scrollTop>=100&&Math.abs(before-after)<3&&
      !!document.querySelector('select[aria-label="Lọc Sở, ngành"]')&&
      !!document.querySelector('select[aria-label="Lọc Phòng"]');
  })()`);
  if(!sticky)throw Error('V2 sticky table heading and compact toolbar scroll must work together');
  await eventually("document.querySelector('.v3-settings-menu .v3-gear-login')!==null",'Anonymous viewer must have gear-only login');
  // UI V4 L3: guest and unauthenticated visitors never mount reference codes.
  const guestReferenceDenied=await evaluate(`(()=>{
    const root=document.querySelector('.app-shell');
    return !root?.hasAttribute('data-ui-reference-active')&&
      !document.querySelector('[data-ui-reference-layer]')&&
      ![...document.querySelectorAll('.v3-settings-menu .options-popover button')]
        .some(button=>button.textContent?.trim()==='Hiện mã khu vực');
  })()`);
  if(!guestReferenceDenied)throw Error('UI V4 L3 guest reference codes must be absent');
  console.log('PR95_UI_V4_L3_APP_GUEST_DEFAULT_OFF_PASS');
  const guestClean=await evaluate(`(()=>{
    const banner=document.querySelector('.demo-banner')?.textContent??'';
    const gear=document.querySelector('.v3-settings-menu');
    const actions=[...gear?.querySelectorAll('.options-popover > button')??[]];
    return !!gear&&actions.length===1&&actions[0].textContent.trim()==='Đăng nhập Google'&&
      !document.querySelector('.guest-signin')&&!document.querySelector('.list-view-box')&&
      !document.querySelector('.version')&&
      !document.querySelector('.source-column-visibility,.compact-columns-menu,.status-palette-trigger,.column-resizer')&&
      !document.querySelector('.brand')&&!document.querySelector('.demo-banner')&&
      !document.querySelector('.settings-mode-bar')&&
      !document.querySelector('.app-footer')&&
      !document.body.textContent?.includes('Có thể bấm trực tiếp vào ô được cấp quyền để sửa thử.')&&
      !document.body.textContent?.includes('Dữ liệu tự cập nhật')&&
      !banner.includes('GID')&&
      !document.querySelector('.notice[role="status"]')?.textContent?.includes('Danh mục và bố trí')&&
      document.querySelector('input[aria-label="Tìm kiếm không dấu"]')?.placeholder==='Tìm kiếm không dấu…'&&
      !!document.querySelector('select[aria-label="Lọc Sở, ngành"]');
  })()`);
  if(!guestClean)throw Error('Anonymous list still exposes admin configuration or outdated filter labels');
  // Guest footer and generic edit hint are intentionally removed. Use the
  // freed space for a vertically scrollable list, with sticky filters intact.
  const listViewport=await evaluate(`(()=>{
    const grid=document.querySelector('.item-table-scroll');
    const styles=grid?getComputedStyle(grid):null;
    return {height:grid?.clientHeight??0,scrollHeight:grid?.scrollHeight??0,
      overflow:styles?.overflowY??'',viewport:window.innerHeight};
  })()`);
  if(listViewport.viewport!==1000||listViewport.height<400||listViewport.height>900||
    listViewport.overflow!=='auto'||listViewport.scrollHeight<=listViewport.height+30)
    throw Error('List must use the taller viewport with its own vertical scrolling: '+JSON.stringify(listViewport));
  console.log('GUEST_LIST_VIEWPORT_EXPANDED_PASS',JSON.stringify(listViewport));
  // Viewport-fit list must own the only vertical scrollbar on normal screens.
  const fit=await evaluate(`(()=>{
    const shell=document.querySelector('.app-shell'),grid=document.querySelector('.item-table-scroll');
    const doc=document.scrollingElement,box=grid?.getBoundingClientRect();
    return {active:shell?.classList.contains('list-fit-page'),window:innerHeight,
      documentHeight:doc?.scrollHeight,documentClientHeight:doc?.clientHeight,
      tableBottom:box?.bottom,tableHeight:box?.height,overflow:grid?getComputedStyle(grid).overflowY:null};
  })()`);
  if(!fit.active||fit.documentHeight>fit.documentClientHeight+3||
    fit.tableBottom>fit.window+3||fit.tableHeight<250||fit.overflow!=='auto')
    throw Error('List page must fit one screen and scroll only inside table: '+JSON.stringify(fit));
  console.log('LIST_VIEWPORT_FIT_PASS',JSON.stringify(fit));
  const tablePosition=await evaluate(`(()=>{
    const grid=document.querySelector('.item-table-scroll'),host=document.querySelector('.item-data-region');
    const activeNode=document.querySelector('.list-active-filters');
    const g=grid.getBoundingClientRect(),h=host.getBoundingClientRect(),
      active=activeNode?.getBoundingClientRect(),style=activeNode?getComputedStyle(activeNode):null;
    const activeMargins=style?parseFloat(style.marginTop)+parseFloat(style.marginBottom):0;
    return {top:g.top-h.top,left:g.left-h.left,height:g.height,width:g.width,
      bottom:g.bottom,activeHeight:active?.height??0,activeMargins,
      gapBelowFilters:active?g.top-active.bottom:null};
  })()`);
  // V6 L4: active filters add a real chip row. Previously the guest
  // List filled a locked viewport, so its bottom never moved. Guests now use
  // content-sized tables: with zero/two results the table MUST shrink rather
  // than leaving hundreds of pixels empty. Still audit exact filter movement,
  // fixed horizontal geometry and content-height fit.
  const assertStable=async(label)=>{
    const result=await evaluate(`(()=>{
      const activeNode=document.querySelector('.list-active-filters');
      const g=document.querySelector('.item-table-scroll').getBoundingClientRect(),
        h=document.querySelector('.item-data-region').getBoundingClientRect(),
        active=activeNode?.getBoundingClientRect(),style=activeNode?getComputedStyle(activeNode):null;
      const activeMargins=style?parseFloat(style.marginTop)+parseFloat(style.marginBottom):0;
      const innerTable=document.querySelector('.item-table-scroll > table');
      return {top:g.top-h.top,left:g.left-h.left,height:g.height,width:g.width,
        bottom:g.bottom,activeHeight:active?.height??0,activeMargins,
        gapBelowFilters:active?g.top-active.bottom:null,
        intrinsic:innerTable?.getBoundingClientRect().height??0,
        naturalGuest:getComputedStyle(document.querySelector('.app-shell')).overflowY==='visible'};
    })()`);
    const filterGrowth=result.activeHeight+result.activeMargins-
      tablePosition.activeHeight-tablePosition.activeMargins;
    const movedOnlyByFilters=Math.abs(result.top-tablePosition.top-filterGrowth)<=2&&
      Math.abs(result.left-tablePosition.left)<=2&&
      Math.abs(result.width-tablePosition.width)<=2;
    const naturalGuestFits=!result.naturalGuest||
      (result.height<=tablePosition.height+2&&
       (result.intrinsic>=result.height-4)&&
       (result.height>=result.intrinsic-4||result.intrinsic>tablePosition.height));
    const oldLockedFit=result.naturalGuest||(
      Math.abs(result.height-tablePosition.height+filterGrowth)<=2&&
      Math.abs(result.bottom-tablePosition.bottom)<=2);
    if(!movedOnlyByFilters||!naturalGuestFits||!oldLockedFit||
      (result.gapBelowFilters!==null&&tablePosition.gapBelowFilters!==null&&
       Math.abs(result.gapBelowFilters-tablePosition.gapBelowFilters)>2))
      throw Error('List grid shifted or guest short result left an empty viewport while '+label+': '+
        JSON.stringify({tablePosition,result,filterGrowth}));
  };

  const started=await evaluate(`(()=>{
    const input=document.querySelector('input[aria-label="Tìm kiếm không dấu"]');
    input?.focus();return !!input;
  })()`);
  if(!started)throw Error('V2 global search input missing');
  await send('Input.insertText',{text:'Không khớp'});
  await eventually("document.querySelector('input[aria-label=\\\"Tìm kiếm không dấu\\\"]')?.value==='Không khớp'",
    'Global search value not shown');
  await eventually("document.querySelector('.item-data-table tbody')?.textContent?.includes('Không tìm thấy nội dung')===true",
    'Global search must constrain table');
  await assertStable('no matching rows');
  await evaluate("document.querySelector('.list-filter-clear')?.click()");
  await eventually("document.querySelector('.item-data-table tbody')?.textContent?.includes('NQ01')===true",
    'Clearing global search did not restore the list');
  await assertStable('clearing global search');
  const began=Date.now();
  await evaluate("document.querySelector('input[aria-label=\\\"Tìm kiếm không dấu\\\"]')?.focus()");
  await send('Input.insertText',{text:'kiem thu'});
  await eventually("document.querySelector('.item-data-table tbody td[data-col-key=\\\"content\\\"] mark.item-search-match')?.textContent?.toLowerCase().includes('kiểm thử')===true",
    'V2 Unicode search highlighting missing');
  const marked=await evaluate(`(()=>{
    const content=[...document.querySelectorAll('.item-data-table tbody td[data-col-key="content"]')];
    const marks=content.flatMap(cell=>[...cell.querySelectorAll('mark.item-search-match')]);
    const source=content[0]?.textContent??'';
    return {matches:marks.length,count:content.length,first:marks[0]?.textContent,
      fullTextPreserved:source.includes('Nội dung kiểm thử'),
      input:document.querySelector('input[aria-label="Tìm kiếm không dấu"]')?.value};
  })()`);
  if(marked.matches<40||!marked.fullTextPreserved||marked.input!=='kiem thu')
    throw Error('Global search must highlight and preserve Vietnamese source text: '+JSON.stringify(marked));
  console.log('V2_CONTENT_SEARCH_MARKED_PASS',JSON.stringify({...marked,elapsedMs:Date.now()-began}));
  await evaluate("document.querySelector('.list-filter-clear')?.click()");
  await eventually("document.querySelectorAll('.item-data-table mark.item-search-match').length===0",
    'Clearing global search must clear yellow marks');
  const highlightLayout=await evaluate(`(()=>{
    const table=document.createElement('table');
    table.className='item-data-table';table.style.cssText='width:228px;table-layout:fixed;';
    const body=table.appendChild(document.createElement('tbody'));
    const row=body.appendChild(document.createElement('tr'));
    const td=row.appendChild(document.createElement('td'));
    td.dataset.colKey='specificProgress';td.style.width='228px';
    const trigger=td.appendChild(document.createElement('button'));
    trigger.className='inline-note-trigger';trigger.type='button';
    trigger.innerHTML='Đã có Tờ trình số <mark class="item-search-match item-search-match-atomic">254</mark> ngày 15/10 trình HĐND TP';
    document.body.appendChild(table);
    const mark=trigger.querySelector('mark'),range=document.createRange();
    range.selectNodeContents(mark);
    const style=getComputedStyle(trigger),markStyle=getComputedStyle(mark);
    const result={justify:style.textAlign,finalLine:style.textAlignLast,
      numberWhitespace:markStyle.whiteSpace,pieces:range.getClientRects().length,
      text:trigger.textContent};
    table.remove();return result;
  })()`);
  if(highlightLayout.justify!=='left'||highlightLayout.finalLine!=='auto'||
    highlightLayout.numberWhitespace!=='nowrap'||highlightLayout.pieces!==1||
    !highlightLayout.text.includes('số 254 ngày'))
    throw Error('Left-aligned progress note must preserve unsplit numeric highlight: '+JSON.stringify(highlightLayout));
  console.log('LEFT_ALIGN_AND_ATOMIC_SEARCH_HIGHLIGHT_PASS',JSON.stringify(highlightLayout));
  const kindOptions=await evaluate(`(()=>{
    const buttons=[...document.querySelectorAll('button[data-summary-kind]')];
    const keys=buttons.map(b=>b.getAttribute('data-summary-kind'));
    const label=buttons[0]?.getAttribute('title');
    const selected=buttons.find(b=>b.getAttribute('data-summary-kind')==='qppl');
    selected?.click();
    return {keys,tooltip:label,pressed:selected?.getAttribute('aria-pressed')};
  })()`);
  // PR95 UI V3 L4: exactly three visible kind chips, not the obsolete
  // V2 unknown-kind buttons. Unknown source records remain in the true total.
  if(kindOptions.keys.join(',')!=='qppl,hc,bc'||
      !kindOptions.tooltip?.includes('bấm lại để bỏ lọc'))
    throw Error('V3 three kind chips invalid: '+JSON.stringify(kindOptions));
  await eventually("document.querySelector('button[data-summary-kind=qppl]')?.getAttribute('aria-pressed')==='true'",
    'QPPL kind chip selection failed');
  await evaluate("document.querySelector('button[data-summary-kind=qppl]')?.click()");
  await eventually("document.querySelector('button[data-summary-kind=qppl]')?.getAttribute('aria-pressed')==='false'",
    'QPPL kind chip second click must clear only kind');

  // Real selected department dropdown must constrain exact string values.
  const v2Department=await evaluate(`(()=>{
    const el=document.querySelector('select[aria-label="Lọc Sở, ngành"]');
    if(!el||el.options.length<2)return false;
    el.value=el.options[1].value;
    el.dispatchEvent(new Event('change',{bubbles:true}));
    return true;
  })()`);
  if(!v2Department)throw Error('V2 department dropdown missing');
  // V6 L4 replaces the obsolete bare count with a scoped N / prefilter
  // denominator and a specifically removable, selected Sở/ngành chip.
  await eventually("document.querySelector('.list-active-filters [data-active-filter-id=department]')?.textContent.includes('Sở')===true && document.querySelector('.list-active-filter-results')?.textContent.trim()==='53/54'",
    'V6 department chip and before-filter denominator did not render');
  // Escape inside dropdown keeps its native behavior and does not erase filters.
  await evaluate(`(()=>{
    const el=document.querySelector('select[aria-label="Lọc Sở, ngành"]');
    el?.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
  })()`);
  if(!await evaluate("!!document.querySelector('select[aria-label=\\\"Lọc Sở, ngành\\\"]')?.value"))
    throw Error('Escape in dropdown wrongly cleared List filters');
  await evaluate("document.querySelector('.list-filter-clear')?.click()");
  await eventually("document.querySelector('select[aria-label=\\\"Lọc Sở, ngành\\\"]')?.value===''",
    'V2 list reset did not clear department');
  console.log('V2_KIND_DEPARTMENT_DROPDOWN_PASS',JSON.stringify(kindOptions));
  // Browser-level Escape guard: one bare Escape outside interactive controls
  // clears AND filters; native Escape inside select was checked above.
  const v2EscReady=await evaluate(`(()=>{
    const select=document.querySelector('select[aria-label="Lọc Sở, ngành"]');
    document.querySelectorAll('details[open]').forEach(node=>node.open=false);
    if(!select||select.options.length<2)return false;
    select.value=select.options[1].value;
    select.dispatchEvent(new Event('change',{bubbles:true}));
    return true;
  })()`);
  if(!v2EscReady)throw Error('V2 Escape browser setup unavailable');
  await eventually("!!document.querySelector('select[aria-label=\\\"Lọc Sở, ngành\\\"]')?.value",
    'V2 Escape setup did not apply department filter');
  await evaluate(`document.body.dispatchEvent(new KeyboardEvent('keydown',
    {key:'Escape',code:'Escape',bubbles:true,cancelable:true}))`);
  await eventually("document.querySelector('select[aria-label=\\\"Lọc Sở, ngành\\\"]')?.value===''",
    'V2 Escape outside controls must clear list conditions');
  console.log('V2_ESC_NATIVE_CONTROL_AND_OUTSIDE_CLEAR_PASS');


  // An unsaved edit must not highlight the whole row in yellow or paint an
  // amber stripe in the detail popup. Explicit user row color rules are separate.
  const noDraftRowYellow=await evaluate(`(()=>{
    const root=document.querySelector('.item-data-table tbody tr');
    if(!root)return false;
    const before=getComputedStyle(root).backgroundColor;
    root.classList.add('dirty-row');
    const after=getComputedStyle(root).backgroundColor;
    root.classList.remove('dirty-row');
    const popup=document.createElement('table');
    popup.className='report-detail-grid';popup.style.position='absolute';popup.style.left='-10000px';
    const body=popup.appendChild(document.createElement('tbody'));
    const test=body.appendChild(document.createElement('tr'));
    document.body.appendChild(popup);
    const plain=getComputedStyle(test).boxShadow;
    test.classList.add('report-grid-row-dirty');
    const dirty=getComputedStyle(test).boxShadow;popup.remove();
    return before===after&&plain===dirty;
  })()`);
  if(!noDraftRowYellow)throw Error('Unsaved record still highlights whole table row');

  // CSS contract for signed-in edit-mode popup using a synthetic cell. Guest
  // smoke may not enter editing; no Firebase write or authentication is needed.
  const compactEditRing=await evaluate(`(()=>{
    const host=document.createElement('div');
    host.className='report-grid-modal';
    host.style.cssText='position:fixed;left:30px;top:30px;width:355px;z-index:99999;';
    host.innerHTML='<table class="data-table report-detail-grid" style="width:340px"><tbody><tr><td class="editable-cell" data-col-key="progressBuild" data-progress-tone="not-submitted"><button type="button" class="cell-value-button cell-picker-trigger">Sở chưa trình</button></td></tr></tbody></table>';
    document.querySelector('.app-shell').append(host);
    const td=host.querySelector('td'),button=host.querySelector('button');
    button.focus({preventScroll:true});
    const parent=getComputedStyle(td),inner=getComputedStyle(button);
    const tdWidth=td.getBoundingClientRect().width;
    const buttonWidth=button.getBoundingClientRect().width;
    const result={ok:parent.boxShadow==='none'&&parent.outlineStyle==='none'&&
      buttonWidth<tdWidth-25&&
      inner.borderColor==='rgb(158, 207, 231)'&&
      inner.boxShadow.includes('rgb(216, 241, 252)')&&
      inner.outlineStyle==='none',
      parentShadow:parent.boxShadow,parentOutline:parent.outlineStyle,
      innerBorder:inner.borderColor,innerShadow:inner.boxShadow,
      innerOutline:inner.outlineStyle,tdWidth,buttonWidth};
    host.remove();return result;
  })()`);
  if(!compactEditRing.ok)throw Error('Popup edit highlight must be a compact soft-color ring, not the entire dark cell: '+JSON.stringify(compactEditRing));
  console.log('POPUP_COMPACT_SOFT_HIGHLIGHT_PASS',JSON.stringify(compactEditRing));

  const modalHoverPoint=await evaluate(`(()=>{
    const host=document.createElement('div');host.id='popup-3d-probe';host.className='report-grid-modal';
    host.style.cssText='position:fixed;left:25px;top:80px;width:355px;z-index:9999;';
    host.innerHTML='<table class="data-table report-detail-grid" style="width:340px"><tbody><tr><td class="editable-cell" data-progress-tone="not-submitted" style="height:70px"><button class="cell-value-button cell-picker-trigger" type="button">Sở chưa trình</button></td></tr></tbody></table>';
    document.querySelector('.app-shell').append(host);
    const r=host.querySelector('td').getBoundingClientRect();
    return {x:r.right-6,y:r.top+r.height/2};
  })()`);
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',...modalHoverPoint});
  await new Promise(resolve=>setTimeout(resolve,270));
  const modalLift=await evaluate(`(()=>{
    const cell=document.querySelector('#popup-3d-probe td'),button=cell.querySelector('button');
    return {parent:getComputedStyle(cell).boxShadow,hover:cell.matches(':hover'),
      buttonHover:button.matches(':hover'),liftY:new DOMMatrixReadOnly(getComputedStyle(button).transform).m42,
      shadow:getComputedStyle(button).boxShadow,
      widths:[cell.getBoundingClientRect().width,button.getBoundingClientRect().width]};
  })()`);
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:785,y:9});
  await new Promise(resolve=>setTimeout(resolve,270));
  const modalReset=await evaluate(`new DOMMatrixReadOnly(getComputedStyle(
    document.querySelector('#popup-3d-probe button')).transform).m42`);
  await evaluate("document.querySelector('#popup-3d-probe')?.remove()");
  if(!modalLift.hover||modalLift.buttonHover||modalLift.parent!=='none'||
    Math.abs(modalLift.liftY+3)>.25||!modalLift.shadow.includes('7px 13px')||
    modalLift.widths[1]>=modalLift.widths[0]-25||Math.abs(modalReset)>.25)
    throw Error('Popup must lift compact inner control, not table cell: '+JSON.stringify({modalLift,modalReset}));
  console.log('HOVER_3D_B_REPORT_POPUP_PASS',JSON.stringify(modalLift));


  // V3: anonymous and non-admin viewers MUST NOT receive any personal
  // compact column menu, sort, or a stale layout write path.
  const compactGuestSafe=await evaluate(`(()=>{
    const menu=document.querySelector('.guest-compact-menu-bar,.compact-columns-menu');
    const sort=document.querySelector('.item-heading-row .column-sort-button');
    return !menu&&!sort&&!!document.querySelector('.list-filter-toolbar')&&
      !document.querySelector('.admin-column-arrange-hint,.item-column-panel,.source-column-visibility')&&
      !document.querySelector('.status-palette-trigger,.column-resizer');
  })()`);
  if(!compactGuestSafe)throw Error('V3 guest received admin-only column or layout controls');
  console.log('V3_GUEST_NO_COMPACT_LAYOUT_CONTROLS_PASS');
  // V2 intentionally has one compact global toolbar and no duplicate column-header filters.
  if(!await evaluate("!!document.querySelector('.list-filter-toolbar')&&!document.querySelector('.item-column-filter-row')"))
    throw Error('V2 toolbar missing or duplicate full-width per-column filter row returned');
  // UI6-R02: this is an actual Emulator Google-provider sign-in in the
  // SAME browser target. Only verified admin may open Reports and A01/A02.
  await eventually("typeof window.__pr95EmulatorGoogleAdminSignIn==='function'",
    'local Emulator Google admin sign-in hook missing');
  const v6AdminIdentity=await evaluate('window.__pr95EmulatorGoogleAdminSignIn()');
  if(v6AdminIdentity?.email!=='cavoixanh638@gmail.com'||
    !v6AdminIdentity?.emailVerified||!v6AdminIdentity?.providerIds?.includes('google.com'))
    throw Error('UI6-R02 verified Emulator Google admin identity missing '+JSON.stringify(v6AdminIdentity));
  await eventually("document.querySelectorAll('nav.primary-section-switcher .primary-section-card').length===3",
    'verified admin A01/A02 not rendered',150);
  console.log('UI6_R02_REAL_ADMIN_THREE_NAV_PASS',JSON.stringify({uid:v6AdminIdentity.uid,provider:'google.com',navCount:3}));
  await eventually("!!document.querySelector('.item-data-table tbody tr:first-child td[data-col-key=\\\"note\\\"] button.cell-history-action')",
    'Verified Admin List history must appear',100);
  if(!await evaluate("!!document.querySelector('.list-font-controls')"))
    throw Error('Verified Admin List font controls missing');
  const listHistory=await evaluate(`(()=>{
    const historyFields=['note','specificProgress'];
    const find=key=>document.querySelector('.item-data-table tbody tr:first-child td[data-col-key="'+key+'"]');
    const buttons=historyFields.map(key=>find(key)?.querySelector('button.cell-history-action'));
    const unrelated=['content','department','progressCouncil'].some(key=>
      !!find(key)?.querySelector('button.cell-history-action'));
    return {ok:buttons.every(Boolean)&&!unrelated,
      labels:buttons.map(button=>button?.getAttribute('aria-label'))};
  })()`);
  if(!listHistory.ok||!listHistory.labels.some(x=>x?.includes('Ghi chú'))||
    !listHistory.labels.some(x=>x?.includes('Tiến độ hiện tại')))
    throw Error('Verified Admin must see history on note and current-progress only: '+JSON.stringify(listHistory));
  for(const field of ['specificProgress','note']){
    await evaluate(`document.querySelector('.item-data-table tbody tr:first-child td[data-col-key="${field}"] button.cell-history-action').click()`);
    await eventually(`!!document.querySelector('dialog.modal[open][aria-label^="Lịch sử sửa đổi"]')`,
      'History dialog did not open for '+field);
    const modalField=await evaluate(`(()=>{
      const dialog=document.querySelector('dialog.modal[open]');
      return {title:dialog?.getAttribute('aria-label'),demo:!!dialog?.querySelector('.note-history-demo')};
    })()`);
    if(!modalField.title?.includes(field==='note'?'Ghi chú':'Tiến độ hiện tại')||
      modalField.demo!==(field==='note'))
      throw Error('History dialog must target exactly the requested column: '+
        JSON.stringify({field,modalField}));
    await evaluate("document.querySelector('dialog.modal[open] button[aria-label=\\\"Đóng cửa sổ\\\"]')?.click()");
    await eventually("!document.querySelector('dialog.modal[open]')",'History dialog did not close');
  }
  console.log('ADMIN_TWO_FIELD_HISTORY_PASS',JSON.stringify(listHistory));
  // Keep the original strict geometry, hover, theme and fixed-size checks;
  // the only change is the correctly authenticated role in which they run.
  // Clear the pointer left by the preceding guest-only CSS hover checks.
  // It may now overlap a newly mounted admin tile and activate its :hover
  // shadow; geometry must measure the unhovered canonical tile state.
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:3,y:880});
  await sleep(280);
  const mainSectionCards=await evaluate(`(()=>{
    const nav=document.querySelector('nav.primary-section-switcher');
    const cards=[...(nav?.querySelectorAll('button.primary-section-card')??[])];
    const labels=cards.map(el=>el.querySelector('.section-card-title')?.textContent);
    const boxes=cards.map(el=>el.getBoundingClientRect());
    const geometry=cards.map(el=>{
      const title=el.querySelector('.section-card-title'),slot=el.querySelector('.section-card-state');
      const r=title?.getBoundingClientRect(),badge=slot?.getBoundingClientRect(),button=el.getBoundingClientRect();
      const range=document.createRange();
      if(title)range.selectNodeContents(title);
      const pieces=range.getClientRects().length;
      return {lines:pieces,rightInset:button.right-(badge?.right??0),
        titleFits:!!r&&!!badge&&r.right<badge.left-2,
        overflow:!!title&&title.scrollWidth>title.clientWidth+1,
        badgeWidth:badge?.width};
    });
    const selected=cards.find(el=>el.classList.contains('active'));
    const unselected=cards.find(el=>!el.classList.contains('active'));
    const activeStyle=selected?getComputedStyle(selected):null;
    const idleStyle=unselected?getComputedStyle(unselected):null;
    const restrainedGradient=activeStyle?.backgroundImage.includes('linear-gradient')&&idleStyle?.backgroundImage==='none';
    const distinct=activeStyle?.backgroundColor!==idleStyle?.backgroundColor;
    const border=activeStyle?parseFloat(activeStyle.borderTopWidth)>=2:false;
    const noIcons=nav.querySelectorAll('.section-card-icon').length===0;
    const activeBadge=!!selected&&getComputedStyle(selected.querySelector('.section-card-state')).backgroundColor!=='rgba(0, 0, 0, 0)';
    const cardDepth=!!activeStyle?.boxShadow.includes('10px 24px')&&!!idleStyle?.boxShadow.includes('4px 14px');
    return {ok:nav?.getBoundingClientRect().width<=1120.5&&
      restrainedGradient&&distinct&&border&&noIcons&&activeBadge&&cardDepth&&
      geometry.length===3&&geometry.every(g=>g.lines===1&&g.titleFits&&!g.overflow&&g.rightInset>=8&&g.rightInset<=29)&&
      Math.abs(geometry[0].rightInset-geometry[1].rightInset)<1&&
      Math.abs(geometry[0].badgeWidth-geometry[1].badgeWidth)<1&&
      cards.length===3&&labels[0]==='Báo cáo tổng hợp'&&
      labels[1]==='Danh sách các ND trình HĐND'&&labels[2]==='Báo cáo nhanh'&&
      boxes.every(box=>box.width>=300&&box.height>=42&&box.height<=72)&&
      !nav.querySelector('.section-card-description')&&
      getComputedStyle(unselected.querySelector('.section-card-state')).visibility==='hidden'&&
      getComputedStyle(selected.querySelector('.section-card-state')).visibility==='visible'&&
      cards.every(el=>el.querySelector('.section-card-state')?.textContent==='Đang xem')&&
      boxes.every(box=>Math.abs(box.width-boxes[0].width)<1&&Math.abs(box.height-boxes[0].height)<1)&&
      cards.filter(el=>el.classList.contains('active')).length===1&&
      !document.querySelector('.brand,.demo-banner,.page-heading,.unknown-note'),
      labels,widths:boxes.map(box=>Math.round(box.width)),geometry,restrainedGradient,distinct,border,noIcons,activeBadge,cardDepth,
      activeShadow:activeStyle?.boxShadow,idleShadow:idleStyle?.boxShadow,
      hovered:cards.map(card=>card.matches(':hover'))};
  })()`);
  if(!mainSectionCards.ok)throw Error('Three main section cards were not rendered cleanly: '+JSON.stringify(mainSectionCards));
  const compactNavigation=await evaluate(`(()=>{
    const nav=document.querySelector('nav.primary-section-switcher');
    const cards=[...(nav?.querySelectorAll('.primary-section-card')??[])];
    return {count:cards.length,heights:cards.map(x=>x.getBoundingClientRect().height),
      focusable:cards.every(x=>x.tagName==='BUTTON'&&!x.disabled),
      active:cards.filter(x=>x.classList.contains('active')).length,
      navGap:parseFloat(getComputedStyle(nav).rowGap)};
  })()`);
  if(compactNavigation.count!==3||compactNavigation.active!==1||
      !compactNavigation.focusable||compactNavigation.heights.some(h=>h>72||h<42))
    throw Error('PR95 compact navigation regression '+JSON.stringify(compactNavigation));
  const compactNavigationShot=await send('Page.captureScreenshot',{format:'png'});
  writeFileSync('hophdnd-pr95-nav-compact-synthetic.png',
    Buffer.from(compactNavigationShot.data,'base64'));
  console.log('PR95_COMPACT_NAVIGATION_PASS',JSON.stringify(compactNavigation));
  console.log('TAB_LABELS_RIGHT_AND_SINGLE_LINE_PASS',JSON.stringify(mainSectionCards.geometry));
  console.log('PRIMARY_CARD_TABS_NO_ICONS_PASS',JSON.stringify({widths:mainSectionCards.widths,cardDepth:mainSectionCards.cardDepth,activeBadge:mainSectionCards.activeBadge}));

  // Theme2 is a visual skin: a very subtle gradient ONLY on the active tab,
  // solid Imperial Sky action buttons, white/ice surfaces elsewhere.
  const imperial=await evaluate(`(()=>{
    const shell=document.querySelector('.app-shell');
    const tabs=[...document.querySelectorAll('nav.primary-section-switcher button.primary-section-card')];
    const active=tabs.find(el=>el.classList.contains('active')),
      inactive=tabs.find(el=>!el.classList.contains('active'));
    const ac=getComputedStyle(active),ic=getComputedStyle(inactive);
    const fixture=document.createElement('div');
    fixture.style.cssText='position:fixed;top:80px;left:30px;z-index:100000;';
    fixture.innerHTML='<button class="button primary">Lưu</button><button class="button ghost">Khác</button><input type="text" />';
    shell.appendChild(fixture);
    const solid=getComputedStyle(fixture.querySelector('.button.primary')),
      ghost=getComputedStyle(fixture.querySelector('.button.ghost'));
    const result={scope:shell.classList.contains('imperial-sky-theme'),
      gradient:ac.backgroundImage,activeInk:ac.color,activeBorder:ac.borderTopColor,
      inactiveFill:ic.backgroundColor,inactiveInk:ic.color,
      actionFill:solid.backgroundColor,actionInk:solid.color,
      ghostInk:ghost.color,activeBox:active.getBoundingClientRect().width,
      inactiveBox:inactive.getBoundingClientRect().width};
    fixture.remove();return result;
  })()`);
  if(!imperial.scope||
    !imperial.gradient.includes('linear-gradient')||
    !imperial.gradient.includes('36, 90, 121')||
    !imperial.gradient.includes('46, 111, 149')||
    imperial.activeInk!=='rgb(248, 251, 253)'||
    imperial.activeBorder!=='rgb(36, 90, 121)'||
    imperial.inactiveFill!=='rgb(242, 248, 252)'||
    imperial.inactiveInk!=='rgb(53, 85, 107)'||
    imperial.actionFill!=='rgb(46, 111, 149)'||
    imperial.actionInk!=='rgb(255, 255, 255)'||
    imperial.ghostInk!=='rgb(53, 85, 107)'||
    Math.abs(imperial.activeBox-imperial.inactiveBox)>1)
    throw Error('Imperial Sky must style chrome without changing geometry: '+JSON.stringify(imperial));
  console.log('THEME2_IMPERIAL_SKY_CHROME_PASS',JSON.stringify(imperial));

  // The inactive label reserves exactly the same space as "Đang xem".
  // Switching either main tab must not resize either button.
  const beforeSwitch=await evaluate(`[...document.querySelectorAll('nav.primary-section-switcher button.primary-section-card')]
    .map(el=>({width:el.getBoundingClientRect().width,height:el.getBoundingClientRect().height}))`);
  await evaluate("document.querySelectorAll('nav.primary-section-switcher button.primary-section-card')[0].click()");
  await eventually("document.querySelector('nav.primary-section-switcher button.primary-section-card:first-child')?.classList.contains('active')===true",
    'Overview tab did not become active');
  const duringSwitch=await evaluate(`[...document.querySelectorAll('nav.primary-section-switcher button.primary-section-card')]
    .map(el=>({width:el.getBoundingClientRect().width,height:el.getBoundingClientRect().height,
      state:getComputedStyle(el.querySelector('.section-card-state')).visibility,
      gradient:getComputedStyle(el).backgroundImage,color:getComputedStyle(el).color}))`);
  await evaluate("document.querySelectorAll('nav.primary-section-switcher button.primary-section-card')[1].click()");
  await eventually("document.querySelector('nav.primary-section-switcher button.primary-section-card[data-ui-reference-nav=items]')?.classList.contains('active')===true",
    'List tab did not become active again');
  const afterSwitch=await evaluate(`[...document.querySelectorAll('nav.primary-section-switcher button.primary-section-card')]
    .map(el=>({width:el.getBoundingClientRect().width,height:el.getBoundingClientRect().height,
      state:getComputedStyle(el.querySelector('.section-card-state')).visibility,
      gradient:getComputedStyle(el).backgroundImage,color:getComputedStyle(el).color}))`);
  const stableSize=beforeSwitch.every((item,i)=>
    Math.abs(item.width-duringSwitch[i].width)<1&&
    Math.abs(item.height-duringSwitch[i].height)<1&&
    Math.abs(item.width-afterSwitch[i].width)<1&&
    Math.abs(item.height-afterSwitch[i].height)<1);
  if(!stableSize||duringSwitch[0].state!=='visible'||duringSwitch[1].state!=='hidden'||
    afterSwitch[0].state!=='hidden'||afterSwitch[1].state!=='visible'||
    !duringSwitch[0].gradient.includes('linear-gradient')||
    duringSwitch[1].gradient!=='none'||
    !afterSwitch[1].gradient.includes('linear-gradient')||
    afterSwitch[0].gradient!=='none')
    throw Error('Main tabs changed size/hidden-label spacing while switching: '+
      JSON.stringify({beforeSwitch,duringSwitch,afterSwitch}));
  console.log('PRIMARY_TABS_FIXED_SIZE_PASS',JSON.stringify({beforeSwitch,duringSwitch,afterSwitch}));

  // Quick report is a real third route. It shows three live tables before
  // any print action; the print preview uses the same current counts.
  await evaluate("document.querySelector('[data-ui-reference-nav=quick-report]').click()");
  await eventually("document.querySelector('[data-quick-report-page]')?.querySelectorAll('[data-quick-report-table]').length===3",
    'Quick report tab must render all three live tables');
  const quickPage=await evaluate(`(()=>{
    const root=document.querySelector('[data-quick-report-page]');
    const cards=[...root.querySelectorAll('[data-quick-count]')].map(x=>x.textContent.trim());
    return {active:document.querySelector('[data-ui-reference-nav=quick-report]')?.getAttribute('aria-current'),
      tables:[...root.querySelectorAll('[data-quick-report-table]')].map(x=>x.dataset.quickReportTable),
      cards,preview:!!root.querySelector('iframe'),counts:root.querySelector('table[data-quick-report-table=stages] tfoot')?.textContent};
  })()`);
  if(quickPage.active!=='page'||quickPage.tables.join(',')!=='stages,departments,rooms'||
    quickPage.cards.length!==3||quickPage.preview||!quickPage.counts?.includes('TỔNG CỘNG'))
    throw Error('Quick report main tab regression '+JSON.stringify(quickPage));
  await eventually("document.querySelector('.quick-report-print')?.disabled===false",'Quick report print not enabled');
  await evaluate("document.querySelector('.quick-report-print').click()");
  await eventually("document.querySelector('iframe[title=\"Xem trước báo cáo nhanh A4\"]')?.contentDocument?.querySelectorAll('table').length===3",
    'Quick report A4 print preview did not load');
  const quickPrint=await evaluate(`(()=>{
    const doc=document.querySelector('iframe[title="Xem trước báo cáo nhanh A4"]').contentDocument;
    return [...doc.querySelectorAll('.kpi strong')].map(x=>x.textContent.trim().replace(/ nội dung$/,''));
  })()`);
  if(JSON.stringify(quickPrint)!==JSON.stringify(quickPage.cards))
    throw Error('Quick report screen and print counts differ '+JSON.stringify({quickPrint,quickPage}));
  await evaluate("document.querySelector('dialog[open] button[aria-label=\"Đóng cửa sổ\"]').click()");
  await eventually("!document.querySelector('dialog[open]')",'Quick report preview did not close');
  await evaluate("document.querySelector('[data-ui-reference-nav=items]').click()");
  await eventually("document.querySelector('[data-ui-reference-nav=items]')?.getAttribute('aria-current')==='page'&&!!document.querySelector('.item-data-table')",
    'List must restore after quick report');
  console.log('QUICK_REPORT_THIRD_TAB_SCREEN_AND_PRINT_PASS',JSON.stringify(quickPage));


  for(const [selector,color] of [['.active','rgb(248, 251, 253)'],[':not(.active)','rgb(53, 85, 107)']]){
    const query='nav.primary-section-switcher .primary-section-card'+selector;
    const p=await evaluate(`(()=>{
      const el=document.querySelector(${JSON.stringify(query)});
      el?.scrollIntoView({block:'center',inline:'nearest'});
      const r=el?.getBoundingClientRect();return r?{x:r.left+r.width/2,y:r.top+r.height/2}:null;
    })()`);
    if(!p)throw Error('No main tab for 3D hover '+selector);
    await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:p.x,y:p.y});
    await new Promise(resolve=>setTimeout(resolve,270));
    const hover=await evaluate(`(()=>{
      const el=document.querySelector(${JSON.stringify(query)});
      const style=getComputedStyle(el);
      return {hover:el.matches(':hover'),liftY:new DOMMatrixReadOnly(style.transform).m42,
        color:style.color,shadow:style.boxShadow,
        titleSize:parseFloat(getComputedStyle(el.querySelector('.section-card-title')).fontSize)};
    })()`);
    if(!hover.hover||Math.abs(hover.liftY+3)>.25||!hover.shadow.includes('12px 24px')||
      hover.color!==color||hover.titleSize<15||hover.titleSize>17)
      throw Error('Main tab 3D or lighter text mismatch: '+JSON.stringify({selector,hover}));
  }
  // V3 cards now start near the top. x=785,y=9 is over a card, NOT mouseleave.
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:3,y:105});
  await new Promise(resolve=>setTimeout(resolve,270));
  const navReset=await evaluate(`[...document.querySelectorAll('nav.primary-section-switcher .primary-section-card')]
    .every(el=>Math.abs(new DOMMatrixReadOnly(getComputedStyle(el).transform).m42)<.25)`);
  if(!navReset)throw Error('Main tabs still elevated after mouseleave');
  console.log('HOVER_3D_B_MAIN_TABS_PASS');


  // Original real Firebase report witness runs only in the verified admin route.
  // Verify the actual Report, not only an inserted CSS probe or a list fixture.
  await evaluate("document.querySelectorAll('nav.primary-section-switcher button.primary-section-card')[0]?.click()");
  await eventually("document.querySelector('.report-table tbody')?.textContent?.includes('Sở kiểm thử')===true",
    'Real Report did not aggregate Firebase V2 seeded department');
  const firebaseReport=await evaluate(`(()=>{
    const tables=[...document.querySelectorAll('.report-surface .report-table')];
    return {tables:tables.length,group:tables.some(table=>
      table.querySelector('tbody')?.textContent?.includes('Sở kiểm thử')),
      counts:tables.flatMap(table=>[...table.querySelectorAll('tbody button.count-drill')]
        .map(button=>Number(button.textContent?.trim())).filter(n=>Number.isFinite(n)&&n>0))};
  })()`);
  if(!firebaseReport.group||firebaseReport.counts.length===0)
    throw Error('Firebase V2 seeded counts are absent from real Report: '+JSON.stringify(firebaseReport));
  console.log('FIREBASE_ONLY_REPORT_REAL_BROWSER_PASS',JSON.stringify(firebaseReport));
  // G00 combined G02+G03: exercise the REAL admin report toolbar, not just
  // a static component fixture. Preview must not write a shared config or
  // alter count cells; Cancel restores the rendered variant in all 5 tables.
  const beforeInlineStyle=await evaluate(`(()=>{
    const tables=[...document.querySelectorAll('.report-surface')];
    const base=tables[0];
    return {count:tables.length,
      style:[...base?.classList??[]].find(x=>x.startsWith('report-style-'))??null,
      counts:tables.flatMap(t=>[...t.querySelectorAll('tbody button.count-drill')]
        .map(b=>Number(b.textContent?.trim())).filter(n=>Number.isFinite(n)&&n>0))};
  })()`);
  if(beforeInlineStyle.count!==5||
     !await evaluate("!!document.querySelector('.inline-g02-mode')"))
    throw Error('G00 real Admin report editor not mounted before visual QA');
  await evaluate("document.querySelector('.inline-g02-mode').click()");
  await eventually("document.querySelectorAll('[data-g03-visual-toolbar]').length===5",
    'G00 live G03 toolbar missing in G02 edit mode');
  const visualToolbar=await evaluate(`(()=>{
    const el=document.querySelector('[data-g03-visual-toolbar]');
    el?.querySelector('button[aria-label="Phông chữ và cỡ chữ"]')?.click();
    return {count:document.querySelectorAll('[data-g03-visual-toolbar]').length};
  })()`);
  await eventually("document.querySelectorAll('[data-g03-visual-toolbar] select option').length===10",
    'G00 10-font menu not rendered on live report');
  const fontAudit=await evaluate(`(()=>{
    const bar=document.querySelector('[data-g03-visual-toolbar]');
    const font=bar?.querySelector('select');
    const size=bar?.querySelector('input[type=range]');
    return {fonts:font?.options.length,min:size?.min,max:size?.max};
  })()`);
  if(fontAudit.fonts!==10||fontAudit.min!=='11'||fontAudit.max!=='20')
    throw Error('G00 real font/size mismatch: '+JSON.stringify(fontAudit));
  await evaluate(`document.querySelector('[data-g03-visual-toolbar] button[aria-label="Phong cách và tô màu báo cáo"]')?.click()`);
  await eventually("document.querySelectorAll('[data-g03-visual-toolbar] input[type=radio]').length===5",
    'G00 palette styles not mounted on real report');
  const nextStyle=await evaluate(`(()=>{
    const styles=[...document.querySelectorAll('[data-g03-visual-toolbar] input[type=radio]')];
    const other=styles.find(x=>!x.checked);
    other?.click();return other?.value??null;
  })()`);
  if(!nextStyle||beforeInlineStyle.style==='report-style-'+nextStyle)
    throw Error('G00 failed to choose alternate visual style: '+JSON.stringify({beforeInlineStyle,nextStyle}));
  await eventually("document.querySelectorAll('.report-surface.report-style-"+nextStyle+"').length===5",
    'G00 visual preview was not applied to all five real report cards');
  const visualDraft=await evaluate(`(()=>{
    const el=document.querySelector('[data-g03-visual-toolbar]');
    const save=[...el.querySelectorAll('button')].find(x=>x.textContent?.includes('Lưu kiểu bảng'));
    return {dirty:!!save&&!save.disabled,
      reported:[...document.querySelectorAll('.report-surface')]
        .flatMap(t=>[...t.querySelectorAll('tbody button.count-drill')]
        .map(b=>Number(b.textContent?.trim())).filter(n=>Number.isFinite(n)&&n>0))};
  })()`);
  if(!visualDraft.dirty||JSON.stringify(visualDraft.reported)!==JSON.stringify(beforeInlineStyle.counts))
    throw Error('G00 live style preview altered counts or cannot be canceled '+JSON.stringify(visualDraft));
  await evaluate(`[...document.querySelector('[data-g03-visual-toolbar]').querySelectorAll('button')]
    .find(b=>b.textContent?.includes('Hủy kiểu bảng'))?.click()`);
  await eventually("document.querySelectorAll('.report-surface."+beforeInlineStyle.style+"').length===5",
    'G00 Cancel did not restore prior report style across all five tables');
  await evaluate("document.querySelector('.inline-g02-mode').click()");
  await eventually("document.querySelectorAll('[data-g03-visual-toolbar]').length===0",
    'G00 visual controls remained after exiting Admin layout mode');
  console.log('G00_REAL_ADMIN_REPORT_VISUAL_PREVIEW_CANCEL_PASS',JSON.stringify({
    fonts:fontAudit.fonts,range:[fontAudit.min,fontAudit.max],
    before:beforeInlineStyle.style,preview:nextStyle,
    countsUnchanged:true,toolbarCount:visualToolbar.count,
  }));

  await evaluate("document.querySelectorAll('nav.primary-section-switcher button.primary-section-card')[1]?.click()");
  await eventually("document.querySelector('.item-data-table tbody')?.textContent?.includes('NQ01')===true",
    'List did not restore Firebase V2 rows after Report navigation');
  // Switching Overview / List must never resize or horizontally relocate the shared page header.
  const sharedGeometry=()=>evaluate(`(()=>{
    const selectors=['.topbar','.nav-tabs'];
    return selectors.map(selector=>{
      const bounds=document.querySelector(selector)?.getBoundingClientRect();
      return bounds?{left:bounds.left,width:bounds.width}:null;
    });
  })()`);
  const originalGeometry=await sharedGeometry();
  for(const [tab,ready] of [['Báo cáo tổng hợp','Báo cáo tổng hợp'],['Danh sách các ND trình HĐND','Danh sách các ND trình HĐND']]){
    const clicked=await evaluate(`(()=>{
      const button=[...document.querySelectorAll('.nav-tabs button')].find(b=>b.querySelector('.section-card-title')?.textContent===${JSON.stringify(tab)});
      button?.click();return !!button;
    })()`);
    if(!clicked)throw Error('Missing navigation tab '+tab);
    await eventually("document.querySelector('.nav-tabs button[aria-current=page] .section-card-title')?.textContent==="+JSON.stringify(ready),"Navigation "+tab);
    const leftover=await evaluate(`(()=>{
      const elements=[...document.querySelectorAll('.page-heading,.demo-banner,main > .unknown-note')];
      return {active:document.querySelector('.nav-tabs button[aria-current=page] .section-card-title')?.textContent,
        elements:elements.map(el=>({class:el.className,text:el.textContent?.slice(0,100),parent:el.parentElement?.className}))};
    })()`);
    if(leftover.elements.length)throw Error('Redundant report/list title, source banner or unclassified notice visible: '+JSON.stringify(leftover));
    if(tab==='Báo cáo tổng hợp'){
      const reports=await evaluate(`(()=>{
        const tables=[...document.querySelectorAll('table.report-table')];
        if(tables.length<2)return {ok:false,reason:'Missing report tables'};
        const headers=tables.map(table=>table.querySelector('thead th:first-child')?.textContent?.trim());
        const widths=tables.map(table=>table.querySelector('thead th:first-child')?.getBoundingClientRect().width);
        return {ok:headers.every(text=>text==='Sở, ngành chủ trì')&&
          widths.every(width=>Math.abs(width-widths[0])<2),headers,widths};
      })()`);
      if(!reports.ok)throw Error('Report first-column heading/width mismatch: '+JSON.stringify(reports));
      const cells=await evaluate(`(()=>{
        const tables=[...document.querySelectorAll('table.report-table')];
        const samples=tables.flatMap(table=>[
          table.querySelector('thead th.report-number-header'),
          table.querySelector('tbody td.report-number'),
          table.querySelector('tfoot td.report-number')
        ]).filter(Boolean);
        const focus=[...document.querySelectorAll('.report-focus-button')];
        const summaries=[...document.querySelectorAll('.report-stage-summary')];
        const percents=tables.flatMap(table=>[...table.querySelectorAll('th.report-percent-col')]);
        const progress=tables.flatMap(table=>[...table.querySelectorAll('td.report-percent-col progress')]);
        const coloredHeaders=tables.flatMap(table=>[...table.querySelectorAll('thead th.report-stage-source')]);
        return {ok:samples.length>=6&&samples.every(cell=>getComputedStyle(cell).textAlign==='center')&&
          focus.length===0&&summaries.length>=8&&percents.length===tables.length&&
          progress.length>=tables.length&&progress.every(el=>el.value>=0&&el.value<=100)&&
          coloredHeaders.length>=1&&tables.every(t=>!!getComputedStyle(t).fontFamily),
          samples:samples.map(cell=>getComputedStyle(cell).textAlign),focus:focus.length,
          summaries:summaries.length,percents:percents.length,progress:progress.length,headers:coloredHeaders.length};
      })()`);
      if(!cells.ok)throw Error('Report numeric alignment or streamlined summary UI missing: '+JSON.stringify(cells));
      const colorConsistency=await evaluate(`(()=>{
        const table=[...document.querySelectorAll('table.report-table')]
          .find(t=>t.querySelector('thead th.report-stage-source'));
        if(!table)return {ok:false,reason:'No source-stage report'};
        const results=['source','office','next','completed'].map(stage=>{
          const css='.report-stage-'+stage;
          const cells=[
            table.querySelector('thead th'+css),
            table.querySelector('tbody td'+css),
            table.querySelector('tfoot td'+css)
          ];
          if(cells.some(cell=>!cell))return {stage,ok:true,skipped:true};
          const backgrounds=cells.map(cell=>getComputedStyle(cell).backgroundColor);
          const foregrounds=cells.map(cell=>getComputedStyle(cell).color);
          const same=backgrounds.every(c=>c===backgrounds[0])&&foregrounds.every(c=>c===foregrounds[0]);
          return {stage,ok:same&&backgrounds[0]!=='rgba(0, 0, 0, 0)'&&
            backgrounds[0]!=='rgb(255, 255, 255)',backgrounds,foregrounds};
        });
        return {ok:results.every(result=>result.ok)&&results.some(result=>result.stage==='source'&&!result.skipped),
          results};
      })()`);
      if(!colorConsistency.ok)throw Error('Report status header/body/footer palette mismatch: '+
        JSON.stringify(colorConsistency));
      // Exact V3 summary-chip contract: only Party says "Bước tiếp theo";
      // Build's pending QĐ and every completed stage have report-specific names.
      // Check text, accessible name and button count together in real Chrome.
      const intermediateChips=await evaluate(`(()=>{
        const expected=[
          {title:'Tiến độ xin ý kiến Thành ủy',labels:['Sở chưa trình','VP đang xử lý','Bước tiếp theo','Đã có TBKL']},
          {title:'Tiến độ trình HĐND xây dựng NQ',labels:['Sở chưa trình','VP đang xử lý','Đã trình, chờ QĐ','Đã có QĐ']},
          {title:'Tiến độ các Nghị quyết và Báo cáo trình HĐND',labels:['Sở chưa trình','VP đang xử lý','Hoàn thành']},
          {title:'Tiến độ trình HĐND ban hành NQ',labels:['Sở chưa trình','VP đang xử lý','Hoàn thành']},
          {title:'Tiến độ trình HĐND ban hành BC',labels:['Sở chưa trình','VP đang xử lý','Hoàn thành']},
        ];
        const reports=[...document.querySelectorAll('.report-surface > .card-header h3')].map(title=>{
          const reportTitle=title.textContent?.replace(/\\(\\d+ nội dung\\)\\s*$/u,'').trim()??'';
          const spec=expected.find(value=>value.title===reportTitle);
          const chips=[...title.closest('.report-surface').querySelectorAll('.report-flow-summary .report-stage-summary')]
            .map(el=>({label:el.querySelector('span')?.textContent?.trim()??'',
              count:Number(el.querySelector('strong')?.textContent??-1),
              aria:el.getAttribute('aria-label'),tag:el.tagName}));
          const labels=chips.map(value=>value.label);
          return {title:reportTitle,labels,expected:spec?.labels,
            ok:!!spec&&JSON.stringify(labels)===JSON.stringify(spec.labels)&&
              chips.every(value=>value.tag==='BUTTON'&&Number.isInteger(value.count)&&
                value.count>=0&&value.aria===
                  reportTitle+' · '+value.label+': '+value.count+' nội dung. Bấm để xem chi tiết')};
        });
        return {ok:reports.length===expected.length&&reports.every(value=>value.ok),reports};
      })()`);
      if(!intermediateChips.ok)throw Error('R-V3-02 report-specific chip labels/aria mismatch: '+JSON.stringify(intermediateChips));
      console.log('R_V3_02_REPORT_STAGE_LABELS_ARIA_PASS',JSON.stringify(intermediateChips.reports));
      const buildHeading=await evaluate(`(()=>{
        const title=[...document.querySelectorAll('.report-surface h3')]
          .find(node=>node.textContent?.includes('Tiến độ trình HĐND xây dựng NQ'));
        const heads=[...(title?.closest('.report-surface')?.querySelectorAll('thead th')??[])]
          .map(cell=>cell.textContent?.trim());
        return heads[1]==='Tổng số nội dung'&&heads[2]==='Sở chưa trình'&&
          !heads.includes('Không phải trình');
      })()`);
      if(!buildHeading)throw Error('Build NQ default must hide Không phải trình, preserving other stage columns');
      // Party report shares Build NQ's independently hidden exemption policy.
      // Real source values "Không phải trình" are normalized before collecting
      // unknown states, so no spurious Chưa chuẩn hóa warning should appear.
      const partyExemption=await evaluate(`(()=>{
        const section=[...document.querySelectorAll('.report-surface')]
          .find(node=>node.querySelector('h3')?.textContent?.includes('Tiến độ xin ý kiến Thành ủy'));
        const heads=[...(section?.querySelectorAll('thead th')??[])].map(el=>el.textContent?.trim());
        const total=section?.querySelector('tfoot td.report-total-col');
        const totalText=total?.querySelector('.count-drill > span')?.textContent?.trim()??
          total?.querySelector('strong')?.textContent?.trim()??'';
        const countText=section?.querySelector('.report-heading-count')?.textContent??'';
        const count=Number(countText.match(/\\d+/)?.[0]??-1);
        return {ok:!!section&&heads[1]==='Tổng số nội dung'&&heads[2]==='Sở chưa trình'&&
          !heads.includes('Không phải trình')&&Number(totalText)===count,
          heads,count,totalText};
      })()`);
      if(!partyExemption.ok)throw Error('Party must hide Không phải trình by default: '+JSON.stringify(partyExemption));
      console.log('PARTY_HIDDEN_EXEMPT_DEFAULT_PASS',JSON.stringify(partyExemption));
      // The excluded Build NQ column must be hidden in the initial view.
      // A middle milestone stays visible and appropriately muted.
      const hiddenBuild=await evaluate(`(()=>{
        const section=[...document.querySelectorAll('.report-surface')]
          .find(node=>node.querySelector('h3')?.textContent?.includes('Tiến độ trình HĐND xây dựng NQ'));
        const table=section?.querySelector('table.report-table');
        const header=[...(table?.querySelectorAll('thead th')??[])];
        const pending=header.find(el=>el.textContent?.includes('Đã trình, chờ QĐ'));
        const total=table?.querySelector('tfoot td.report-total-col');
        const totalText=total?.querySelector('.count-drill > span')?.textContent?.trim() ??
          total?.querySelector('strong')?.textContent?.trim()??'';
        const rendered=section?.querySelector('.report-heading-count')?.textContent??'';
        const count=Number(rendered.match(/\\d+/)?.[0]??-1);
        return {ok:!!pending&&pending.classList.contains('report-stage-next')&&
          !header.some(el=>el.textContent?.trim()==='Không phải trình')&&
          !table?.querySelector('.report-stage-excluded')&&
          Number(totalText)===count,
          pending:pending?.className,header:header.map(el=>el.textContent?.trim()),count,totalText};
      })()`);
      if(!hiddenBuild.ok)throw Error('Build NQ must hide exempt column without altering counted totals: '+JSON.stringify(hiddenBuild));
      console.log('BUILD_NQ_HIDDEN_EXEMPT_DEFAULT_PASS',JSON.stringify(hiddenBuild));
      // Delegated singleton uses one bounded geometry read per newly entered
      // count cell, never a per-frame pointermove read or global style selector.
      const leftReportTitles=await evaluate(`(()=>{
        const titles=[...document.querySelectorAll('.report-surface > .card-header h3')];
        const deltas=titles.map(h=>{
          const header=h.closest('.card-header');
          const head=header?.getBoundingClientRect(),txt=h.getBoundingClientRect();
          return {name:h.textContent?.slice(0,35),leftGap:head?Math.round(txt.left-head.left):null,
            align:getComputedStyle(h).textAlign,
            hasInlineCount:(h.textContent??'').includes(' nội dung)')&&(h.textContent??'').includes('(')};
        });
        return {ok:titles.length===5&&deltas.every(v=>v.leftGap!==null&&v.leftGap>=0&&
          v.leftGap<=32&&(v.align==='left'||v.align==='start')&&v.hasInlineCount)&&
          !document.querySelector('.report-surface .card-header p.muted,.report-flow-note,.report-focus-button'),
          count:titles.length,deltas};
      })()`);
      if(!leftReportTitles.ok)throw Error('Report titles must be left-aligned with inline totals and no redundant note/filter: '+JSON.stringify(leftReportTitles));
      const stageChips=await evaluate(`(()=>{
        const chips=[...document.querySelectorAll('.report-surface .report-flow-summary button.report-stage-summary')];
        const active=chips.filter(c=>!c.disabled);
        const height=chips.map(c=>Math.round(c.getBoundingClientRect().height));
        const labels=chips.slice(0,4).map(c=>c.getAttribute('aria-label'));
        return {ok:chips.length===17&&active.length>0&&height.every(n=>n>=35)&&
          chips.every(c=>c.type==='button'&&c.hasAttribute('aria-label'))&&
          chips.every(c=>(parseInt(c.querySelector('strong')?.textContent??'0',10)===0)===c.disabled),
          count:chips.length,active:active.length,smallest:Math.min(...height),labels};
      })()`);
      if(!stageChips.ok)throw Error('Stage summary chips not enlarged or interactive: '+JSON.stringify(stageChips));

      // Option B applies only to clickable summary buttons. Do not lift
      // a disabled zero-count button or change record selection behavior.
      const stageHoverPoint=await evaluate(`(()=>{
        const button=[...document.querySelectorAll('.report-surface .report-flow-summary button.report-stage-summary')]
          .find(b=>!b.disabled);
        button?.scrollIntoView({block:'center',inline:'nearest'});
        const rect=button?.getBoundingClientRect();
        return rect?{x:rect.left+rect.width/2,y:rect.top+rect.height/2}:null;
      })()`);
      if(!stageHoverPoint)throw Error('No active stage button available for 3D hover B test');
      await send('Input.dispatchMouseEvent',{type:'mouseMoved',...stageHoverPoint});
      await new Promise(resolve=>setTimeout(resolve,270));
      const stageHoverB=await evaluate(`(()=>{
        const button=[...document.querySelectorAll('.report-surface .report-flow-summary button.report-stage-summary')]
          .find(b=>!b.disabled);
        const style=getComputedStyle(button);
        const disabled=[...document.querySelectorAll('.report-surface .report-flow-summary button.report-stage-summary')]
          .find(b=>b.disabled);
        return {hover:button.matches(':hover'),liftY:new DOMMatrixReadOnly(style.transform).m42,
          shadow:style.boxShadow,border:style.borderTopColor,
          disabledLift:disabled?new DOMMatrixReadOnly(getComputedStyle(disabled).transform).m42:null};
      })()`);
      await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:790,y:10});
      if(!stageHoverB.hover||Math.abs(stageHoverB.liftY+3)>.25||
        stageHoverB.border!=='rgb(167, 216, 237)'||
        !stageHoverB.shadow.includes('7px 13px')||
        (stageHoverB.disabledLift!==null&&Math.abs(stageHoverB.disabledLift)>.25))
        throw Error('3D hover B must lift only enabled summary buttons: '+JSON.stringify(stageHoverB));
      console.log('HOVER_3D_B_REPORT_STAGE_PASS',JSON.stringify(stageHoverB));

      const selectedChip=await evaluate(`(()=>{
        const button=[...document.querySelectorAll('.report-surface .report-flow-summary button.report-stage-summary')]
          .find(c=>!c.disabled);
        if(!button)return null;
        const count=Number(button.querySelector('strong')?.textContent??0);
        const label=button.getAttribute('aria-label');
        button.click();
        return {count,label};
      })()`);
      if(!selectedChip)throw Error('No populated stage summary to click');
      await eventually("!!document.querySelector('dialog.report-detail-modal[open]')",
        'Click on stage summary did not open detail list');
      const stageGrid=await evaluate("document.querySelector('dialog.report-detail-modal[open] .report-grid-summary strong')?.textContent??''");
      if(!stageGrid.includes(selectedChip.count+' nội dung'))
        throw Error('Stage summary count and popup selected records differ: '+JSON.stringify({selectedChip,stageGrid}));
      await evaluate("document.querySelector('dialog.report-detail-modal .modal-header button')?.click()");
      await eventually("!document.querySelector('dialog.report-detail-modal[open]')",
        'Stage detail dialog failed to close');

          const sharedTooltip=await evaluate(`(()=>{
        const buttons=[...document.querySelectorAll('.report-surface .count-drill')];
        const tip=document.getElementById('report-shared-tooltip');
        if(!tip||buttons.length<3||tip.dataset.mode!=='delegated')
          return {ok:false,reason:'delegated tooltip host missing'};
        const css=getComputedStyle(tip);
        if(tip.textContent!=='Click để xem chi tiết'||css.width!=='190px'||
          css.height!=='32px'||css.position!=='fixed'||tip.dataset.visible!=='false')
          return {ok:false,reason:'shared fixed panel changed'};
        const styles=[...document.styleSheets];
        const bad=styles.some(sheet=>{
          try{return [...sheet.cssRules].some(rule=>rule.cssText?.includes('body:has(.report-surface .report-table button.count-drill')); }
          catch{return false;}
        });
        if(bad||buttons.some(b=>b.textContent.includes('↗')||b.textContent.includes('Xem')||b.hasAttribute('title')))
          return {ok:false,reason:'global :has or arrows remain'};
        const evt=(type,b,x,y,next=null)=>b.dispatchEvent(new PointerEvent(type,{
          bubbles:true,pointerType:'mouse',clientX:x,clientY:y,relatedTarget:next
        }));
        const a=buttons[0],b=buttons[1];
        evt('pointerover',a,540,380);
        const opened=tip.dataset.visible==='true'&&!a.hasAttribute('aria-describedby');
        evt('pointerout',a,540,380,b);
        evt('pointerover',b,580,380);
        const shared=tip.dataset.visible==='true'&&tip===document.getElementById('report-shared-tooltip')&&
          !b.hasAttribute('aria-describedby');
        evt('pointerout',b,580,380);
        const hidden=tip.dataset.visible==='false';
        let reads=0;const orig=Element.prototype.getBoundingClientRect;
        Element.prototype.getBoundingClientRect=function(){reads++;return orig.call(this);};
        try {
          for(let i=0;i<300;i++){
            const button=buttons[i%buttons.length];
            evt('pointerover',button,540+i%10,380+i%8);
            evt('pointerout',button,540+i%10,380+i%8);
          }
        } finally{Element.prototype.getBoundingClientRect=orig;}
        return {ok:opened&&shared&&hidden&&reads===300&&
          tip.dataset.visible==='false'&&
          document.querySelectorAll('#report-shared-tooltip').length===1,
          opened,shared,hidden,reads,cycles:300,buttons:buttons.length};
      })()`);
      if(!sharedTooltip.ok)throw Error('Delegated tooltip regression: '+JSON.stringify(sharedTooltip));
      console.log('DELEGATED_TOOLTIP_STRESS',JSON.stringify(sharedTooltip));
      const fullCellGeometry=await evaluate(`(()=>{
        const tables=[...document.querySelectorAll('.report-surface .report-table')];
        if(tables.length!==5)return {ok:false,reason:'missing report tables: '+tables.length};
        const buttons=[...document.querySelectorAll('.report-surface .report-table td .count-drill')];
        if(buttons.length===0)return {ok:false,reason:'no populated drill-down cells'};
        const allFull=buttons.every(button=>{
          const td=button.closest('td'),rect=td.getBoundingClientRect(),
            hit=button.getBoundingClientRect();
          return td.classList.contains('report-clickable-cell')&&
            Math.abs(rect.left-hit.left)<=2&&Math.abs(rect.top-hit.top)<=2&&
            Math.abs(rect.width-hit.width)<=2&&Math.abs(rect.height-hit.height)<=2&&
            getComputedStyle(button).position==='absolute'&&
            !!td.querySelector('.report-cell-sizer')&&button.hasAttribute('aria-label');
        });
        const noEmptyActions=[...document.querySelectorAll('.report-surface .report-table td.report-number')]
          .every(td=>{
            const button=td.querySelector('.count-drill');
            return (!!button)===td.classList.contains('report-clickable-cell')&&
              (!td.classList.contains('report-percent-col')||!button)&&
              (td.textContent.trim()!=='—'||!button);
          });
        const bodyTotals=document.querySelectorAll('.report-surface tbody td.report-total-col.report-clickable-cell').length,
          footerTotals=document.querySelectorAll('.report-surface tfoot td.report-total-col.report-clickable-cell').length,
          statusCells=document.querySelectorAll('.report-surface tbody td.report-clickable-cell:not(.report-total-col)').length;
        const bad=buttons.flatMap(button=>{
          const td=button.closest('td'),r=td.getBoundingClientRect(),h=button.getBoundingClientRect();
          const widthDiff=h.width-r.width,heightDiff=h.height-r.height;
          if(Math.abs(widthDiff)<=2&&Math.abs(heightDiff)<=2&&
            Math.abs(r.left-h.left)<=2&&Math.abs(r.top-h.top)<=2&&
            getComputedStyle(button).position==='absolute'&&td.querySelector('.report-cell-sizer'))return [];
          return [{td:td.className,button:button.className,rect:[r.x,r.y,r.width,r.height],
            hit:[h.x,h.y,h.width,h.height],position:getComputedStyle(button).position,
            style:getComputedStyle(td).position,hasSizer:!!td.querySelector('.report-cell-sizer')}];
        }).slice(0,3);
        return {ok:allFull&&noEmptyActions&&bodyTotals>0&&footerTotals>0&&statusCells>0,
          buttons:buttons.length,bodyTotals,footerTotals,statusCells,allFull,noEmptyActions,bad};
      })()`);
      if(!fullCellGeometry.ok)throw Error('Report full-cell hit targets are incomplete: '+JSON.stringify(fullCellGeometry));

      const drillPoint=await evaluate(`(()=>{
        const b=document.querySelector('.report-surface .report-table td.report-clickable-cell .count-drill');
        b?.scrollIntoView({block:'center',inline:'nearest'});
        const r=b?.getBoundingClientRect();
        return r?{x:r.left+Math.max(9,r.width*.15),y:r.top+r.height/2}:null;
      })()`);
      if(!drillPoint)throw Error('No clickable report count');
      await send('Input.dispatchMouseEvent',{type:'mouseMoved',...drillPoint});
      await new Promise(resolve=>setTimeout(resolve,270));
      const drillLift=await evaluate(`(()=>{
        const button=document.querySelector('.report-surface .report-table td.report-clickable-cell .count-drill');
        const td=button.closest('td'),pill=button.querySelector('span');
        const rect=button.getBoundingClientRect(),cell=td.getBoundingClientRect(),ps=getComputedStyle(pill);
        const tdCss=getComputedStyle(td);
        return {hover:button.matches(':hover'),fullHit:Math.abs(rect.width-cell.width)<2,
          cellLift:new DOMMatrixReadOnly(tdCss.transform).m42,cellShadow:tdCss.boxShadow,
          overlayLift:new DOMMatrixReadOnly(getComputedStyle(button).transform).m42,
          pillLift:new DOMMatrixReadOnly(ps.transform).m42,shadow:ps.boxShadow,border:ps.borderTopColor};
      })()`);
      await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:790,y:9});
      await new Promise(resolve=>setTimeout(resolve,270));
      const drillReset=await evaluate(`new DOMMatrixReadOnly(getComputedStyle(
        document.querySelector('.report-surface .report-table td.report-clickable-cell')).transform).m42`);
      if(!drillLift.hover||!drillLift.fullHit||Math.abs(drillLift.overlayLift)>.25||
        Math.abs(drillLift.cellLift+3)>.25||!drillLift.cellShadow.includes('8px 16px')||
        Math.abs(drillLift.pillLift)>.25||drillLift.shadow!=='none'||
        Math.abs(drillReset)>.25)
        throw Error('Report count must retain full-cell hit area and lift whole cell: '+JSON.stringify({drillLift,drillReset}));
      console.log('HOVER_3D_B_REPORT_COUNTERS_PASS',JSON.stringify(drillLift));

      // Compare new cell-only focus against the previous very faint .035
      // fill using the SAME Chrome, DOM, positions and 36 actual mouse moves.
      // CDP CPU counters are diagnostics, not a perceived-latency guarantee.
      const abPoints=await evaluate(`(()=>{
        const first=document.querySelector('.report-surface .report-table tbody tr');
        const buttons=[...(first?.querySelectorAll('.count-drill')??[])];
        if(buttons.length<2)return null;
        buttons[0].scrollIntoView({block:'center',inline:'center'});
        return buttons.slice(0,2).map(button=>{
          const r=button.getBoundingClientRect();
          return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};
        });
      })()`);
      if(!abPoints||abPoints.some(p=>p.x<10||p.x>=1600||p.y<10||p.y>=1000))
        throw Error('Cell-hover A/B positions invalid: '+JSON.stringify(abPoints));
      await send('Performance.enable');
      const abMetric=async()=>{
        const result=await send('Performance.getMetrics');
        return Object.fromEntries(result.metrics.map(m=>[m.name,m.value]));
      };
      const abResults=[];
      for(let round=0;round<2;round++){
        for(const mode of (round===0?['old','new']:['new','old'])){
          await evaluate(`(()=>{
            document.querySelector('#hover-ab-previous')?.remove();
            if(${JSON.stringify(mode)}==='old'){
              const style=document.createElement('style');
              style.id='hover-ab-previous';
              style.textContent='.report-surface .report-table td.report-clickable-cell .count-drill:hover{background:rgba(73,124,98,.035)!important;outline:0!important;}';
              document.head.append(style);
            }
          })()`);
          await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:4,y:4});
          await evaluate('new Promise(r=>requestAnimationFrame(()=>r(true)))');
          const before=await abMetric();
          for(let i=0;i<36;i++){
            const p=abPoints[i%2];
            await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:p.x,y:p.y});
            await evaluate('new Promise(r=>requestAnimationFrame(()=>r(true)))');
          }
          const after=await abMetric();
          const delta=n=>Math.round(((after[n]??0)-(before[n]??0))*1000*100)/100;
          abResults.push({round,mode,styleMs:delta('RecalcStyleDuration'),
            layoutMs:delta('LayoutDuration'),scriptMs:delta('ScriptDuration'),
            taskMs:delta('TaskDuration')});
        }
      }
      await evaluate("document.querySelector('#hover-ab-previous')?.remove()");
      await send('Performance.disable');
      console.log('CELL_HOVER_VISUAL_AB',JSON.stringify(abResults));
      // New 3D B contract: whole clickable report cell lifts, numeric badge
      // stays flat and the invisible button still covers the entire cell.
      await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:4,y:4});
      await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:abPoints[0].x,y:abPoints[0].y});
      await new Promise(resolve=>setTimeout(resolve,270));
      const hoverVisual=await evaluate(`(()=>{
        const button=document.elementFromPoint(${abPoints[0].x},${abPoints[0].y})?.closest('.count-drill');
        if(!button)return {ok:false,reason:'mouse missed the count'};
        const s=getComputedStyle(button),r=button.getBoundingClientRect(),td=button.closest('td').getBoundingClientRect();
        const pill=button.querySelector('span'),badge=getComputedStyle(pill),
          tdStyle=getComputedStyle(button.closest('td'));
        const others=[...document.querySelectorAll('.report-surface .count-drill')].filter(b=>b!==button);
        const onlyOne=others.every(b=>Math.abs(new DOMMatrixReadOnly(
          getComputedStyle(b.closest('td')).transform).m42)<.25);
        const oneCell=Math.abs(r.width-td.width)<3&&Math.abs(r.height-td.height)<3;
        return {ok:s.outlineStyle==='none'&&s.backgroundColor==='rgba(0, 0, 0, 0)'&&
          tdStyle.boxShadow.includes('8px 16px')&&
          Math.abs(new DOMMatrixReadOnly(tdStyle.transform).m42+3)<.25&&
          badge.boxShadow==='none'&&Math.abs(new DOMMatrixReadOnly(badge.transform).m42)<.25&&
          oneCell&&onlyOne,
          fullCellOutline:tdStyle.outline,fill:s.backgroundColor,cellShadow:tdStyle.boxShadow,
          cellLift:new DOMMatrixReadOnly(tdStyle.transform).m42,
          badgeShadow:badge.boxShadow,badgeLift:new DOMMatrixReadOnly(badge.transform).m42,
          oneCell,onlyOne};
      })()`);
      if(!hoverVisual.ok)throw Error('Report count must raise whole clickable cell while numeral stays flat: '+JSON.stringify(hoverVisual));
      console.log('CELL_HOVER_VISUAL_PASS',JSON.stringify(hoverVisual));
      // Real CDP pointer events at the lower-right INSIDE each data cell, not
      // .click() on the number. These corners used to miss the tiny count button.
      for(const selector of [
        '.report-surface tbody td.report-clickable-cell:not(.report-total-col)',
        '.report-surface tbody td.report-total-col.report-clickable-cell',
        '.report-surface tfoot td.report-total-col.report-clickable-cell'
      ]){
        const pos=await evaluate(`(()=>{
          const td=document.querySelector(${JSON.stringify(selector)});
          if(!td)return null;
          td.scrollIntoView({block:'center',inline:'center'});
          const rect=td.getBoundingClientRect(),button=td.querySelector('.count-drill');
          const x=Math.round(rect.right-5),y=Math.round(rect.bottom-5);
          const hit=document.elementFromPoint(x,y);
          return {x,y,covered:hit===button||button.contains(hit),width:rect.width,height:rect.height};
        })()`);
        if(!pos?.covered)throw Error('Cell corner is not clickable: '+selector+' '+JSON.stringify(pos));
        // Reset the pointer outside the scrolling table first. CDP otherwise
        // may keep the same hover target after scrollIntoView/modal close.
        await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:4,y:4});
        await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:pos.x,y:pos.y});
        const tooltipHovered=await evaluate(`(()=>{
          const button=document.elementFromPoint(${pos.x},${pos.y})?.closest('.count-drill');
          const tooltip=document.querySelector('#report-shared-tooltip');
          if(!button||!tooltip)return {ok:false,reason:'no pointed count'};
          const mode=tooltip.dataset.mode;
          const css=getComputedStyle(tooltip);
          const cell=button.getBoundingClientRect(),bubble=tooltip.getBoundingClientRect();
          const near=Math.abs((bubble.left+bubble.width/2)-(cell.left+cell.width/2))<240&&
            Math.min(Math.abs(bubble.top-cell.bottom),Math.abs(bubble.bottom-cell.top))<100;
          const visible=mode==='delegated'&&css.visibility==='visible'&&
            tooltip.dataset.visible==='true'&&near;
          const dx=Math.max(0,Math.min(cell.right,bubble.right)-Math.max(cell.left,bubble.left));
          const dy=Math.max(0,Math.min(cell.bottom,bubble.bottom)-Math.max(cell.top,bubble.top));
          return {ok:visible&&dx*dy===0&&tooltip.textContent==='Click để xem chi tiết'&&
              !button.textContent.includes('↗')&&
              !button.hasAttribute('aria-describedby'),mode,visibility:css.visibility,near,
              cell:[Math.round(cell.left),Math.round(cell.top)],
              tooltip:[Math.round(bubble.left),Math.round(bubble.top)]};
        })()`);
        if(!tooltipHovered?.ok)throw Error('Real pointer did not reveal native-anchored tooltip: '+selector+' '+JSON.stringify(tooltipHovered));
        await send('Input.dispatchMouseEvent',{type:'mousePressed',x:pos.x,y:pos.y,button:'left',clickCount:1});
        await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:pos.x,y:pos.y,button:'left',clickCount:1});
        await eventually("!!document.querySelector('dialog.report-detail-modal[open]')",
          'Full-cell corner click failed: '+selector);
        // UI6-R02: Reports only after verified Emulator Google admin.
        // This is ADMIN VIEW MODE, explicitly not a guest report popup.
        // Keep readonly fields, column filters, history and count-click QA.
        const reportGrid=await evaluate(`(()=>{
          const modal=document.querySelector('dialog.report-detail-modal[open]');
          const grid=modal?.querySelector('.report-detail-grid');
          const cols=grid?.querySelectorAll('thead tr:first-child th').length??0;
          const rows=grid?.querySelectorAll('tbody tr').length??0;
          const editing=!!grid?.querySelector('tbody button.cell-picker-trigger,tbody input.custom-cell-input');
          const history=['note','specificProgress'].map(key=>
            grid?.querySelector('tbody tr:first-child td[data-col-key="'+key+'"] button.cell-history-action'));
          const irrelevant=!!grid?.querySelector('tbody tr:first-child td[data-col-key="content"] button.cell-history-action');
          return {ok:!!modal&&cols>=6&&cols<16&&rows>=1&&!editing&&
            !!grid?.querySelector('.report-grid-filter-row input,.report-grid-filter-row select')&&
            history.every(Boolean)&&!irrelevant,
            cols,rows,editing,historyButtons:history.filter(Boolean).length,irrelevant};
        })()`);
        if(!reportGrid.ok)throw Error('Verified admin view-only report grid/history regression: '+JSON.stringify(reportGrid));
        if(selector==='.report-surface tbody td.report-clickable-cell:not(.report-total-col)'){
          // Verified admin in view mode can inspect audit without activating
          // an editor; no guest authorization is claimed.
          await evaluate("document.querySelector('dialog.report-detail-modal[open] td[data-col-key=\\\"note\\\"] button.cell-history-action')?.click()");
          await eventually("!!document.querySelector('dialog.modal[open][aria-label^=\\\"Lịch sử sửa đổi\\\"]')",
            'Admin view-only report history must open');
          const historyTitle=await evaluate(`[...document.querySelectorAll('dialog.modal[open]')].map(el=>el.getAttribute('aria-label')).find(x=>x?.includes('Lịch sử sửa đổi'))`);
          if(!historyTitle?.includes('Ghi chú'))throw Error('Admin view-only popup opened wrong history field: '+historyTitle);
          await evaluate("document.querySelector('dialog.modal[open][aria-label^=\\\"Lịch sử sửa đổi\\\"] button[aria-label=\\\"Đóng cửa sổ\\\"]')?.click()");
          await eventually("!document.querySelector('dialog.modal[open][aria-label^=\\\"Lịch sử sửa đổi\\\"]')",
            'Admin view-only nested history did not close');
          console.log('UI6_R02_ADMIN_VIEW_ONLY_REPORT_POPUP_HISTORY_PASS',historyTitle);
        }
        if(selector!=='.report-surface tfoot td.report-total-col.report-clickable-cell'){
          await evaluate("document.querySelector('dialog.report-detail-modal .modal-header button')?.click()");
          await eventually("!document.querySelector('dialog.report-detail-modal[open]')",
            'Intermediate detail dialog failed to close');
        }
      }
      const detailBackdrop=await evaluate(`(()=>{
        const dialog=document.querySelector('dialog.report-detail-modal[open]');
        return !!dialog&&getComputedStyle(dialog,'::backdrop').backdropFilter==='none';
      })()`);
      if(!detailBackdrop)throw Error('Report detail modal backdrop blur was not disabled');
      await evaluate("document.querySelector('dialog.report-detail-modal .modal-header button')?.click()");
      await eventually("!document.querySelector('dialog.report-detail-modal[open]')",
        'Report detail did not close promptly');
    }
    const geometry=await sharedGeometry();
    for(let i=0;i<originalGeometry.length;i++){
      if(!geometry[i]||!originalGeometry[i])throw Error('Missing shared nav geometry');
      if(Math.abs(geometry[i].left-originalGeometry[i].left)>2||
        Math.abs(geometry[i].width-originalGeometry[i].width)>2)
        throw Error('Page chrome shifted when switching '+tab+': '+JSON.stringify({geometry,originalGeometry}));
    }
  }
  // Regression: a tab with custom width centers top controls, two section cards,
  // and page content on the same vertical edges, rather than keeping nav at x=0.
  const alignedCustomWidth=async(width)=>evaluate(`(()=>{
    const shell=document.querySelector('.app-shell');
    shell.style.setProperty('--page-content-width',${JSON.stringify(width+'px')});
    const all=['.topbar','.nav-tabs','main']
      .map(selector=>document.querySelector(selector)?.getBoundingClientRect());
    const expected=Math.min(window.innerWidth-40,${width});
    const reference=all[2],nav=all[1],top=all[0];
    const gear=document.querySelector('header.v3-shell-topbar .v3-settings-menu > summary')?.getBoundingClientRect();
    // V3 intentionally uses a zero-height, full-width corner-gear header.
    // Retain strict centering of the two wide cards relative to page content,
    // while checking that the separate compact 28px gear stays in the right corner.
    return {ok:all.every(r=>!!r)&&reference.width>=expected-15&&
      Math.abs((top.left+top.right)/2-(reference.left+reference.right)/2)<=3&&
      top.left>=0&&top.right<=window.innerWidth+1&&top.width>=nav.width&&
      !!gear&&gear.width>=27&&gear.width<=29&&
      gear.left>=nav.right&&gear.right>=top.right-40&&gear.right<=top.right+2&&
      nav.width<=1120.5&&Math.abs((nav.left+nav.right)/2-(reference.left+reference.right)/2)<=3&&
      reference.left>=0&&reference.right<=window.innerWidth+1,
      shellClass:shell.className,activeTab:document.querySelector('.nav-tabs button[aria-current=page]')?.textContent?.trim(),
      mainCssWidth:getComputedStyle(document.querySelector('main')).width,
      boxes:all.map(r=>r?{left:r.left,width:r.width}:null),
      gear:gear?{left:gear.left,right:gear.right,width:gear.width}:null};
  })()`);
  for(const customWidth of [850,1280]){
    const aligned=await alignedCustomWidth(customWidth);
    if(!aligned.ok)throw Error('Top navigation not centered with '+customWidth+'px content: '+JSON.stringify(aligned));
  }
  await evaluate("document.querySelector('.app-shell')?.style.removeProperty('--page-content-width')");
  // Exercise the exact settings menu markup with the production CSS even in the guest-only
  // mock session. No login or Firebase mutation is required to catch cramped nested-summary CSS.
  const settingsMenuLayout=async()=>evaluate(`(()=>{
    const host=document.querySelector('.topbar .top-actions');
    if(!host)return {ok:false,reason:'No topbar actions'};
    let menu=document.getElementById('smoke-two-entry-settings');
    if(!menu){
      menu=document.createElement('details');menu.id='smoke-two-entry-settings';
      menu.className='options-menu';
      menu.innerHTML='<summary aria-label="Cài đặt">⚙</summary><div class="options-popover"><button type="button">Chỉnh sửa</button><button type="button">Tài khoản và dữ liệu</button></div>';
      host.append(menu);
    }
    menu.open=true;
    const pop=menu.querySelector('.options-popover');
    const buttons=[...pop.querySelectorAll(':scope > button')];
    const rect=pop.getBoundingClientRect();
    const buttonRects=buttons.map(button=>button.getBoundingClientRect());
    const ok=buttons.length===2 &&
      buttons.map(button=>button.textContent.trim()).join('|')==='Chỉnh sửa|Tài khoản và dữ liệu' &&
      pop.querySelectorAll('summary, details').length===0 &&
      rect.width>200&&rect.width<=280 &&
      rect.left>=-1&&rect.right<=window.innerWidth+1 &&
      buttonRects.every(bounds=>bounds.width>=200 && bounds.height>=36 && bounds.height<=52) &&
      buttons.every(button=>getComputedStyle(button).wordBreak==='normal');
    return {ok,viewport:window.innerWidth,rect:{left:rect.left,right:rect.right,width:rect.width},buttons:buttonRects.map(b=>({width:b.width,height:b.height}))};
  })()`);
  const desktopMenu=await settingsMenuLayout();
  if(!desktopMenu.ok)throw Error('Two-item settings menu geometry broken on desktop: '+JSON.stringify(desktopMenu));
  await send('Emulation.setDeviceMetricsOverride',{width:390,height:850,deviceScaleFactor:1,mobile:false});
  const mobileMenu=await settingsMenuLayout();
  if(!mobileMenu.ok)throw Error('Two-item settings menu geometry broken on 390px screen: '+JSON.stringify(mobileMenu));
  await send('Emulation.setDeviceMetricsOverride',{width:1600,height:1000,deviceScaleFactor:1,mobile:false});
  await evaluate("document.getElementById('smoke-two-entry-settings')?.remove()");
  // The full-width site chrome must use wide displays instead of a legacy 1600px cap;
  // report/list page contents can have independent, narrower widths.
  await send('Emulation.setDeviceMetricsOverride',{width:2200,height:1000,deviceScaleFactor:1,mobile:false});
  const wideShell=await evaluate(`(()=>{
    const shell=document.querySelector('.app-shell'),top=document.querySelector('.topbar');
    const main=document.querySelector('main');
    const sr=shell?.getBoundingClientRect(),tr=top?.getBoundingClientRect(),mr=main?.getBoundingClientRect();
    return !!sr&&!!tr&&!!mr&&sr.width>2000&&tr.width>2000&&
      getComputedStyle(shell).maxWidth==='none'&&mr.width<=sr.width;
  })()`);
  if(!wideShell)throw Error('Site shell still capped on 2200px desktop display');
  await send('Emulation.setDeviceMetricsOverride',{width:1600,height:1000,deviceScaleFactor:1,mobile:false});
  // UI6-R02: previous report, popup and tab checks used a genuine local
  // Emulator Google admin. Log out through Firebase UI, then check guest
  // List and gear without creating any admin/route bypass.
  await evaluate("(()=>{const menu=document.querySelector('details.v3-settings-menu');"+
    "if(!menu)throw Error('Admin gear missing');menu.open=true;"+
    "const account=[...menu.querySelectorAll('.options-popover button')].find(b=>b.textContent.trim()==='Tài khoản');"+
    "if(!account)throw Error('Verified admin account action missing');account.click();})()");
  await eventually("!!document.querySelector('section[aria-label=\"Tài khoản Firebase\"]')",
    'verified admin account panel missing',100);
  await evaluate("(()=>{const b=[...document.querySelectorAll('section[aria-label=\"Tài khoản Firebase\"] button')].find(b=>b.textContent.trim()==='Đăng xuất');"+
    "if(!b)throw Error('Real Firebase logout missing');b.click();})()");
  await eventually("!!document.querySelector('.v3-settings-menu .v3-gear-login')&&"+
    "!!document.querySelector('.item-data-region')&&!document.querySelector('nav.primary-section-switcher')",
    'real Firebase signout must return to guest List without navigation',150);
  if(await evaluate("!!document.querySelector('.list-font-controls,.item-data-table .cell-history-action,dialog[aria-label^=\\\"Lịch sử sửa đổi\\\"]')"))
    throw Error('Signout left admin-only history/font controls');
  console.log('SIGNOUT_HISTORY_AND_FONT_HIDDEN_PASS');
  console.log('UI6_R02_REAL_AUTH_SIGNOUT_RETURNS_GUEST_LIST_NO_NAV_PASS');

  // The guest must NEVER enter an account/settings page from a public UI
  // action; login is only inside the small corner gear, without triggering
  // real Google OAuth in the synthetic Chrome check.
  const guestOptions=await evaluate(`(()=>{
    const gear=document.querySelector('details.v3-settings-menu');
    const summary=gear?.querySelector('summary[aria-label="Cài đặt"]');
    if(!gear||!summary)return {ok:false};summary.click();
    const links=[...gear.querySelectorAll('.options-popover > button')].map(x=>x.textContent?.trim());
    const nav=document.querySelector('nav.primary-section-switcher');
    const tabs=[...nav?.querySelectorAll('.primary-section-card')??[]];
    const gr=gear.getBoundingClientRect(),sr=summary.getBoundingClientRect();
    return {ok:gear.open&&links.length===1&&links[0]==='Đăng nhập Google'&&
      !document.querySelector('.settings-hub-tabs,.account-source-actions,.source-column-visibility')&&
      !document.querySelector('.guest-signin')&&
      !document.querySelector('.app-shell.settings-page')&&
      tabs.length===0&&!nav&&
      !!document.querySelector('.item-data-region .item-list-page-title')&&
      sr.width===28&&sr.height===28&&gr.right>innerWidth-85,
      actions:links,gear:{right:gr.right,top:sr.top,width:sr.width,height:sr.height},
      tabs:tabs.map(t=>t.getBoundingClientRect().height)};
  })()`);
  if(!guestOptions.ok)throw Error('UI6-R02 guest corner gear, zero navigation cards or admin guard failed: '+JSON.stringify(guestOptions));
  const shot=await send('Page.captureScreenshot',{format:'png'});
  writeFileSync('hophdnd-ui-smoke-pass.png',Buffer.from(shot.data,'base64'));
  console.log('UI6_R02_GUEST_ZERO_NAV_GEAR_ADMIN_HIDDEN_PASS',JSON.stringify(guestOptions));

  // Open the real ItemList component in a standalone, synthetic-only QA mount.
  // This is not the deployed admin user journey; it verifies actual production
  // merged-cell JSX + CSS, filters and options without live credentials.
  await send('Emulation.setDeviceMetricsOverride',{width:1600,height:1000,deviceScaleFactor:1,mobile:false});
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+'/compact-qa/compact-qa.html'});
  await eventually("document.querySelector('[data-qa=compact-real-itemlist] .item-heading-row')!==null",
    'Real ItemList compact QA did not mount');
  // U01/U02 mandatory in the REAL ItemList, irrespective of legacy stored flags.
  const desktopGroups=await evaluate(`(()=>{
    const table=document.querySelector('.item-data-table');
    const columns=[...document.querySelectorAll('.item-heading-row th')]
      .map(x=>x.getAttribute('data-column-key'));
    const row=document.querySelector('.item-data-table tbody tr');
    const doc=row?.querySelector('td[data-col-key=content]');
    const stages=row?.querySelector('td[data-col-key=partyLevel]');
    const team=row?.querySelector('td[data-col-key=room]');
    const labels=[...stages?.querySelectorAll('.compact-stage-label')??[]]
      .map(x=>x.textContent?.trim());
    const docTop=doc?.querySelector('.compact-document-heading');
    const kind=docTop?.querySelector('.compact-document-badge');
    const department=docTop?.querySelector('.compact-document-department');
    return {ok:columns.length===6&&new Set(columns).size===6&&
      columns.includes('content')&&columns.includes('partyLevel')&&columns.includes('room')&&
      !columns.some(k=>['type','department','progressParty','progressBuild','progressCouncil',
        'specialist','ubndLeader','vpLeader'].includes(k))&&
      !!kind&&!!department&&!!doc?.querySelector('.compact-document-content')&&
      kind.textContent?.includes('QPPL')&&department.textContent?.includes('Sở mẫu A')&&
      stages?.querySelectorAll('.compact-stage-row').length===3&&
      labels.some(x=>x.includes('Thành ủy'))&&labels.some(x=>x.includes('Trình Xây dựng NQ'))&&
      labels.some(x=>x.includes('Trình ban hành NQ'))&&
      team?.textContent?.includes('Phòng mẫu 1')&&
      !table.querySelector('.editable-cell')&&
      !!document.querySelector('.compact-columns-menu'),
      columns,labels,documentHeading:docTop?.textContent?.trim(),staff:team?.textContent?.slice(0,140)};
  })()`);
  if(!desktopGroups.ok)throw Error('U01/U02/team desktop regression: '+JSON.stringify(desktopGroups));
  console.log('COMPACT_U01_U02_DESKTOP_PASS',JSON.stringify(desktopGroups));
  await evaluate("document.querySelector('.inline-g01-search-trigger').click()");
  await eventually("!!document.querySelector('.inline-g01-search-popover')",'Admin search scope failed to open');
  const searchGeometry=await evaluate(`(()=>{
    const trigger=document.querySelector('.inline-g01-search-trigger');
    const panel=document.querySelector('.inline-g01-search-popover');
    const t=trigger.getBoundingClientRect(),p=panel.getBoundingClientRect();
    const gap=panel.dataset.popoverSide==='above'?t.top-p.bottom:p.top-t.bottom;
    const expectedRight=Math.min(innerWidth-12,Math.max(t.right,p.width+12));
    return {ok:Math.abs(p.right-expectedRight)<3&&gap>=0&&gap<=14&&p.left>=0&&p.right<=innerWidth,
      gap,left:p.left,right:p.right,expectedRight};
  })()`);
  if(!searchGeometry.ok)throw Error('Search scope must anchor to Cot tim: '+JSON.stringify(searchGeometry));
  await evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))");
  await eventually("!document.querySelector('.inline-g01-search-popover')",'Escape did not close admin search scope');
  console.log('ADMIN_SEARCH_SCOPE_ANCHORED_PASS',JSON.stringify(searchGeometry));

  const l03ReadonlyTypography=await verifyL03Typography('readonly');
  // Admin saved-wide-layout reproduction: when the six-column sum exceeds
  // the screen, fit ordinary columns to the measured scroll viewport while
  // preserving the five L03 tracks. This test never touches real Firebase.
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+'/compact-qa/compact-qa.html?wide-cols=1'});
  await eventually("!!document.querySelector('.item-data-table tbody tr .compact-stage-row')",
    'Wide-source-width ItemList QA did not mount');
  const wideFit=await evaluate(`(()=>{
    const viewport=document.querySelector('.item-data-region .item-table-scroll');
    const table=viewport?.querySelector('.item-data-table');
    const headers=[...table?.querySelectorAll('thead .item-heading-row th')??[]];
    const columns=[...table?.querySelectorAll('colgroup col')??[]];
    const l03=table?.querySelector('tbody tr:first-child td[data-l03-layout] .compact-stages');
    const labels=[...l03?.querySelectorAll('.compact-stage-label')??[]];
    const contentIndex=headers.findIndex(h=>h.dataset.columnKey==='content');
    const l03Index=headers.findIndex(h=>h.dataset.columnKey==='partyLevel');
    const handles=headers.map(h=>({key:h.dataset.columnKey,resize:!!h.querySelector('.column-resizer')}));
    return {viewport:viewport?.clientWidth,tableWidth:table?.getBoundingClientRect().width,
      scrollWidth:viewport?.scrollWidth,scrollExcess:viewport?viewport.scrollWidth-viewport.clientWidth:null,
      headers:headers.map(h=>h.dataset.columnKey),columns:columns.map(c=>c.getBoundingClientRect().width),
      contentIndex,l03Index,handles,
      labelWidths:labels.map(el=>({text:el.textContent.trim(),scroll:el.scrollWidth,client:el.clientWidth})),
      l03Scroll:l03?.scrollWidth,l03Client:l03?.clientWidth};
  })()`);
  console.log('ADMIN_WIDE_SAVED_COLUMN_FIT_AUDIT',JSON.stringify(wideFit));
  if(!wideFit.viewport||wideFit.tableWidth>wideFit.viewport+2||wideFit.scrollExcess>2||
    wideFit.contentIndex<0||wideFit.l03Index!==wideFit.contentIndex+1||
    !wideFit.handles.find(h=>h.key==='content')?.resize||
    wideFit.labelWidths.some(x=>x.scroll>x.client+1)||
    wideFit.l03Scroll>wideFit.l03Client+1)
    throw Error('Wide admin List must fit without outer/inner scroll and expose content/L03 drag: '+
      JSON.stringify(wideFit));
  console.log('ADMIN_WIDE_SAVED_COLUMN_AUTO_FIT_PASS',JSON.stringify({
    viewport:wideFit.viewport,table:wideFit.tableWidth,columns:wideFit.columns}));

  // Explicitly resize Content RIGHT NEXT TO fixed L03 using the keyboard
  // separator. The adjacent compensator is the NEXT NON-L03 column; the L03
  // total and overall table width must remain unchanged and the new width
  // must survive the actual React state + shared-layout callback.
  const initialContentWidth=wideFit.columns[wideFit.contentIndex];
  const initialL03Width=wideFit.columns[wideFit.l03Index];
  await evaluate(`(()=>{
    const handle=document.querySelector('.item-heading-row th[data-column-key="content"] .column-resizer');
    if(!handle)throw Error('Content resize boundary missing');
    handle.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));
  })()`);
  await eventually(`(()=>{
    const table=document.querySelector('.item-data-table');
    const cols=[...table?.querySelectorAll('colgroup col')??[]];
    return Math.abs((cols[${wideFit.contentIndex}]?.getBoundingClientRect().width??0)-
      ${initialContentWidth+10})<2;
  })()`,'Admin content column did not resize across fixed L03',60);
  const wideDrag=await evaluate(`(()=>{
    const vp=document.querySelector('.item-data-region .item-table-scroll');
    const table=vp?.querySelector('.item-data-table');
    const col=[...table?.querySelectorAll('colgroup col')??[]];
    return {content:col[${wideFit.contentIndex}]?.getBoundingClientRect().width,
      l03:col[${wideFit.l03Index}]?.getBoundingClientRect().width,
      table:table?.getBoundingClientRect().width,viewport:vp?.clientWidth,
      excess:vp?vp.scrollWidth-vp.clientWidth:null};
  })()`);
  if(Math.abs(wideDrag.l03-initialL03Width)>1||wideDrag.excess>2)
    throw Error('Admin drag changed L03 or reintroduced horizontal overflow: '+JSON.stringify(wideDrag));
  console.log('ADMIN_RESIZE_ACROSS_FIXED_L03_PASS',JSON.stringify(wideDrag));

  // Return to the original fixture so all pre-existing W0/W1 and keyboard
  // smoke checks keep their source data and saved geometry unchanged.
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+'/compact-qa/compact-qa.html'});
  await eventually("!!document.querySelector('.item-data-table tbody tr')",
    'Original compact ItemList QA did not remount after responsive test');

  // W0 is a DOM-only reconstruction using the prior saved source width (68px)
  // and the SAME synthetic data, viewport, browser and CSS. It is NOT a live
  // snapshot of the historical deployed version; the report explicitly says so.
  // W1 measures the real rendered ID cell. No backend or localStorage writes.
  const baselineId=await evaluate(`(()=>{
    const table=document.querySelector('.item-data-table');
    const col=table?.querySelector('colgroup col:first-child');
    const td=table?.querySelector('tbody tr td[data-col-key=displayCode]');
    if(!table||!col||!td)return null;
    window.__idMeasurement={table:table.style.width,col:col.style.width};
    const w1=td.getBoundingClientRect().width;
    col.style.width='68px';table.style.width=(parseFloat(table.style.width)+68-w1)+'px';
    const w0=td.getBoundingClientRect().width;
    return {w0,w1,source:68,viewport:innerWidth};
  })()`);
  if(!baselineId||!Number.isFinite(baselineId.w0)||!Number.isFinite(baselineId.w1))
    throw Error('Cannot measure real ID column geometry');
  const beforeIdShot=await send('Page.captureScreenshot',{format:'png'});
  writeFileSync('hophdnd-id-before-simulated.png',Buffer.from(beforeIdShot.data,'base64'));
  // Prior PR #90 version was 23px. This is a same-fixture DOM simulation for
  // side-by-side visuals, NOT a historical screenshot/deployed Pages image.
  await evaluate(`(()=>{
    const table=document.querySelector('.item-data-table');
    table.querySelector('colgroup col:first-child').style.width='23px';
    table.style.width=(parseFloat(window.__idMeasurement.table)+23-
      parseFloat(window.__idMeasurement.col))+'px';
  })()`);
  const old23Shot=await send('Page.captureScreenshot',{format:'png'});
  writeFileSync('hophdnd-id-r04-before-23-simulated.png',Buffer.from(old23Shot.data,'base64'));
  const restoredId=await evaluate(`(()=>{
    const table=document.querySelector('.item-data-table');
    const col=table.querySelector('colgroup col:first-child');
    col.style.width=window.__idMeasurement.col;
    table.style.width=window.__idMeasurement.table;
    const td=table.querySelector('tbody tr td[data-col-key=displayCode]');
    const w1=td.getBoundingClientRect().width;
    const idText=td.querySelector('.code');
    const css=getComputedStyle(idText);
    const textRange=document.createRange();textRange.selectNodeContents(idText);
    return {w1,cellText:idText.textContent?.trim(),title:idText.getAttribute('title'),
      ariaLabel:idText.getAttribute('aria-label'),focusable:idText.tabIndex,
      overflow:td.scrollWidth>td.clientWidth+2,wrap:css.whiteSpace,
      lines:textRange.getClientRects().length,
      fullValue:idText.textContent?.trim(),textWidth:idText.scrollWidth};
  })()`);
  const afterIdShot=await send('Page.captureScreenshot',{format:'png'});
  writeFileSync('hophdnd-id-after.png',Buffer.from(afterIdShot.data,'base64'));
  const idRatio=baselineId.w0/restoredId.w1;
  if(Math.abs(restoredId.w1-baselineId.w1)>1||
     baselineId.w0<60||baselineId.w0>72||
     Math.abs(restoredId.w1-52)>1||restoredId.overflow||
     !restoredId.cellText||restoredId.focusable!==0||!restoredId.ariaLabel||
     restoredId.wrap!=='nowrap'||restoredId.lines!==1||restoredId.cellText!=='NQ01')
    throw Error('R04 ID 52px width, single-line and full title/focus contract: '+
      JSON.stringify({baselineId,restoredId,idRatio}));
  const r04Shot=await send('Page.captureScreenshot',{format:'png'});
  writeFileSync('hophdnd-id-r04-after-52px.png',Buffer.from(r04Shot.data,'base64'));
  console.log('R04_ID_52PX_BROWSER',JSON.stringify({baselineId,restoredId,ratio:idRatio.toFixed(2),
    baselineMeaning:'DOM-only source-width reconstruction, not historical deployment'}));

  const menuOpened=await evaluate(`(()=>{
    const menu=document.querySelector('.compact-columns-menu');
    if(!menu)return false;menu.open=true;return true;
  })()`);
  if(!menuOpened)throw Error('Staff compact menu missing');
  await eventually("!!document.querySelector('.compact-columns-options-floating')",
    'Staff menu portal did not open');
  const compactMenuDesktop=await evaluate(`(()=>{
    const panel=document.querySelector('.compact-columns-options');
    const rect=panel?.getBoundingClientRect();
    const labels=[...panel?.querySelectorAll(':scope > label, :scope > .column-options-merge-row > label')??[]];
    const nameBoxes=[...panel?.querySelectorAll(':scope > label > input[data-compact-choice=shortSpecialist],:scope > label > input[data-compact-choice=shortLeaders]')??[]];
    return {ok:!!panel&&!!panel.querySelector('.column-options-checklist input[data-column-choice]')&&labels.length===10&&
      !panel.querySelector('details.compact-more-options')&&
      nameBoxes.length===2&&nameBoxes.every(box=>box.getClientRects().length>0&&!box.closest('details'))&&
      nameBoxes.some(box=>box.dataset.compactChoice==='shortSpecialist')&&
      nameBoxes.some(box=>box.dataset.compactChoice==='shortLeaders')&&
      rect.left>=0&&rect.right<=innerWidth&&rect.height<580&&
      labels.some(label=>label.textContent.includes('Chuyên viên và phòng cùng dòng')),
      count:labels.length,rect:rect?{left:rect.left,right:rect.right,height:rect.height}:null};
  })()`);
  if(!compactMenuDesktop.ok)throw Error('Staff menu geometry/options regression: '+JSON.stringify(compactMenuDesktop));
  // Staff labels are display-only, and removing them must remove the width
  // of the label rail without changing any member or its edit grant.
  const staffLabelState=()=>evaluate(`(()=>{
    const td=document.querySelector('td[data-col-key=room]'),group=td?.querySelector('.compact-pair-lines');
    const first=group?.firstElementChild;
    return {labels:group?.querySelectorAll('.compact-pair-tag').length,
      members:[...group?.querySelectorAll('[data-ui-reference-part]')??[]].map(n=>n.dataset.uiReferencePart),
      width:td?.getBoundingClientRect().width,tracks:first?getComputedStyle(first).gridTemplateColumns.split(' ').length:0,
      gap:first?parseFloat(getComputedStyle(first).columnGap):null,
      auto:document.querySelector('.item-data-table')?.dataset.listGroupWidths,
      option:document.querySelector('input[data-compact-choice=showStaffLabels]')?.checked};
  })()`);
  const tagged=await staffLabelState();
  if(!tagged.option||tagged.labels!==4||tagged.tracks!==2)throw Error('Existing staff label default lost: '+JSON.stringify(tagged));
  await evaluate("document.querySelector('input[data-compact-choice=showStaffLabels]').click()");
  await eventually("!!document.querySelector('.compact-pair-lines[data-staff-labels=hidden]') && !document.querySelector('.compact-pair-lines .compact-pair-tag')",'Staff labels did not hide');
  const untagged=await staffLabelState();
  if(untagged.option||untagged.labels!==0||untagged.tracks!==1||untagged.gap!==0||
     JSON.stringify(untagged.members)!==JSON.stringify(tagged.members)||
     (tagged.auto==='auto'&&untagged.width>tagged.width+1))
    throw Error('Staff labels hide must retain members and remove label rail: '+JSON.stringify({tagged,untagged}));
  await evaluate("document.querySelector('input[data-compact-choice=showStaffLabels]').click()");
  await eventually("!!document.querySelector('.compact-pair-lines .compact-pair-tag')",'Staff labels did not restore');
  console.log('ADMIN_STAFF_LABEL_OPTION_PASS',JSON.stringify({tagged,untagged}));
  const toggledNote=await evaluate(`(()=>{
    const box=document.querySelector('.column-options-checklist input[data-column-choice=note]');
    if(!box||box.disabled||!box.checked)return false;box.click();return true;
  })()`);
  if(!toggledNote)throw Error('Unified column menu cannot hide Note');
  await eventually("!document.querySelector('th[data-column-key=note]') && !!document.querySelector('.inline-layout-cancel')",'Column visibility did not stage into the existing draft');
  await evaluate("document.querySelector('.column-options-checklist input[data-column-choice=note]').click()");
  await eventually("!!document.querySelector('th[data-column-key=note]')",'Unified menu did not restore Note');
  // A source checkbox changes only that member. Group checkbox and the eye
  // operate on the whole displayed group; hidden-bar clutter never mounts.
  await evaluate("document.querySelector('input[data-column-choice=specialist]').click()");
  await eventually("(()=>{const h=document.querySelector('th[data-column-key=room] .column-heading-label');const c=document.querySelector('td[data-col-key=room]');return h?.textContent.trim()==='Lãnh đạo / Phòng'&&c?.querySelector('[data-ui-reference-part=ubndLeader]')&&c.querySelector('[data-ui-reference-part=vpLeader]')&&c.querySelector('[data-ui-reference-part=room]')&&!c.querySelector('[data-ui-reference-part=specialist]')&&document.querySelector('input[data-group-choice=teamTogether]')?.indeterminate;})()",'Partial staff group lost its remaining fields or retained an obsolete heading');
  const redundantAdminStrip=await evaluate(`(()=>{
    const root=document.querySelector('.item-list-card');
    return [...root.querySelectorAll('.inline-excel-hidden-bar,.admin-column-arrange-hint,.inline-g01-restore-columns,.source-column-visibility')].map(el=>el.className);
  })()`);
  if(redundantAdminStrip.length)throw Error('Obsolete Admin strip still mounted during layout editing: '+JSON.stringify(redundantAdminStrip));
  console.log('ADMIN_REDUNDANT_STRIP_REMOVED_PASS');
  await evaluate("document.querySelector('input[data-group-choice=teamTogether]').click()");
  await eventually("!document.querySelector('th[data-column-key=room],th[data-column-key=specialist],th[data-column-key=vpLeader],th[data-column-key=ubndLeader]')&&!document.querySelector('input[data-group-choice=teamTogether]')?.checked",'Hide group did not hide every staff member');
  await evaluate("document.querySelector('input[data-group-choice=teamTogether]').click()");
  await eventually("(()=>{const c=document.querySelector('td[data-col-key=room]');return ['ubndLeader','vpLeader','room','specialist'].every(k=>c?.querySelector('[data-ui-reference-part='+k+']'))&&document.querySelector('input[data-group-choice=teamTogether]')?.checked&&!document.querySelector('input[data-group-choice=teamTogether]')?.indeterminate;})()",'Hidden group did not restore all four members');
  console.log('ADMIN_GROUP_VISIBILITY_PARTIAL_AND_FULL_RESTORE_PASS');
  await evaluate("document.querySelector('.inline-layout-cancel').click()");
  await eventually("!document.querySelector('.inline-layout-cancel')",'Visibility draft cancel did not restore view');
  await evaluate("document.querySelector('.compact-columns-menu').open=true");
  await eventually("!!document.querySelector('.compact-columns-options-floating')",'Unified menu failed to reopen after cancel');
  console.log('ADMIN_COLUMN_OPTIONS_HIDE_RESTORE_CANCEL_PASS');
  const groupShot=await send('Page.captureScreenshot',{format:'png'});
  writeFileSync('hophdnd-compact-desktop-pass.png',Buffer.from(groupShot.data,'base64'));

  const leaderToggle=await evaluate(`(()=>{
    const label=[...document.querySelectorAll('.compact-columns-options label')]
      .find(x=>x.textContent.includes('Lãnh đạo UBND + VP'));
    const checkbox=label?.querySelector('input');
    if(!checkbox)return false;checkbox.click();return true;
  })()`);
  if(!leaderToggle)throw Error('Leader pair switch missing');
  await eventually("document.querySelectorAll('.item-heading-row th').length===8",
    'Switch to leader pair must restore room and specialist source columns');
  const leaderKeys=await evaluate(`[...document.querySelectorAll('.item-heading-row th')].map(x=>x.dataset.columnKey)`);
  if(!leaderKeys.includes('room')||!leaderKeys.includes('specialist')||
    !leaderKeys.includes('vpLeader')||leaderKeys.includes('ubndLeader'))
    throw Error('Leader pair projection lost a staff source field: '+JSON.stringify(leaderKeys));
  const teamToggle=await evaluate(`(()=>{
    const label=[...document.querySelectorAll('.compact-columns-options label')]
      .find(x=>x.textContent.includes('UBND + VP + Phòng + CV'));
    const checkbox=label?.querySelector('input');
    if(!checkbox)return false;checkbox.click();return true;
  })()`);
  if(!teamToggle)throw Error('Team merge switch missing');
  await eventually("document.querySelectorAll('.item-heading-row th').length===6",
    'Restoring team must still preserve the mandatory document/stage groups');

  await send('Emulation.setDeviceMetricsOverride',{width:768,height:1000,deviceScaleFactor:1,mobile:false});
  const tabletGroups=await evaluate(`(()=>{
    const scroll=document.querySelector('.item-table-scroll');
    const doc=document.querySelector('.item-data-table td[data-col-key=content] .compact-document-group');
    const stage=document.querySelector('.item-data-table td[data-col-key=partyLevel]');
    const id=document.querySelector('.item-data-table td[data-col-key=displayCode]');
    const root=document.scrollingElement;
    const badge=doc?.querySelector('.compact-document-badge');
    return {ok:!!scroll&&scroll.scrollWidth>scroll.clientWidth&&
      root.scrollWidth<=innerWidth+4&&!!doc&&!!badge&&
      stage?.querySelectorAll('.compact-stage-row').length===3&&
      !!id&&Math.abs(id.getBoundingClientRect().width-52)<=1&&
      badge.getBoundingClientRect().width<=doc.getBoundingClientRect().width+2,
      viewport:innerWidth,idWidth:id?.getBoundingClientRect().width,
      scrollWidth:scroll?.scrollWidth,viewportWidth:scroll?.clientWidth,
      bodyScrollWidth:root?.scrollWidth};
  })()`);
  if(!tabletGroups.ok)throw Error('U01/U02/U03 768px viewport regression: '+JSON.stringify(tabletGroups));
  const tabletShot=await send('Page.captureScreenshot',{format:'png'});
  writeFileSync('hophdnd-compact-tablet-pass.png',Buffer.from(tabletShot.data,'base64'));
  console.log('COMPACT_TABLET_768_PASS',JSON.stringify(tabletGroups));

  await send('Emulation.setDeviceMetricsOverride',{width:390,height:850,deviceScaleFactor:1,mobile:false});
  await evaluate("(()=>{const menu=document.querySelector('.compact-columns-menu');if(menu)menu.open=true;})()");
  await eventually("(()=>{const panel=document.querySelector('.compact-columns-options');return !!panel&&panel.getBoundingClientRect().right<=innerWidth+1;})()",
    'Mobile staff portal did not reflow into viewport');
  const mobileGroups=await evaluate(`(()=>{
    const menu=document.querySelector('.compact-columns-menu');if(menu)menu.open=true;
    const panel=document.querySelector('.compact-columns-options');
    const viewport=document.querySelector('.item-table-scroll');
    const rect=panel?.getBoundingClientRect();
    const html=document.scrollingElement;
    const labels=[...panel?.querySelectorAll(':scope > label, :scope > .column-options-merge-row > label')??[]];
    const nameBoxes=[...panel?.querySelectorAll(':scope > label > input[data-compact-choice=shortSpecialist],:scope > label > input[data-compact-choice=shortLeaders]')??[]];
    const id=document.querySelector('.item-data-table tbody td[data-col-key=displayCode]');
    return {ok:!!rect&&rect.left>=-1&&rect.right<=innerWidth+1&&
      rect.height<innerHeight-40&&getComputedStyle(panel).overflowY==='auto'&&
      labels.length===10&&nameBoxes.length===2&&nameBoxes.every(box=>box.getClientRects().length>0&&!box.closest('details'))&&viewport.scrollWidth>viewport.clientWidth&&
      html.scrollWidth<=innerWidth+4&&!!id&&Math.abs(id.getBoundingClientRect().width-52)<=1,
      viewport:innerWidth,labels:labels.length,
      menu:rect?{left:rect.left,right:rect.right,height:rect.height}:null,
      idWidth:id?.getBoundingClientRect().width,
      tableScrollWidth:viewport?.scrollWidth,bodyScrollWidth:html?.scrollWidth};
  })()`);
  if(!mobileGroups.ok)throw Error('Responsive U01/U02/U03 geometry regression: '+JSON.stringify(mobileGroups));
  const mobileShot=await send('Page.captureScreenshot',{format:'png'});
  writeFileSync('hophdnd-compact-mobile-pass.png',Buffer.from(mobileShot.data,'base64'));

  // QA-only in-memory field edit: all stages must be visible, while selecting
  // the Thành ủy cấp cannot mutate other independent source fields.
  await send('Emulation.setDeviceMetricsOverride',{width:1600,height:1000,deviceScaleFactor:1,mobile:false});
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+'/compact-qa/compact-qa.html?edit=1'});
  await eventually("document.querySelector('.item-data-table tbody tr td[data-col-key=partyLevel] .cell-picker-trigger')!==null",
    'Field-level staged editor missing');
  // UI V3 L2: computed styles of the real mounted, independently editable group.
  const v3Editable=await evaluate(`(()=>{
    const cell=document.querySelector('.item-data-table tbody tr td[data-col-key=partyLevel]');
    const row=cell?.querySelector('[data-stage-field=progressBuild]');
    const state=row?.querySelector('.compact-stage-state');
    const button=state?.querySelector('button.cell-picker-trigger');
    const level=cell?.querySelector('.compact-stage-level button.cell-picker-trigger');
    if(!row||!state||!button||!level)return {ok:false,reason:'missing independently permitted editors'};
    const rs=getComputedStyle(row),vs=getComputedStyle(state),bs=getComputedStyle(button);
    const arrow=getComputedStyle(button,'::after');
    return {ok:rs.borderTopWidth==='0px'&&rs.backgroundColor==='rgba(0, 0, 0, 0)'&&
      vs.backgroundColor==='rgba(0, 0, 0, 0)'&&vs.borderTopWidth==='0px'&&
      bs.backgroundColor!=='rgba(0, 0, 0, 0)'&&bs.borderTopWidth!=='0px'&&
      bs.transform==='none'&&bs.display==='flex'&&
      arrow.content==='""'&&button.getAttribute('aria-haspopup')==='dialog'&&
      level!==button&&level.getAttribute('aria-haspopup')==='dialog',
      rowBackground:rs.backgroundColor,stateBackground:vs.backgroundColor,
      stateBorder:vs.borderTopWidth,buttonBackground:bs.backgroundColor,
      buttonBorder:bs.borderTopWidth,buttonShadow:bs.boxShadow,
      arrow:arrow.content,statusLabel:button.getAttribute('aria-label'),
      levelLabel:level.getAttribute('aria-label')};
  })()`);
  if(!v3Editable.ok)throw Error('UI_V3_L2 single editable stage frame: '+JSON.stringify(v3Editable));
  console.log('UI_V3_L2_SINGLE_EDITABLE_STAGE_CHROME_PASS',JSON.stringify(v3Editable));
  const l03EditableTypography=await verifyL03Typography('editable');
  if(l03EditableTypography.records[0].stateSize!==l03ReadonlyTypography.records[0].stateSize)
    throw Error('L03 read-only and editable status fonts must match across identical List settings');
  // UI V4 L2: geometry of the ACTUAL built CompactGroupedValue and CellPicker.
  // All three statuses are granted in this RAM-only QA; the separate
  // readonly/grant-specific suite below checks absence of imaginary arrows.
  const v4Geometry=await evaluate(`(()=>{
    const rows=[...document.querySelectorAll('.item-data-table tbody tr:first-child td[data-col-key=partyLevel] .compact-stage-row')];
    const computed=rows.map(row=>{
      const state=row.querySelector('.compact-stage-state');
      const button=state?.querySelector('button.cell-picker-trigger');
      if(!state||!button)return {ok:false,stage:row.dataset.stageField,reason:'no granted button'};
      // UI6-R01: the caption-sized first track can require INTERNAL stage
      // scrolling. Bring the status rail fully into view before the original
      // V4 L2 full-width and BOTH-edge elementFromPoint assertions.
      const stageScroller=button.closest('.compact-stages');
      if(stageScroller&&stageScroller.scrollWidth>stageScroller.clientWidth)
        stageScroller.scrollLeft=stageScroller.scrollWidth-stageScroller.clientWidth;
      const b=button.getBoundingClientRect(),s=state.getBoundingClientRect(),frame=row.getBoundingClientRect();
      const style=getComputedStyle(button),arrow=getComputedStyle(button,'::after');
      const rail=getComputedStyle(button,'::before'),dot=getComputedStyle(state,'::before');
      const cols=style.gridTemplateColumns.split(' ').map(parseFloat);
      const track=0;
      const caretX=b.right;
      const leftX=b.left+4,rightX=b.right-4,midY=b.top+b.height/2;
      const hit=(x)=>document.elementFromPoint(x,midY)?.closest('button.cell-picker-trigger')===button;
      // The 07/11 shared picker parity uses a 26px minimum and one 5x3
      // triangle. Keep full saved-track width and both edge hit targets.
      return {ok:style.display==='flex'&&style.borderTopWidth!=='0px'&&
        b.height>=26&&b.height<=38&&Math.abs(b.width-s.width)<1&&
        b.left>=frame.left-1&&b.right<=frame.right+1&&
        style.borderTopWidth!=='0px'&&
        style.backgroundColor!=='rgba(0, 0, 0, 0)'&&
        dot.content==='none'&&dot.display==='none'&&
        rail.content==='none'&&
        arrow.content==='""'&&arrow.display==='block'&&arrow.width==='5px'&&arrow.height==='3px'&&
        hit(leftX)&&hit(rightX),
        stage:row.dataset.stageField,caretX,leftX,rightX,midY,
        hitLeft:hit(leftX),hitRight:hit(rightX),height:b.height,width:b.width,
        fill:style.backgroundColor,ink:style.color,dot:dot.content,
        arrowColumn:arrow.gridColumnStart,railWidth:rail.width};
    });
    const first=computed[0]?.caretX;
    return {ok:computed.length===3&&computed.every(x=>x.ok)&&
      computed.every(x=>Math.abs(x.caretX-first)<1.1),
      stages:computed,caretSpan:computed.length?Math.max(...computed.map(x=>x.caretX))-
        Math.min(...computed.map(x=>x.caretX)):null};
  })()`);
  if(!v4Geometry.ok)throw Error('UI_V4_L2 three-row fixed caret + full hitbox geometry: '+JSON.stringify(v4Geometry));
  console.log('UI_V4_L2_CARET_RAIL_3_ROWS_HITBOX_PASS',JSON.stringify(v4Geometry));

  // Same real component/viewport, baseline styling replayed *only in the DOM*
  // for a side-by-side before/after illustration. This is explicitly NOT an
  // historical deployment screenshot; the actual immutable baseline screenshot
  // is independently available from Source run #41165414469.
  await evaluate(`(()=>{
    const style=document.createElement('style');style.id='ui-v4-l2-before-css-replay';
    style.textContent=\`
      .item-data-table tbody td .compact-stage-row .compact-stage-state[data-editable="true"] button.cell-picker-trigger{
        display:inline-flex!important;min-height:0!important;height:auto!important;
        padding:0!important;background:transparent!important;grid-template-columns:none!important;
      }
      .item-data-table tbody td .compact-stage-row .compact-stage-state[data-editable="true"] button.cell-picker-trigger::before{content:none!important;display:none!important}
      .item-data-table tbody td .compact-stage-row .compact-stage-state[data-editable="true"] button.cell-picker-trigger::after{grid-column:auto!important;margin-left:5px!important}
      .item-data-table tbody td .compact-stage-row .compact-stage-state[data-progress-tone]::before{
        content:""!important;display:block!important;flex:none;width:6px;height:6px;
        margin:6px 5px 0 0;border-radius:50%;background:currentColor
      }
    \`;
    document.head.append(style);
  })()`);
  const v4BeforeShot=await send('Page.captureScreenshot',{format:'png'});
  writeFileSync('hophdnd-v4-l2-before-css-replay-simulated.png',Buffer.from(v4BeforeShot.data,'base64'));
  await evaluate("document.querySelector('#ui-v4-l2-before-css-replay').remove()");
  const v4AfterShot=await send('Page.captureScreenshot',{format:'png'});
  writeFileSync('hophdnd-v4-l2-after-editable-desktop.png',Buffer.from(v4AfterShot.data,'base64'));

  // Hit-testing uses actual CDP mouse events at both extreme ends of a
  // status member. Clicking its label never forwards to an adjacent editor.
  const v4HitStatus=async(stage,side)=>{
    const row=v4Geometry.stages.find(x=>x.stage===stage);
    if(!row)throw Error('missing stage for hit test '+stage);
    const x=side==='left'?row.leftX:row.rightX,y=row.midY;
    await send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});
    await send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',clickCount:1});
    await send('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',clickCount:1});
    await eventually("document.querySelector('.cell-picker-popover:popover-open')?.getAttribute('aria-label')?.includes("+
      JSON.stringify(stage==='progressBuild'?'Tiến độ trình HĐND xây dựng NQ':stage==='progressParty'?'Tiến độ xin ý kiến Thành ủy':'Tiến độ trình HĐND ban hành NQ')+")",
      'V4 '+stage+' '+side+' hit must open the own picker');
    await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    await eventually("!document.querySelector('.cell-picker-popover:popover-open')",
      'V4 Escape must close '+stage+' without a patch');
  };
  await v4HitStatus('progressBuild','left');
  await v4HitStatus('progressBuild','right');
  await v4HitStatus('progressParty','right');
  await v4HitStatus('progressCouncil','left');
  const v4LeftLabel=await evaluate(`(()=>{
    const row=document.querySelector('.item-data-table tbody tr:first-child .compact-stage-row');
    const label=row?.querySelector('.compact-stage-label > span:last-child');
    if(!label)return false;
    const point=label.getBoundingClientRect();
    const x=point.left+3,y=point.top+Math.min(5,point.height/2);
    const node=document.elementFromPoint(x,y);
    if(!node||node.closest('button.cell-picker-trigger'))return false;
    node.dispatchEvent(new MouseEvent('click',{bubbles:true,clientX:x,clientY:y}));
    return !document.querySelector('.cell-picker-popover:popover-open');
  })()`);
  if(!v4LeftLabel)throw Error('V4 stage label unexpectedly activated progress editor');
  console.log('UI_V4_L2_INDEPENDENT_FIELD_EDGE_CLICKS_ESCAPE_PASS',
    JSON.stringify({tested:['progressBuild left/right','progressParty right','progressCouncil left'],
      labelClickNoPopover:v4LeftLabel,patched:false}));

  const v4AfterEsc=await evaluate(`(()=>{
    const states=[...document.querySelectorAll('.item-data-table tbody tr:first-child .compact-stage-state')];
    return {noOpen:!document.querySelector('.cell-picker-popover:popover-open'),
      values:states.map(x=>x.textContent.trim()),allClosed:[...document.querySelectorAll('.item-data-table tbody tr:first-child .compact-stage-state button.cell-picker-trigger')].every(x=>x.getAttribute('aria-expanded')==='false')};
  })()`);
  if(!v4AfterEsc.noOpen||!v4AfterEsc.allClosed||
    !v4AfterEsc.values.some(x=>x.includes('Sở chưa trình')))
    throw Error('V4 Escape improperly changed an editor or field: '+JSON.stringify(v4AfterEsc));

  // Visual and caret geometry at a narrow browser width, then at a saved
  // narrow projected source column. Preserve all source fields and layout.
  await send('Emulation.setDeviceMetricsOverride',{width:390,height:850,deviceScaleFactor:1,mobile:false});
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+'/compact-qa/compact-qa.html?edit=1'});
  await eventually("document.querySelectorAll('.item-data-table tbody tr:first-child .compact-stage-state button.cell-picker-trigger').length===3",
    'V4 mobile status editors missing');
  await evaluate(`document.querySelector('.item-data-table tbody tr:first-child .compact-stages').scrollIntoView({block:'center',inline:'center'})`);
  const v4Mobile=await evaluate(`(()=>{
    const stages=[...document.querySelectorAll('.item-data-table tbody tr:first-child .compact-stage-row')];
    const metrics=stages.map(row=>{
      const state=row.querySelector('.compact-stage-state'),button=state?.querySelector('.cell-picker-trigger');
      if(!button)return {ok:false,stage:row.dataset.stageField};
      const b=button.getBoundingClientRect(),frame=row.getBoundingClientRect();
      const style=getComputedStyle(button),dot=getComputedStyle(state,'::before');
      const track=0;
      return {stage:row.dataset.stageField,caret:b.right,
        ok:b.height>=26&&b.height<=38&&b.width>80&&b.right<=frame.right+1&&b.left>=frame.left-1&&
          style.borderTopWidth!=='0px'&&dot.content==='none'&&style.display==='flex',
        width:b.width,height:b.height,frameWidth:frame.width,track};
    });
    return {ok:metrics.length===3&&metrics.every(x=>x.ok)&&
      Math.max(...metrics.map(x=>x.caret))-Math.min(...metrics.map(x=>x.caret))<1.1,
      viewport:innerWidth,metrics};
  })()`);
  if(!v4Mobile.ok)throw Error('UI V4 status caret alignment at 390px: '+JSON.stringify(v4Mobile));
  const v4MobileShot=await send('Page.captureScreenshot',{format:'png'});
  writeFileSync('hophdnd-v4-l2-after-editable-mobile-390.png',Buffer.from(v4MobileShot.data,'base64'));
  console.log('UI_V4_L2_MOBILE_390_CARET_RAIL_PASS',JSON.stringify(v4Mobile));
  await send('Emulation.setDeviceMetricsOverride',{width:1600,height:1000,deviceScaleFactor:1,mobile:false});
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+'/compact-qa/compact-qa.html?edit=1&fit=1&frame=900'});
  await eventually("document.querySelectorAll('.item-data-table tbody tr:first-child .compact-stage-state button.cell-picker-trigger').length===3",
    'V4 saved narrow-column status editors missing');
  const v4Narrow=await evaluate(`(()=>{
    const rows=[...document.querySelectorAll('.item-data-table tbody tr:first-child .compact-stage-row')];
    const stageScroll=rows[0]?.closest('.compact-stages');if(stageScroll&&stageScroll.scrollWidth>stageScroll.clientWidth)stageScroll.scrollLeft=stageScroll.scrollWidth-stageScroll.clientWidth;
    const data=rows.map(row=>{
      const b=row.querySelector('.compact-stage-state button.cell-picker-trigger')?.getBoundingClientRect();
      const frame=row.getBoundingClientRect();
      return {stage:row.dataset.stageField,width:b?.width,right:b?.right,frameRight:frame.right,
        height:b?.height,ok:!!b&&b.width>60&&b.right<=frame.right+1&&b.height>=26&&b.height<=38};
    });
    return {ok:data.length===3&&data.every(x=>x.ok)&&
      Math.max(...data.map(x=>x.right))-Math.min(...data.map(x=>x.right))<1.1,data};
  })()`);
  if(!v4Narrow.ok)throw Error('UI V4 saved narrow status column overflow: '+JSON.stringify(v4Narrow));
  console.log('UI_V4_L2_NARROW_SAVED_COLUMN_PASS',JSON.stringify(v4Narrow));

  // Explicit palette override; the right caret rail uses currentColor and
  // must not hardcode amber/green ink, repaint a sibling, or add a framed pill.
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+'/compact-qa/compact-qa.html?edit=1&r05=1&r05-palette=1'});
  await eventually("document.querySelector('.item-data-table tbody tr:first-child .compact-stage-row[data-progress-tone=office] .cell-picker-trigger')!==null",
    'V4 custom-colored editable office state missing');
  const v4Custom=await evaluate(`(()=>{
    const row=document.querySelector('.item-data-table tbody tr:first-child .compact-stage-row[data-progress-tone=office]');
    const member=row?.querySelector('.compact-stage-state'),button=member?.querySelector('button.cell-picker-trigger');
    const other=document.querySelector('.item-data-table tbody tr:first-child .compact-stage-row[data-progress-tone=not-submitted]');
    if(!member||!button||!other)return {ok:false,reason:'missing custom editable stages'};
    const m=getComputedStyle(member),b=getComputedStyle(button),arrow=getComputedStyle(button,'::after'),r=getComputedStyle(row);
    return {ok:m.color==='rgb(136, 68, 34)'&&b.color===m.color&&
      arrow.borderRightColor===m.color&&r.backgroundColor==='rgba(0, 0, 0, 0)'&&
      b.borderTopWidth!=='0px'&&getComputedStyle(button,'::before').content==='none'&&
      getComputedStyle(other.querySelector('.compact-stage-state button.cell-picker-trigger')).backgroundColor==='rgb(255, 227, 233)',
      memberInk:m.color,caretInk:arrow.borderRightColor,buttonInk:b.color,
      customFrame:r.backgroundColor,otherFrame:getComputedStyle(other).backgroundColor};
  })()`);
  if(!v4Custom.ok)throw Error('UI V4 custom status palette/arrow regression: '+JSON.stringify(v4Custom));
  const v4CustomShot=await send('Page.captureScreenshot',{format:'png'});
  writeFileSync('hophdnd-v4-l2-after-custom-palette.png',Buffer.from(v4CustomShot.data,'base64'));
  console.log('UI_V4_L2_CUSTOM_PALETTE_CARET_PASS',JSON.stringify(v4Custom));

  // Readonly must never show a caret, pointer cursor or hover affordance.
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+'/compact-qa/compact-qa.html'});
  await eventually("document.querySelectorAll('.item-data-table tbody tr:first-child .compact-stage-state').length===3",
    'V4 read-only real ItemList missing');
  const v4Readonly=await evaluate(`(()=>{
    const states=[...document.querySelectorAll('.item-data-table tbody tr:first-child .compact-stage-state')];
    const rows=states.map(x=>({
      button:x.querySelectorAll('.cell-picker-trigger').length,
      editable:x.hasAttribute('data-editable'),
      dot:getComputedStyle(x,'::before').content,
      pseudoDisplay:getComputedStyle(x,'::before').display,
      cursor:getComputedStyle(x).cursor
    }));
    return {ok:rows.length===3&&rows.every(x=>!x.button&&!x.editable&&x.dot==='none'&&
      x.pseudoDisplay==='none'&&x.cursor!=='pointer'),rows};
  })()`);
  if(!v4Readonly.ok)throw Error('UI V4 readonly appears editable: '+JSON.stringify(v4Readonly));
  const v4ReadonlyShot=await send('Page.captureScreenshot',{format:'png'});
  writeFileSync('hophdnd-v4-l2-after-readonly-desktop.png',Buffer.from(v4ReadonlyShot.data,'base64'));
  console.log('UI_V4_L2_READONLY_NO_CARET_DOT_PASS',JSON.stringify(v4Readonly));

  // Re-mount the exact old editable fixture before the pre-existing field
  // isolation and keyboard/lease regression suite resumes.
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+'/compact-qa/compact-qa.html?edit=1'});
  await eventually("document.querySelectorAll('.item-data-table tbody tr:first-child .compact-stage-state button.cell-picker-trigger').length===3",
    'V4 restored edit fixture missing');


  const v3GrantedShot=await send('Page.captureScreenshot',{format:'png'});
  writeFileSync('hophdnd-v3-l2-granted-desktop.png',Buffer.from(v3GrantedShot.data,'base64'));
  const beforeStageEdit=await evaluate(`(()=>{
    const cell=document.querySelector('.item-data-table tbody tr td[data-col-key=partyLevel]');
    return [...cell.querySelectorAll('.compact-stage-row')].map(x=>({
      value:x.querySelector('.compact-stage-state')?.textContent?.trim()??'',
      text:x.textContent?.trim()??''
    }));
  })()`);
  const editOpened=await evaluate(`(()=>{
    const cell=document.querySelector('.item-data-table tbody tr td[data-col-key=partyLevel]');
    const first=cell?.querySelector('.compact-stage-level .cell-picker-trigger');
    if(!first||cell.querySelectorAll('.compact-stage-row').length!==3)return false;
    first.click();return true;
  })()`);
  if(!editOpened)throw Error('Independent Cấp Thành ủy cell editor missing');
  await eventually("document.querySelector('.cell-picker-popover:popover-open .cell-picker-option')!==null",
    'Cấp stage cell picker popover did not open');
  const selected=await evaluate(`(()=>{
    const choices=[...document.querySelectorAll('.cell-picker-popover:popover-open .cell-picker-option')];
    const next=choices.find(x=>x.textContent?.trim()==='BTV TU');
    if(!next)return false;next.click();return true;
  })()`);
  if(!selected)throw Error('QA canonical BTV official choice missing');
  await eventually("document.querySelector('.item-data-table tbody tr td[data-col-key=partyLevel]')?.textContent?.includes('BTV')",
    'Selecting staged Cấp value failed');
  const isolatedEdit=await evaluate(`(()=>{
    const cell=document.querySelector('.item-data-table tbody tr td[data-col-key=partyLevel]');
    const rows=[...cell.querySelectorAll('.compact-stage-row')].map(x=>x.textContent.trim());
    const values=[...cell.querySelectorAll('.compact-stage-state')]
      .map(x=>x.textContent?.trim()??'');
    return {ok:rows.length===3&&rows[0].includes('BTV')&&
      rows[0]!==${JSON.stringify(beforeStageEdit[0].text)}&&
      rows[1]===${JSON.stringify(beforeStageEdit[1].text)}&&
      rows[2]===${JSON.stringify(beforeStageEdit[2].text)}&&
      values.every((value,i)=>value===${JSON.stringify(beforeStageEdit.map(x=>x.value))}[i]),
      rows,values};
  })()`);
  if(!isolatedEdit.ok)throw Error('Source stage editors must not cross-write: '+JSON.stringify(isolatedEdit));
  // V5 integration: do not use row 2 as a positive Build editor. In the
  // genuine demo that record is NQ HC and MUST be locked for both admin and
  // individually granted editors. BC is also denied. The QPPL positive has
  // an explicit stable identity (NQ07), not a guessed table position.
  const v5BusinessBuildLocks=await evaluate(`(()=>{
    const rows=[...document.querySelectorAll('.item-data-table tbody tr')];
    const kind=row=>row.querySelector('.compact-document-badge')?.textContent?.trim()??'';
    const id=row=>row.querySelector('td[data-col-key=displayCode]')?.textContent?.trim()??'';
    const check=type=>{
      const found=rows.find(row=>kind(row)===type);
      const state=found?.querySelector('[data-stage-field=progressBuild] .compact-stage-state');
      const hint=state?.querySelector('.business-build-locked');
      return {kind:type,id:found&&id(found),ok:!!found&&!!hint&&
        state.textContent?.trim()==='Không phải trình'&&
        !state.querySelector('button.cell-picker-trigger')&&
        hint.getAttribute('data-quick-tooltip')?.includes('không thể chỉnh sửa'),
        value:state?.textContent?.trim(),locked:!!hint,
        button:!!state?.querySelector('button.cell-picker-trigger')};
    };
    const hc=check('HC'),bc=check('Báo cáo');
    const qppl=rows.find(row=>id(row)==='NQ07'&&kind(row)==='QPPL');
    const build=qppl?.querySelector('[data-stage-field=progressBuild] .compact-stage-state');
    return {ok:hc.ok&&bc.ok&&!!qppl&&!!build?.querySelector('button.cell-picker-trigger'),
      hc,bc,qppl:{id:qppl&&id(qppl),kind:qppl&&kind(qppl),
        build:build?.textContent?.trim(),editor:!!build?.querySelector('button.cell-picker-trigger')}};
  })()`);
  if(!v5BusinessBuildLocks.ok)
    throw Error('UI_V5_INTEGRATED_HC_BC_LOCK_QPPL_EDITOR_FAIL '+JSON.stringify(v5BusinessBuildLocks));
  console.log('UI_V5_INTEGRATED_HC_BC_LOCK_QPPL_EDITOR_PASS',JSON.stringify(v5BusinessBuildLocks));
  const v5LockedShot=await send('Page.captureScreenshot',{format:'png'});
  writeFileSync('hophdnd-v5-integrated-hc-bc-lock-qppl.png',Buffer.from(v5LockedShot.data,'base64'));
  // Keep all legacy V3 choices-only/selected/keyboard/ESC checks; change
  // ONLY the formerly invalid HC-positive oracle to an actual editable QPPL.
  const v3Opened=await evaluate(`(()=>{
    const row=[...document.querySelectorAll('.item-data-table tbody tr')].find(x=>
      x.querySelector('td[data-col-key=displayCode]')?.textContent?.trim()==='NQ07'&&
      x.querySelector('.compact-document-badge')?.textContent?.trim()==='QPPL');
    const button=row?.querySelector('[data-stage-field=progressBuild] .compact-stage-state button.cell-picker-trigger');
    if(!button)return false;
    button.scrollIntoView({block:'center',inline:'nearest'});
    button.click();return true;
  })()`);
  if(!v3Opened)throw Error('V3 status dropdown not available on granted QPPL NQ07 field');
  await eventually("!!document.querySelector('.cell-picker-popover:popover-open .cell-picker-options [role=option]')",
    'V3 QPPL status options did not open');
  const activeTriggerPoint=await evaluate(`(()=>{
    const trigger=[...document.querySelectorAll('.item-data-table tbody tr')]
      .find(row=>row.querySelector('td[data-col-key=displayCode]')?.textContent.trim()==='NQ07')
      .querySelector('[data-stage-field=progressBuild] button.cell-picker-trigger');
    const rect=trigger.getBoundingClientRect();return {x:rect.x+rect.width/2,y:rect.y+rect.height/2};
  })()`);
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',...activeTriggerPoint});
  await sleep(250);
  const v3Choices=await evaluate(`(()=>{
    const p=document.querySelector('.cell-picker-popover:popover-open');
    const children=[...p?.children??[]], choices=[...p?.querySelectorAll('.cell-picker-option')??[]];
    const selected=choices.filter(x=>x.getAttribute('aria-selected')==='true');
    const row=[...document.querySelectorAll('.item-data-table tbody tr')].find(x=>
      x.querySelector('td[data-col-key=displayCode]')?.textContent?.trim()==='NQ07'&&
      x.querySelector('.compact-document-badge')?.textContent?.trim()==='QPPL');
    const stage=row?.querySelector('[data-stage-field=progressBuild]');
    const expected=['Không phải trình','Sở chưa trình','VP đang xử lý','Đã trình, chờ QĐ','Đã có QĐ'];
    const labels=choices.map(x=>x.textContent?.trim());
    const trigger=stage?.querySelector('.compact-stage-state button.cell-picker-trigger');
    const stageComputed=stage?getComputedStyle(stage):null;
    const triggerComputed=trigger?getComputedStyle(trigger):null;
    const checks={
      choicesOnly:p?.dataset.choicesOnly==='true',
      popupAria:!!p?.getAttribute('aria-label')&&p.getAttribute('aria-label').includes('NQ07'),
      onlyChoicesList:children.length===1&&children[0].classList.contains('cell-picker-options'),
      exactOptions:JSON.stringify(labels)===JSON.stringify(expected),
      selectedMatches:selected.length===1&&selected[0].textContent?.trim()===trigger?.textContent?.trim(),
      optionAria:choices.every(x=>x.getAttribute('role')==='option'),
      popupTextOnly:p?.textContent?.trim()===choices.map(x=>x.textContent).join('').trim(),
      rowOutline:stageComputed?.outlineStyle==='solid',
      triggerOutline:triggerComputed?.outlineStyle==='solid'&&parseFloat(triggerComputed?.outlineWidth||'0')>=2,
      triggerExpanded:trigger?.getAttribute('aria-expanded')==='true',
      triggerHaspopup:trigger?.getAttribute('aria-haspopup')==='dialog',
      popupRole:p?.getAttribute('role')==='dialog',
      noDecorations:!p?.querySelector('h1,h2,h3,.cell-picker-note,.cell-picker-search')
    };
    return {ok:p?.dataset.choicesOnly==='true'&&!!p.getAttribute('aria-label')&&
      p.getAttribute('aria-label').includes('NQ07')&&
      children.length===1&&children[0].classList.contains('cell-picker-options')&&
      JSON.stringify(labels)===JSON.stringify(expected)&&selected.length===1&&
      selected[0].textContent?.trim()===stage?.querySelector('.compact-stage-state button')?.textContent?.trim()&&
      choices.every(x=>x.getAttribute('role')==='option')&&
      p.textContent?.trim()===choices.map(x=>x.textContent).join('').trim()&&
      // The approved picker parity uses each status's own ink on the active
      // trigger ring. The mixed-permission stage row stays undecorated.
      stageComputed?.outlineStyle==='none'&&
      checks.triggerOutline&&triggerComputed?.outlineColor===triggerComputed?.color&&
      triggerComputed?.outlineOffset==='0px'&&
      checks.triggerExpanded&&checks.triggerHaspopup&&checks.popupRole&&
      !p.querySelector('h1,h2,h3,.cell-picker-note,.cell-picker-search'),
      stageOutline:{style:stageComputed?.outlineStyle,width:stageComputed?.outlineWidth,color:stageComputed?.outlineColor},
      stateTriggerOutline:{style:triggerComputed?.outlineStyle,width:triggerComputed?.outlineWidth,
        color:triggerComputed?.outlineColor,offset:triggerComputed?.outlineOffset},
      expanded:trigger?.getAttribute('aria-expanded'),
      choices:checks,
      aria:{trigger:trigger?.getAttribute('aria-label'),haspopup:trigger?.getAttribute('aria-haspopup'),
        popup:p?.getAttribute('aria-label'),popupRole:p?.getAttribute('role')},
      focusedElement:document.activeElement?.outerHTML?.slice(0,220),
      id:row?.querySelector('td[data-col-key=displayCode]')?.textContent?.trim(),
      optionCount:choices.length,labels,selected:selected.map(x=>x.textContent?.trim()),
      ariaLabel:p?.getAttribute('aria-label'),children:children.map(x=>x.className)};
  })()`);
  if(!v3Choices.ok)throw Error('UI_V3_L2 choices-only QPPL status dropdown: '+JSON.stringify(v3Choices));
  const v3ChoicesShot=await send('Page.captureScreenshot',{format:'png'});
  writeFileSync('hophdnd-v3-l2-choices-only-dropdown.png',Buffer.from(v3ChoicesShot.data,'base64'));
  const v5BuildBeforeEsc=await evaluate(`(()=>{
    const row=[...document.querySelectorAll('.item-data-table tbody tr')].find(x=>
      x.querySelector('td[data-col-key=displayCode]')?.textContent?.trim()==='NQ07');
    return row?.querySelector('[data-stage-field=progressBuild] .compact-stage-state button.cell-picker-trigger')?.textContent?.trim();
  })()`);
  await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await eventually("!document.querySelector('.cell-picker-popover:popover-open')",
    'Escape must close the QPPL current picker');
  const v5BuildAfterEsc=await evaluate(`(()=>{
    const row=[...document.querySelectorAll('.item-data-table tbody tr')].find(x=>
      x.querySelector('td[data-col-key=displayCode]')?.textContent?.trim()==='NQ07');
    return row?.querySelector('[data-stage-field=progressBuild] .compact-stage-state button.cell-picker-trigger')?.textContent?.trim();
  })()`);
  if(v5BuildBeforeEsc!==v5BuildAfterEsc)
    throw Error('UI_V5_INTEGRATION_ESC_MUTATED_QPPL_BUILD '+JSON.stringify({before:v5BuildBeforeEsc,after:v5BuildAfterEsc}));
  console.log('UI_V3_L2_CHOICES_ONLY_KEYBOARD_PASS',JSON.stringify(v3Choices));

  // R-V3-01: the real List strips '' from the catalog. The optional
  // VP leader must STILL offer clear. All changes remain synthetic RAM.
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+'/compact-qa/compact-qa.html?edit=1&review-staff=1&clear-qa=1'});
  await eventually("[...document.querySelectorAll('.item-data-table tbody tr:first-child .cell-picker-trigger')].some(x=>x.getAttribute('aria-label')?.includes('Lãnh đạo VP'))",
    'R-V3-01: List VP leader trigger missing');
  await verifyStaffTextRails('field-granular-list');
  const l2ListGrant=await evaluate(`(()=>{
    const row=document.querySelector('.item-data-table tbody tr:first-child');
    const buttons=[...row?.querySelectorAll('button.cell-picker-trigger')??[]];
    const leader=buttons.find(x=>x.getAttribute('aria-label')?.includes('Lãnh đạo VP'));
    const ubnd=buttons.find(x=>x.getAttribute('aria-label')?.includes('Lãnh đạo UBND'));
    const status=row?.querySelector('.compact-stage-row .cell-picker-trigger');
    if(!leader||!ubnd||status)return {ok:false,reason:'invalid field-specific grants',
      buttons:buttons.map(x=>x.getAttribute('aria-label')),status:!!status};
    leader.click();
    return {ok:true,leader:leader.getAttribute('aria-label'),ubnd:ubnd.textContent?.trim()};
  })()`);
  if(!l2ListGrant.ok)throw Error('R-V3-01 List grant regression: '+JSON.stringify(l2ListGrant));
  await eventually("!!document.querySelector('.cell-picker-popover:popover-open .cell-picker-option')",
    'R-V3-01 List leader picker did not open');
  const l2ListClear=await evaluate(`(()=>{
    const popup=document.querySelector('.cell-picker-popover:popover-open');
    const options=[...popup?.querySelectorAll('.cell-picker-option')??[]];
    const clear=options.find(x=>x.textContent?.trim()==='—'&&x.getAttribute('aria-selected')==='false');
    return {ok:!!clear&&popup?.dataset.choicesOnly==='true'&&
      options.some(x=>x.getAttribute('aria-selected')==='true')&&
      !!popup.getAttribute('aria-label')&&
      !popup.querySelector('h1,h2,h3,.cell-picker-note'),
      labels:options.map(x=>x.textContent?.trim()),hasClear:!!clear};
  })()`);
  if(!l2ListClear.ok)throw Error('R-V3-01 List optional clear unavailable: '+JSON.stringify(l2ListClear));
  const l2ListClearShot=await send('Page.captureScreenshot',{format:'png'});
  writeFileSync('hophdnd-v3-l2-clear-list.png',Buffer.from(l2ListClearShot.data,'base64'));
  await evaluate(`[...document.querySelectorAll('.cell-picker-popover:popover-open .cell-picker-option')].find(x=>x.textContent?.trim()==='—')?.click()`);
  await eventually("window.__l2LastPatch?.changes?.vpLeader===''",
    'R-V3-01 List clear must patch vpLeader exactly empty');
  const l2ListPatch=await evaluate(`(()=>{
    const row=document.querySelector('.item-data-table tbody tr:first-child');
    const ubnd=[...row?.querySelectorAll('button.cell-picker-trigger')??[]]
      .find(x=>x.getAttribute('aria-label')?.includes('Lãnh đạo UBND'));
    return {patch:window.__l2LastPatch,
      // Leaders are visually abbreviated in the compact List; the accessible
      // button label must retain the complete underlying assignment.
      stillAssignedUbnd:ubnd?.getAttribute('aria-label')?.includes('PCT Nguyễn Văn C'),
      ubndLabel:ubnd?.getAttribute('aria-label'),
      statusEditors:row?.querySelectorAll('.compact-stage-row button.cell-picker-trigger').length
    };
  })()`);
  if(l2ListPatch.statusEditors!==0||!l2ListPatch.stillAssignedUbnd)
    throw Error('R-V3-01 List changed unauthorized field: '+JSON.stringify(l2ListPatch));
  console.log('R_V3_01_LIST_OPTIONAL_LEADER_CLEAR_PASS',JSON.stringify({choice:l2ListClear,patch:l2ListPatch}));

  // Real ReportDetailGrid (shared CellPicker): same permission & exact patch,
  // with no need to alter production caller signatures or option catalogs.
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+'/compact-qa/compact-qa.html?popup=1&popup-clear-qa=1&review-staff=1'});
  await eventually("[...document.querySelectorAll('.report-grid-actions button')].some(x=>x.textContent.includes('Chỉnh sửa nháp'))",
    'R-V3-01 Report popup edit mode missing');
  const l2PopupMode=await evaluate(`(()=>{
    const button=[...document.querySelectorAll('.report-grid-actions button')].find(x=>x.textContent.includes('Chỉnh sửa nháp'));
    if(!button)return false;button.click();return true;
  })()`);
  if(!l2PopupMode)throw Error('R-V3-01 popup could not activate permitted edit mode');
  // Popup defaults to a saved subset of source columns with leaders hidden.
  // Reveal them through the real existing UI, not by changing user preferences.
  const l2ShowPopupLeaders=await evaluate(`(()=>{
    const button=[...document.querySelectorAll('.report-grid-actions button')]
      .find(x=>x.textContent.includes('Hiện đủ cột Excel'));
    if(!button)return false;button.click();return true;
  })()`);
  if(!l2ShowPopupLeaders)throw Error('R-V3-01 popup cannot reveal optional leader columns');
  await eventually("[...document.querySelectorAll('.report-detail-grid tbody tr:first-child button.cell-picker-trigger')].some(x=>x.getAttribute('aria-label')?.includes('Lãnh đạo VP'))",
    'R-V3-01 popup VP leader not mounted');
  const l2PopupGrant=await evaluate(`(()=>{
    const row=document.querySelector('.report-detail-grid tbody tr:first-child');
    const buttons=[...row?.querySelectorAll('button.cell-picker-trigger')??[]];
    const leader=buttons.find(x=>x.getAttribute('aria-label')?.includes('Lãnh đạo VP'));
    const ubnd=buttons.find(x=>x.getAttribute('aria-label')?.includes('Lãnh đạo UBND'));
    if(!leader||!ubnd||row.querySelector('.compact-stage-row .cell-picker-trigger'))
      return {ok:false,labels:buttons.map(x=>x.getAttribute('aria-label'))};
    leader.scrollIntoView({block:'nearest',inline:'center'});
    leader.click();return {ok:true,leader:leader.getAttribute('aria-label')};
  })()`);
  if(!l2PopupGrant.ok)throw Error('R-V3-01 popup grants failed: '+JSON.stringify(l2PopupGrant));
  await eventually("!!document.querySelector('.cell-picker-popover:popover-open .cell-picker-option')",
    'R-V3-01 popup leader picker not open');
  const l2PopupClear=await evaluate(`(()=>{
    const pop=document.querySelector('.cell-picker-popover:popover-open');
    const choices=[...pop?.querySelectorAll('.cell-picker-option')??[]];
    return {ok:pop?.dataset.choicesOnly==='true'&&
      choices.filter(x=>x.textContent?.trim()==='—').length===1&&
      choices.some(x=>x.getAttribute('aria-selected')==='true')&&
      !pop.querySelector('h1,h2,h3,.cell-picker-note'),
      options:choices.map(x=>x.textContent?.trim()),aria:pop?.getAttribute('aria-label')};
  })()`);
  if(!l2PopupClear.ok)throw Error('R-V3-01 popup optional clear unavailable: '+JSON.stringify(l2PopupClear));
  const l2PopupClearShot=await send('Page.captureScreenshot',{format:'png'});
  writeFileSync('hophdnd-v3-l2-clear-popup.png',Buffer.from(l2PopupClearShot.data,'base64'));
  await evaluate(`[...document.querySelectorAll('.cell-picker-popover:popover-open .cell-picker-option')].find(x=>x.textContent?.trim()==='—')?.click()`);
  await eventually("window.__l2LastPatch?.changes?.vpLeader===''&&document.querySelector('.report-detail-grid tbody tr:first-child')?.textContent?.includes('PCT Nguyễn Văn C')",
    'R-V3-01 popup clear must patch vpLeader empty, preserve UBND');
  const l2PopupPatch=await evaluate(`(()=>({
    patch:window.__l2LastPatch,
    ubndIntact:document.querySelector('.report-detail-grid tbody tr:first-child')?.textContent?.includes('PCT Nguyễn Văn C'),
    statusEditors:document.querySelectorAll('.report-detail-grid tbody tr:first-child .compact-stage-row button.cell-picker-trigger').length
  }))()`);
  if(!l2PopupPatch.ubndIntact||l2PopupPatch.statusEditors!==0)
    throw Error('R-V3-01 popup leaked edit permission: '+JSON.stringify(l2PopupPatch));
  console.log('R_V3_01_POPUP_OPTIONAL_LEADER_CLEAR_PASS',JSON.stringify({choice:l2PopupClear,patch:l2PopupPatch}));



  // V3 replaces the old guest-local U04 toggle with the shared viewing
  // layout. No source, viewer-UID or local preference can be written by guest.
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+'/compact-qa/compact-qa.html?guest=1'});
  await eventually("document.querySelectorAll('.item-heading-row th').length===6",
    'V3 guest shared projection missing');
  const guestInitial=await evaluate(`(()=>{
    const key='hdnd.viewer-compact.v1:viewer-compact:compact-qa-synthetic-only:synthetic-guest';
    return {columns:document.querySelectorAll('.item-heading-row th').length,
      hasInline:!!document.querySelector('.compact-cv-room-line'),
      localMenu:!!document.querySelector('.guest-compact-menu-bar,.compact-columns-menu'),
      localSaved:localStorage.getItem(key),
      sourceSaved:localStorage.getItem('hdnd.qa.group-labels-synthetic'),
      sortable:!!document.querySelector('.item-heading-row .column-sort-button'),
      adminSearchScope:!!document.querySelector('.inline-g01-search-trigger,.inline-g01-search-popover')};
  })()`);
  if(guestInitial.columns!==6||guestInitial.hasInline||guestInitial.localMenu||
    guestInitial.localSaved!==null||guestInitial.sortable||guestInitial.adminSearchScope)
    throw Error('V3 guest must inherit shared U04=false without personal controls: '+JSON.stringify(guestInitial));
  const guestShot=await send('Page.captureScreenshot',{format:'png'});
  writeFileSync('hophdnd-compact-guest-pass.png',Buffer.from(guestShot.data,'base64'));
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+'/compact-qa/compact-qa.html?guest=1'});
  await eventually("document.querySelectorAll('.item-heading-row th').length===6",
    'V3 guest reload missing');
  const guestCompactReload=await evaluate(`(()=>{
    const key='hdnd.viewer-compact.v1:viewer-compact:compact-qa-synthetic-only:synthetic-guest';
    return {inline:!!document.querySelector('.compact-cv-room-line'),
      menu:!!document.querySelector('.guest-compact-menu-bar,.compact-columns-menu'),
      local:localStorage.getItem(key),
      source:localStorage.getItem('hdnd.qa.group-labels-synthetic')};
  })()`);
  if(guestCompactReload.inline||guestCompactReload.menu||guestCompactReload.local!==null||
    guestCompactReload.source!==guestInitial.sourceSaved)
    throw Error('V3 guest reload persisted forbidden column customization: '+JSON.stringify({guestInitial,guestCompactReload}));
  console.log('V3_GUEST_SHARED_COLUMNS_NO_PRESETS_RELOAD_PASS',JSON.stringify({guestInitial,guestCompactReload}));
  console.log('GROUPED_STAGED_FIELD_EDIT_IN_MEMORY_PASS',JSON.stringify(isolatedEdit));
  console.log('COMPACT_REAL_ITEMLIST_DESKTOP_MOBILE_PASS',JSON.stringify({desktopGroups,compactMenuDesktop,mobileGroups}));


  // V2 R01: exercise the real List toolbar on synthetic full-name records.
  // Searches always inspect ORIGINAL member fields even if projection shortens names.
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+'/compact-qa/compact-qa.html?review-staff=1'});
  await eventually("document.querySelectorAll('.item-data-table tbody tr.color-row').length===8",
    'R01 staff fixture did not render');
  const staffSearch=async(key,term,count)=>{
    const found=await evaluate(`(()=>{
      const input=document.querySelector('input[aria-label="Tìm kiếm không dấu"]');
      if(!input)return false;input.focus();return true;
    })()`);
    if(!found)throw Error('V2 R01 global search missing '+key);
    await send('Input.insertText',{text:term});
    await eventually(`document.querySelectorAll('.item-data-table tbody tr.color-row').length===${count}`,
      'V2 R01 did not match full source member '+term);
    const rows=await evaluate(`[...document.querySelectorAll('.item-data-table tbody tr.color-row')]
      .map(x=>x.querySelector('td[data-col-key="displayCode"]')?.textContent.trim())`);
    if(rows.length!==count)throw Error('V2 R01 count mismatch '+term);
    if(term==='Chuyên viên mẫu A'){
      const shot=await send('Page.captureScreenshot',{format:'png'});
      writeFileSync('hophdnd-review-r01-after.png',Buffer.from(shot.data,'base64'));
    }
    await evaluate("document.querySelector('.list-filter-clear')?.click()");
    await eventually("document.querySelectorAll('.item-data-table tbody tr.color-row').length===8",
      'V2 R01 clearing global search must restore all records');
    return {term,count,ids:rows};
  };
  const r01=[];
  r01.push(await staffSearch('room','Chuyên viên mẫu A',2));
  r01.push(await staffSearch('room','Phong mau 2',2));
  r01.push(await staffSearch('vpLeader','PCVP Trần Văn B',1));
  r01.push(await staffSearch('ubndLeader','PCT Nguyễn Văn C',1));
  // Verify search AND exact dropdown, never a merged OR or substring match.
  await evaluate("document.querySelector('input[aria-label=\\\"Tìm kiếm không dấu\\\"]')?.focus()");
  await send('Input.insertText',{text:'Chuyên viên mẫu A'});
  await eventually("document.querySelectorAll('.item-data-table tbody tr.color-row').length===2",
    'V2 R01 specialist search absent before AND check');
  const addDepartment=await evaluate(`(()=>{
    const select=document.querySelector('select[aria-label="Lọc Sở, ngành"]');
    if(!select||![...select.options].some(x=>x.value==='Sở mẫu B'))return false;
    select.value='Sở mẫu B';select.dispatchEvent(new Event('change',{bubbles:true}));return true;
  })()`);
  if(!addDepartment)throw Error('V2 R01 exact Sở dropdown missing');
  await eventually("document.querySelector('.item-data-table tbody')?.textContent?.includes('Không tìm thấy nội dung')===true",
    'V2 R01 search AND exact department did not exclude nonmatches');
  await evaluate("document.querySelector('.list-filter-clear')?.click()");
  await eventually("document.querySelectorAll('.item-data-table tbody tr.color-row').length===8",
    'V2 R01 clearing AND conditions failed');

  const advanced=await evaluate(`(()=>{
    const detail=document.querySelector('details.list-filter-other');
    if(!detail)return {ok:false};detail.open=true;
    const choices=[...detail.querySelectorAll('select')].map(x=>x.getAttribute('aria-label'));
    return {ok:detail.open,choices};
  })()`);
  await eventually("document.querySelector('select[aria-label=\\\"Lọc Tiến độ Thành ủy chi tiết\\\"]')!==null",
    'V2 R01 advanced full-status selector did not mount');
  const advancedFields=await evaluate(`[...document.querySelectorAll('.list-filter-other-panel select')]
    .map(x=>x.getAttribute('aria-label'))`);
  if(!advanced.ok||!['Lọc Cấp Thành ủy cho ý kiến',
     'Lọc Tiến độ Thành ủy chi tiết','Lọc Tiến độ xây dựng NQ chi tiết',
     'Lọc Tiến độ ban hành NQ/BC chi tiết','Lọc Chuyên viên',
     'Lọc Lãnh đạo VP','Lọc Lãnh đạo UBND'].every(x=>advancedFields.includes(x)))
    throw Error('V2 advanced filter fields incomplete '+JSON.stringify({advanced,advancedFields}));
  await evaluate("document.querySelector('details.list-filter-other').open=false");
  await eventually("document.querySelector('.list-filter-other-panel')===null",
    'Advanced select DOM must unmount when panel closes');

  const r01Menu=await evaluate(`(()=>{
    const menu=document.querySelector('.compact-columns-menu');if(!menu)return false;
    menu.open=true;return true;
  })()`);
  if(!r01Menu)throw Error('R01 staff menu missing');
  await eventually("!!document.querySelector('.compact-columns-options-floating')",
    'R01 staff menu portal did not open');
  // Both name options are immediately available in the column menu. Exercise
  // actual row rendering, Cancel and the existing shared layout save path.
  const nameBox=(key)=>'.compact-columns-options input[data-compact-choice='+key+']';
  const firstStaffCell=".item-data-table tbody tr.color-row:first-child td[data-col-key=room]";
  const nameToggle=async(key,checked)=>{
    const changed=await evaluate(`(()=>{
      const box=document.querySelector(${JSON.stringify(nameBox(key))});
      if(!box||box.disabled||!box.getClientRects().length||box.closest('details'))return false;
      if(box.checked!==${checked})box.click();
      return true;
    })()`);
    if(!changed)throw Error('Direct name checkbox missing: '+key);
    await eventually(`document.querySelector(${JSON.stringify(nameBox(key))})?.checked===${checked}`,'Name choice did not update: '+key);
  };
  const fullNames=`(()=>{const s=document.querySelector(${JSON.stringify(firstStaffCell)})?.textContent??'';return s.includes('Chuyên viên mẫu A')&&s.includes('PCVP Trần Văn B')&&s.includes('PCT Nguyễn Văn C');})()`;
  const shortNames=`(()=>{const s=document.querySelector(${JSON.stringify(firstStaffCell)})?.textContent??'';return s.includes('C.V.M.A')&&s.includes('PCVP T.V.B')&&s.includes('PCT N.V.C');})()`;
  const openNameOptions=async()=>{
    await evaluate("document.querySelector('.compact-columns-menu').open=true");
    await eventually("!!document.querySelector('.compact-columns-options-floating')",'Name menu failed to reopen');
  };
  await eventually(shortNames,'R01 baseline abbreviated names missing');
  await nameToggle('shortSpecialist',false);
  await nameToggle('shortLeaders',false);
  await eventually(fullNames,'Direct name choices did not restore full text in grouped cells');
  await evaluate("document.querySelector('.inline-layout-cancel').click()");
  await eventually("!document.querySelector('.inline-layout-cancel')",'Cancel did not exit name draft');
  await eventually(shortNames,'Cancel did not restore name presentation');
  await openNameOptions();
  await nameToggle('shortSpecialist',false);
  await nameToggle('shortLeaders',false);
  await evaluate("document.querySelector('.inline-layout-save').click()");
  await eventually("!document.querySelector('.inline-layout-cancel')",'Save did not commit name draft');
  await eventually(fullNames,'Saved name layout did not keep full names');
  await openNameOptions();
  await eventually(`document.querySelector(${JSON.stringify(nameBox('shortSpecialist'))})?.checked===false&&document.querySelector(${JSON.stringify(nameBox('shortLeaders'))})?.checked===false`,'Saved name options did not survive reopen');
  await nameToggle('shortSpecialist',true);
  await nameToggle('shortLeaders',true);
  await evaluate("document.querySelector('.inline-layout-save').click()");
  await eventually("!document.querySelector('.inline-layout-cancel')",'Restore abbreviated name layout did not save');
  await eventually(shortNames,'Saved abbreviations lost titles or did not render');
  r01.push(await staffSearch('room','Chuyên viên mẫu A',2));
  r01.push(await staffSearch('vpLeader','PCVP Trần Văn B',1));
  console.log('ADMIN_COLUMN_NAME_OPTIONS_DIRECT_SAVE_CANCEL_SEARCH_PASS');
  await openNameOptions();
  const toggleLeader=await evaluate(`(()=>{
    const label=[...document.querySelectorAll('.compact-columns-options label')]
      .find(x=>x.textContent.includes('Lãnh đạo UBND + VP'));
    const input=label?.querySelector('input');if(!input)return false;input.click();return true;
  })()`);
  if(!toggleLeader)throw Error('R01 cannot test leadersTogether');
  await eventually("!!document.querySelector('th[data-column-key=vpLeader]')",
    'R01 leadersTogether did not project');
  r01.push(await staffSearch('vpLeader','PCVP Tran Van B',1));
  r01.push(await staffSearch('vpLeader','PCT Nguyen Van C',1));
  const restoreTeam=await evaluate(`(()=>{
    const label=[...document.querySelectorAll('.compact-columns-options label')]
      .find(x=>x.textContent.includes('UBND + VP + Phòng + CV'));
    const input=label?.querySelector('input');if(!input)return false;input.click();return true;
  })()`);
  if(!restoreTeam)throw Error('R01 team restore missing');
  await eventually("!!document.querySelector('th[data-column-key=room]')",
    'R01 team source header did not return');
  const toggleInline=await evaluate(`(()=>{
    const label=[...document.querySelectorAll('.compact-columns-options label')]
      .find(x=>x.textContent.includes('Chuyên viên và phòng cùng dòng'));
    const input=label?.querySelector('input');if(!input)return false;input.click();return true;
  })()`);
  if(!toggleInline)throw Error('R01 U04 inline switch missing');
  await eventually("!!document.querySelector('.compact-cv-room-line')",
    'R01 U04 inline view not shown');
  await verifyStaffRails('inline-CV-room');
  r01.push(await staffSearch('room','Chuyen vien mau A',2));
  r01.push(await staffSearch('room','Phong mau 1',4));
  console.log('V2_R01_FULL_ORIGINAL_SEARCH_ADVANCED_AND_PASS',JSON.stringify(r01));

  // Review 005 / R03: exact on-screen colors, not a snapshot of JS props.
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+'/compact-qa/compact-qa.html?highlight=1'});
  await eventually("!!document.querySelector('.compact-document-department')",'R03 highlighted list missing');
  const r03list=await evaluate(`(()=>{
    const row=document.querySelectorAll('.item-data-table tbody tr');
    const dept=row[0]?.querySelector('.compact-document-department');
    const type=row[0]?.querySelector('.compact-document-badge');
    const content=row[0]?.querySelector('.compact-document-content');
    const level=row[0]?.querySelector('.compact-stage-level');
    // R03 is now on an isolated QPPL positive: HC row 2 Build is locked.
    const stage=row[6]?.querySelectorAll('.compact-stage-state')[1];
    const qpplKind=row[6]?.querySelector('.compact-document-badge')?.textContent?.trim();
    const hcBuild=row[1]?.querySelector('[data-stage-field=progressBuild] .compact-stage-state');
    const hcLocked=!!hcBuild?.querySelector('.business-build-locked')&&
      hcBuild.textContent?.trim()==='Không phải trình'&&
      !hcBuild.querySelector('[data-highlighted=true]');
    const color=el=>el?{background:getComputedStyle(el).backgroundColor,
      text:getComputedStyle(el).color,tag:el.dataset.highlighted??null}:null;
    const d=color(dept),t=color(type),c=color(content),l=color(level),p=color(stage);
    // REV2 places the highlighted progress fill on the actual CellPicker
    // while keeping its wrapper transparent (no fake row affordance).
    const highlightedTrigger=stage?.querySelector('button.cell-picker-trigger');
    const triggerPaint=color(highlightedTrigger);
    // V4 default demo stores BCH, not old "Ban Chấp hành". The QA wildcard
    // deliberately still targets that LEGACY source string: it MUST NOT leak
    // onto a new canonical label. Separate unit fixtures prove the same
    // wildcard rule still highlights the actual legacy string.
    const currentLevel=level?.textContent??'';
    return {ok:d?.background==='rgb(204, 0, 0)'&&d.text==='rgb(255, 255, 255)'&&
      t?.background!=='rgb(204, 0, 0)'&&c?.background!=='rgb(204, 0, 0)'&&
      currentLevel.includes('BCH')&&
      l?.background==='rgba(0, 0, 0, 0)'&&l.tag===null&&
      qpplKind==='QPPL'&&hcLocked&&
      // Read-only source highlights retain both exact saved colors on their
      // member. The absence of a picker still enforces the read-only contract.
      p?.background==='rgb(255, 238, 85)'&&p?.tag==='true'&&
      !highlightedTrigger&&p?.text==='rgb(0, 0, 0)',
      dept:d,type:t,content:c,level:l,levelValue:currentLevel,highlightedKind:qpplKind,hcBuildLocked:hcLocked,progressBuild:p,highlightedTrigger:triggerPaint};
  })()`);
  if(!r03list.ok)throw Error('R03 grouped colors not scoped by source member: '+JSON.stringify(r03list));
  const r03shot=await send('Page.captureScreenshot',{format:'png'});
  writeFileSync('hophdnd-review-r03-after.png',Buffer.from(r03shot.data,'base64'));
  // Source inspection remains an optional popup action, never a permanent strip.
  if(await evaluate("!!document.querySelector('.source-column-visibility,.admin-column-arrange-hint,.inline-g01-restore-columns,[data-source-view-toggle]')"))
    throw Error('Redundant Admin strip or source action visible outside column options');
  await evaluate("document.querySelector('.compact-columns-menu').open=true");
  await eventually("!!document.querySelector('.compact-columns-options-floating [data-source-view-toggle]')",'Source inspection missing inside column options');
  await evaluate("document.querySelector('.compact-columns-options-floating [data-source-view-toggle]').click()");
  await eventually("!!document.querySelector('td[data-col-key=department]')",
    'R03 source comparison did not ungroup');
  const sourceColor=await evaluate(`(()=>{
    const td=document.querySelector('td[data-col-key=department]');
    return getComputedStyle(td).backgroundColor;
  })()`);
  if(sourceColor!=='rgb(204, 0, 0)')
    throw Error('R03 original source rule changed: '+sourceColor);
  await eventually("!document.querySelector('.compact-columns-options-floating') && !!document.querySelector('.compact-columns-menu')",'Source view must keep the column options reachable without an open popup');
  await evaluate("document.querySelector('.compact-columns-menu').open=true");
  await eventually("document.querySelector('.compact-columns-options-floating [data-source-view-toggle]')?.getAttribute('aria-pressed')==='true'",'Source comparison return control missing');
  if(await evaluate("!!document.querySelector('.compact-columns-options-floating input[data-column-choice]')"))throw Error('Source preview should not edit stored visibility');
  await evaluate("document.querySelector('.compact-columns-options-floating [data-source-view-toggle]').click()");
  await eventually("!!document.querySelector('.compact-document-group') && !document.querySelector('td[data-col-key=department]')",'Source preview did not return to selected columns');
  console.log('ADMIN_SOURCE_VIEW_IN_MENU_ROUNDTRIP_PASS');
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+'/compact-qa/compact-qa.html?highlight=1&hide-dept=1'});
  await eventually("!!document.querySelector('.compact-document-group')",
    'R03 hidden member fixture missing');
  const hiddenMember=await evaluate(`(()=>{
    const doc=document.querySelector('.item-data-table td[data-col-key=content]');
    return {hidden:!doc?.querySelector('.compact-document-department'),
      red:!!doc?.querySelector('[data-highlighted=true][style*="CC0000"]')};
  })()`);
  if(!hiddenMember.hidden||hiddenMember.red)throw Error('R03 hidden department leaked: '+JSON.stringify(hiddenMember));
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+'/compact-qa/compact-qa.html?highlight=1&edit=1'});
  await eventually("!!document.querySelector('.compact-document-department .cell-picker-trigger')",
    'R03 grouped editable field missing');
  const editColor=await evaluate(`(()=>{
    const button=document.querySelector('.compact-document-department .cell-picker-trigger');
    return {background:getComputedStyle(button).backgroundColor,text:getComputedStyle(button).color};
  })()`);
  if(editColor.background!=='rgb(204, 0, 0)'||editColor.text!=='rgb(255, 255, 255)')
    throw Error('R03 editable member lost rule: '+JSON.stringify(editColor));
  // On an actually editable status, REV2 moves the highlighted fill to
  // the real CellPicker. Preserve the strict yellow/black paint assertion.
  const editableStatusPaint=await evaluate(`(()=>{
    const row=[...document.querySelectorAll('.item-data-table tbody tr')]
      .find(x=>x.querySelector('td[data-col-key=displayCode]')?.textContent?.trim()==='NQ07');
    const status=row?.querySelector('[data-stage-field=progressBuild] .compact-stage-state');
    const trigger=status?.querySelector('button.cell-picker-trigger');
    return {hasTrigger:!!trigger,tag:status?.dataset.highlighted??null,
      wrapper:status?getComputedStyle(status).backgroundColor:null,
      background:trigger?getComputedStyle(trigger).backgroundColor:null,
      ink:trigger?getComputedStyle(trigger).color:null};
  })()`);
  if(!editableStatusPaint.hasTrigger||editableStatusPaint.tag!=='true'||
    editableStatusPaint.wrapper!=='rgba(0, 0, 0, 0)'||
    editableStatusPaint.background!=='rgb(255, 238, 85)'||
    editableStatusPaint.ink!=='rgb(0, 0, 0)')
    throw Error('R03 editable progress highlight lost its picker fill: '+JSON.stringify(editableStatusPaint));
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+'/compact-qa/compact-qa.html?highlight=1&popup=1'});
  await eventually("!!document.querySelector('.report-detail-grid .compact-document-department')",
    'R03 popup renderer did not mount');
  const popupColor=await evaluate(`(()=>{
    const group=document.querySelector('.report-detail-grid .compact-document-department');
    const color=getComputedStyle(group);
    const td=group.closest('td'),parent=getComputedStyle(td);
    return {bg:color.backgroundColor,fg:color.color,wholeCell:parent.backgroundColor,
      hasGroup:!!group.closest('.compact-document-group')};
  })()`);
  if(popupColor.bg!=='rgb(204, 0, 0)'||popupColor.fg!=='rgb(255, 255, 255)'||
    popupColor.wholeCell==='rgb(204, 0, 0)'||!popupColor.hasGroup)
    throw Error('R03 popup member source rule missing/overpainted: '+JSON.stringify(popupColor));
  console.log('R03_GROUPED_HIGHLIGHT_LIST_POPUP_PASS',JSON.stringify({r03list,sourceColor,hiddenMember,editColor,popupColor}));



  // R05: three separate named rows retain independent status colors.
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+'/compact-qa/compact-qa.html?r05=1'});
  await eventually("document.querySelector('.item-data-table tbody tr .compact-stage-row[data-progress-tone=office]')!==null",
    'R05 multitone list fixture missing');
  const stageFrames=(selector)=>evaluate(`(()=>{
    const cell=document.querySelector('${selector}');
    const stages=[...cell?.querySelectorAll('.compact-stage-row')??[]];
    return stages.map(el=>{
      const pill=el.querySelector('.compact-stage-state');
      const css=getComputedStyle(el),p=getComputedStyle(pill);
      const label=el.querySelector('.compact-stage-label').getBoundingClientRect();
      const state=pill.getBoundingClientRect(),frame=el.getBoundingClientRect();
      return {tone:el.dataset.progressTone,bg:css.backgroundColor,border:css.borderTopWidth,
        gradient:css.backgroundImage,pill:p.backgroundColor,pillText:p.color,
        pillBorder:p.borderTopWidth,pillPadding:p.paddingTop,
        editable:!!pill.querySelector('button.cell-picker-trigger'),
        labelFits:label.right<=frame.right+1,stateFits:state.right<=frame.right+1};
    });
  })()`);
  const r05List=await stageFrames('.item-data-table tbody tr:first-child td[data-col-key=partyLevel]');
  const r05Neutral=await stageFrames('.item-data-table tbody tr:nth-child(2) td[data-col-key=partyLevel]');
  const r05Unknown=await stageFrames('.item-data-table tbody tr:nth-child(3) td[data-col-key=partyLevel]');
  const target=['not-submitted','office','done'];
  const targetInks=['rgb(163, 45, 70)','rgb(128, 83, 31)','rgb(37, 100, 65)'];
  const targetFills=['rgb(255, 227, 233)','rgb(255, 238, 218)','rgb(222, 243, 229)'];
  const clear='rgba(0, 0, 0, 0)';
  if(r05List.length!==3||!r05List.every((x,i)=>x.tone===target[i]&&
      x.bg==='rgba(0, 0, 0, 0)'&&x.border==='0px'&&x.gradient==='none'&&
      x.pill===targetFills[i]&&x.pillBorder==='0px'&&!x.editable&&
      x.pillText===targetInks[i]&&x.labelFits&&x.stateFits)||
    new Set(r05List.map(x=>x.pillText)).size!==3||
    r05Neutral.length!==3||r05Neutral[0].tone!=='neutral'||
    r05Neutral[0].bg!=='rgba(0, 0, 0, 0)'||
    r05Neutral[0].pill!=='rgb(226, 232, 240)'||r05Neutral[0].pillText!=='rgb(71, 85, 105)'||r05Neutral[0].editable||
    r05Neutral[1].tone!=='neutral'||r05Neutral[2].tone!=='done'||
    r05Unknown[0].tone!=='neutral'||r05Unknown[0].bg!=='rgba(0, 0, 0, 0)')
    throw Error('R05 status colors / neutral / independent stages: '+
      JSON.stringify({r05List,r05Neutral,r05Unknown}));

  // The "before" is an explicitly simulated CSS-only replay of the old
  // near-white frame on the same checkout, NOT an old production screenshot.
  await evaluate(`(()=>{
    const style=document.createElement('style');style.id='r05-before-simulation';
    style.textContent='.compact-stage-row{background:#fbfdfc!important;border-color:#e5e7eb!important}';
    document.head.append(style);
  })()`);
  const r05Before=await send('Page.captureScreenshot',{format:'png'});
  writeFileSync('hophdnd-r05-before-white-simulated.png',Buffer.from(r05Before.data,'base64'));
  await evaluate("document.querySelector('#r05-before-simulation').remove()");
  const r05After=await send('Page.captureScreenshot',{format:'png'});
  writeFileSync('hophdnd-r05-after-multitone-list.png',Buffer.from(r05After.data,'base64'));
  const r05Clip=await evaluate(`(()=>{
    const r=document.querySelector('.item-data-table tbody tr:first-child td[data-col-key=partyLevel] .compact-stages').getBoundingClientRect();
    return {x:Math.max(0,r.left),y:Math.max(0,r.top),width:r.width,height:r.height,scale:1};
  })()`);
  const r05Crop=await send('Page.captureScreenshot',{format:'png',clip:r05Clip});
  writeFileSync('hophdnd-r05-after-list-stage-crop.png',Buffer.from(r05Crop.data,'base64'));

  // R03 remains member-scoped. The old row 3 is BC and locked in V5;
  // the explicit ?highlight=1 QPPL NQ07 fixture must retain its yellow
  // Build member inside the red Sở chưa trình STAGE outer frame.
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+'/compact-qa/compact-qa.html?r05=1&highlight=1'});
  await eventually("document.querySelector('.compact-stage-state[data-highlighted=true]')!==null",
    'R05 highlighted member fixture missing');
  const r05Highlight=await evaluate(`(()=>{
    const rows=[...document.querySelectorAll('.item-data-table tbody tr')];
    const qppl=rows.find(x=>x.querySelector('td[data-col-key=displayCode]')?.textContent?.trim()==='NQ07');
    const kind=qppl?.querySelector('.compact-document-badge')?.textContent?.trim();
    const cell=qppl?.querySelector('td[data-col-key=partyLevel]');
    const stage=cell?.querySelectorAll('.compact-stage-row')[1],pill=stage?.querySelector('.compact-stage-state');
    const first=rows[0]?.querySelector('.compact-stage-level');
    const bc=rows.find(x=>x.querySelector('td[data-col-key=displayCode]')?.textContent?.trim()==='BC03');
    const bcBuild=bc?.querySelector('[data-stage-field=progressBuild] .compact-stage-state');
    const bcLocked=!!bcBuild?.querySelector('.business-build-locked')&&
      bcBuild?.textContent?.trim()==='Không phải trình'&&
      !bcBuild?.hasAttribute('data-highlighted');
    return {kind,bcLocked,row:stage&&getComputedStyle(stage).backgroundColor,
      pill:pill&&getComputedStyle(pill).backgroundColor,
      pillText:pill&&getComputedStyle(pill).color,
      editable:!!pill?.querySelector('button.cell-picker-trigger'),
      highlight:pill?.dataset.highlighted,
      level:getComputedStyle(first).backgroundColor,
      levelValue:first?.textContent??'',levelHighlighted:first?.dataset.highlighted??null};
  })()`);
  // The R03 wildcard still targets the explicitly LEGACY "Ban Chấp hành".
  // V4's new synthetic BCH cannot match that old source string. Keep exact
  // frame/pill/field rule checks; assert the unaffected label remains plain.
  if(r05Highlight.kind!=='QPPL'||!r05Highlight.bcLocked||
    r05Highlight.row!=='rgba(0, 0, 0, 0)'||
    r05Highlight.pill!=='rgb(255, 238, 85)'||r05Highlight.pillText!=='rgb(0, 0, 0)'||
    r05Highlight.editable||r05Highlight.highlight!=='true'||
    r05Highlight.level!=='rgba(0, 0, 0, 0)'||
    !r05Highlight.levelValue.includes('BCH')||r05Highlight.levelHighlighted!==null)
    throw Error('R05 stage color overrode R03 field highlight: '+JSON.stringify(r05Highlight));

  await send('Page.navigate',{url:'http://127.0.0.1:'+port+'/compact-qa/compact-qa.html?r05=1&r05-palette=1'});
  await eventually("document.querySelector('.compact-stage-row[data-progress-tone=office]')!==null",
    'R05 custom palette fixture missing');
  const r05Custom=await stageFrames('.item-data-table tbody tr:first-child td[data-col-key=partyLevel]');
  if(r05Custom[1].bg!=='rgba(0, 0, 0, 0)'||
    r05Custom[1].pill!=='rgb(252, 221, 160)'||r05Custom[1].pillBorder!=='0px'||r05Custom[1].editable||
    r05Custom[1].pillText!=='rgb(136, 68, 34)'||
    r05Custom[0].pillText!==r05List[0].pillText)
    throw Error('R05 custom palette did not tint its own status: '+JSON.stringify(r05Custom));

  // Popup uses the SAME CompactGroupedValue renderer, with a separate table.
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+'/compact-qa/compact-qa.html?r05=1&popup=1&highlight=1'});
  await eventually("document.querySelector('.report-detail-grid .compact-stage-row')!==null",
    'R05 real popup stage rows missing');
  const r05Popup=await stageFrames('.report-detail-grid tbody tr:first-child');
  if(r05Popup.length!==3||!r05Popup.every((x,i)=>x.bg==='rgba(0, 0, 0, 0)'&&
    x.border==='0px'&&x.tone===target[i]&&
     x.pill===r05List[i].pill&&!x.editable&&x.pillText===r05List[i].pillText&&x.pillBorder==='0px'))
    throw Error('R05 popup and list stage statuses differ: '+JSON.stringify(r05Popup));
  const r05PopupShot=await send('Page.captureScreenshot',{format:'png'});
  writeFileSync('hophdnd-r05-after-multitone-popup.png',Buffer.from(r05PopupShot.data,'base64'));
  const popupClip=await evaluate(`(()=>{
    const r=document.querySelector('.report-detail-grid tbody tr:first-child .compact-stages').getBoundingClientRect();
    return {x:Math.max(0,r.left),y:Math.max(0,r.top),width:r.width,height:r.height,scale:1};
  })()`);
  const popupStageShot=await send('Page.captureScreenshot',{format:'png',clip:popupClip});
  writeFileSync('hophdnd-r05-after-popup-stage-crop.png',Buffer.from(popupStageShot.data,'base64'));

  const r05Responsive=[];
  for(const vw of [768,390]){
    await send('Emulation.setDeviceMetricsOverride',{width:vw,height:900,deviceScaleFactor:1,mobile:false});
    await send('Page.navigate',{url:'http://127.0.0.1:'+port+'/compact-qa/compact-qa.html?r05=1'});
    await eventually("document.querySelector('.compact-stage-row[data-progress-tone=office]')!==null",
      'R05 responsive fixture missing '+vw);
    const samples=await stageFrames('.item-data-table tbody tr:first-child td[data-col-key=partyLevel]');
    const geometry=await evaluate(`(()=>{
      const stages=document.querySelector('.item-data-table tbody tr:first-child .compact-stages');
      const row=stages?.querySelector('.compact-stage-row');
      const label=row?.querySelector('.compact-stage-label')?.getBoundingClientRect();
      const state=row?.querySelector('.compact-stage-state')?.getBoundingClientRect();
      const frame=row?.getBoundingClientRect();
      const id=document.querySelector('td[data-col-key=displayCode]');
      return {stageWidth:frame?.width,sideBySide:!!label&&!!state&&state.top<label.bottom,
        labelInFrame:!!label&&label.right<=frame.right+2,
        stateInFrame:!!state&&state.right<=frame.right+2,
        idWidth:id?.getBoundingClientRect().width,
        bodyWidth:document.scrollingElement.scrollWidth,viewport:innerWidth};
    })()`);
    if(!samples.every((x,i)=>x.bg==='rgba(0, 0, 0, 0)'&&x.border==='0px'&&
      x.tone===target[i]&&x.pill===r05List[i].pill&&!x.editable&&
      x.pillText===r05List[i].pillText&&
      x.labelFits&&x.stateFits)||!geometry.labelInFrame||!geometry.stateInFrame||
      geometry.idWidth!==52||geometry.bodyWidth>vw+5)
      throw Error('R05 responsive colored stage overflows '+vw+' '+JSON.stringify({samples,geometry}));
    const shot=await send('Page.captureScreenshot',{format:'png'});
    writeFileSync('hophdnd-r05-after-'+vw+'px.png',Buffer.from(shot.data,'base64'));
    r05Responsive.push({vw,geometry,colors:samples.map(x=>x.bg)});
  }
  await send('Emulation.setDeviceMetricsOverride',{width:1600,height:1000,deviceScaleFactor:1,mobile:false});
  console.log('R05_FULL_STAGE_FRAMES_LIST_POPUP_PALETTE_RESPONSIVE_PASS',
    JSON.stringify({r05List,r05Neutral,r05Unknown,r05Highlight,r05Custom,r05Popup,r05Responsive}));

  // Review 005 / R02: REAL keyboard header reorders + separator key and
  // pointer drag on the physical projected widths, no source DOM overrides.
  const widthSnapshot=()=>evaluate(`(()=>{
    const table=document.querySelector('.item-data-table');
    const cols=[...table.querySelectorAll('colgroup > col')];
    const keys=[...table.querySelectorAll('.item-heading-row th')].map(el=>el.dataset.columnKey);
    const widths=cols.map(el=>el.getBoundingClientRect().width);
    return {keys,widths,total:widths.reduce((a,b)=>a+b,0),
      table:table.getBoundingClientRect().width,
      content:widths[keys.indexOf('content')],id:widths[keys.indexOf('displayCode')],
      staff:widths[keys.indexOf('room')],
      party:widths[keys.indexOf('partyLevel')]};
  })()`);
  const realArrow=async(key,modifier=0)=>{
    await send('Input.dispatchKeyEvent',{type:'keyDown',key,code:key,
      modifiers:modifier,windowsVirtualKeyCode:key==='ArrowRight'?39:37});
    await send('Input.dispatchKeyEvent',{type:'keyUp',key,code:key,
      modifiers:modifier,windowsVirtualKeyCode:key==='ArrowRight'?39:37});
  };
  const moveLast=async(key)=>{
    for(let pass=0;pass<12;pass++){
      const state=await widthSnapshot();
      const current=state.keys.indexOf(key);
      if(current===state.keys.length-1)return;
      const focus=await evaluate(`(()=>{
        const el=document.querySelector('th[data-column-key="${key}"]');
        if(!el||el.tabIndex<0)return false;el.focus();return document.activeElement===el;
      })()`);
      if(!focus)throw Error('R02 cannot focus header for reorder '+key);
      await realArrow('ArrowRight',1);
      await eventually(`[...document.querySelectorAll('.item-heading-row th')]
        .findIndex(x=>x.dataset.columnKey==='${key}')===${current+1}`,
        'R02 Alt+Right did not move '+key);
    }
    throw Error('R02 failed to move '+key+' to last');
  };
  // Explicitly select the real Admin manual mode for historical drag tests.
  // Default auto-fit groups are intentionally not resize reservoirs anymore.
  const selectManualGroupWidths=async()=>{
    await evaluate("document.querySelector('.compact-columns-menu').open=true");
    await eventually("!!document.querySelector('input[data-auto-group-widths]')",'Auto/manual width control missing');
    await evaluate("(()=>{const box=document.querySelector('input[data-auto-group-widths]');if(box.checked)box.click();})()");
    await eventually("document.querySelector('.item-data-table')?.dataset.listGroupWidths==='manual'",'Manual grouped widths were not enabled');
    await evaluate("document.querySelector('.column-options-close').click()");
  };
  const assertSameTotal=(before,after,label)=>{
    if(Math.abs(before.total-after.total)>1||Math.abs(before.table-after.table)>1)
      throw Error(label+' changed physical total '+JSON.stringify({before,after}));
  };
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+'/compact-qa/compact-qa.html'});
  await eventually("document.querySelectorAll('.item-heading-row th').length===6",
    'R02 baseline list missing');
  await selectManualGroupWidths();
  // The column immediately LEFT of L03 now has a valid drag handle.
  // It must compensate using the next NON-L03 column; L03 itself still has
  // no handle and its owner-selected two/three-stage widths remain fixed.
  const stageBoundary=await evaluate(`({
    content:!!document.querySelector('th[data-column-key=content] .column-resizer'),
    l03:!!document.querySelector('th[data-column-key=partyLevel] .column-resizer')
  })`);
  if(!stageBoundary.content||stageBoundary.l03)
    throw Error('Only the ordinary Content boundary may resize around fixed L03: '+
      JSON.stringify(stageBoundary));
  // L03 has independently saved tracks. Move it away from the boundary so
  // the generic neighbor/fallback contract is tested against the staff group.
  await moveLast('partyLevel');
  await moveLast('displayCode');
  const r02Before=await widthSnapshot();
  const focusResizer=await evaluate(`(()=>{
    const el=document.querySelector('th[data-column-key=content] .column-resizer');
    if(!el)return false;el.focus();return document.activeElement===el;
  })()`);
  if(!focusResizer)throw Error('R02 content separator unavailable with ID last');
  await realArrow('ArrowRight');
  await eventually("document.querySelector('td[data-col-key=room]')?.getBoundingClientRect().width<="+(r02Before.staff-9.5),
    'L019 adjacent staff group did not shrink when content grew');
  const r02Right=await widthSnapshot();
  assertSameTotal(r02Before,r02Right,'R02 ArrowRight');
  if(r02Right.content!==r02Before.content+10||
    r02Right.staff!==r02Before.staff-10||r02Right.party!==r02Before.party||r02Right.id!==r02Before.id)
    throw Error('L019 neighbor-first changed wrong column: '+JSON.stringify({r02Before,r02Right}));
  await evaluate("document.querySelector('th[data-column-key=content] .column-resizer')?.focus()");
  await realArrow('ArrowLeft');
  await eventually("document.querySelector('td[data-col-key=room]')?.getBoundingClientRect().width>="+r02Before.staff,
    'L019 ArrowLeft did not restore adjacent group width');
  const r02Left=await widthSnapshot();
  assertSameTotal(r02Before,r02Left,'L019 ArrowLeft');
  if(r02Left.content!==r02Before.content||r02Left.party!==r02Before.party||
    r02Left.staff!==r02Before.staff||r02Left.id!==r02Before.id)
    throw Error('L019 round-trip drag has width drift: '+JSON.stringify({r02Before,r02Left}));
  const dragStart=await evaluate(`(()=>{
    const el=document.querySelector('th[data-column-key=content] .column-resizer');
    el.scrollIntoView({block:'center',inline:'nearest'});
    const r=el.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};
  })()`);
  if(dragStart.x<0||dragStart.x>1600)throw Error('R02 draggable divider off-screen');
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',...dragStart});
  await send('Input.dispatchMouseEvent',{type:'mousePressed',...dragStart,button:'left',clickCount:1});
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:dragStart.x+5,y:dragStart.y,button:'left'});
  await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:dragStart.x+5,y:dragStart.y,button:'left',clickCount:1});
  await eventually("document.querySelector('td[data-col-key=content]')?.getBoundingClientRect().width>"+(r02Before.content+4.5),
    'R02 real pointer drag did not resize relative to the fitted baseline');
  const r02Drag=await widthSnapshot();
  assertSameTotal(r02Before,r02Drag,'L019 adjacent pointer drag');
  if(r02Drag.content!==r02Before.content+5||
    r02Drag.staff!==r02Before.staff-5||r02Drag.party!==r02Before.party||r02Drag.id!==r02Before.id)
    throw Error('L019 pointer drag altered ID or trailing column: '+JSON.stringify({r02Before,r02Drag}));
  const r02shot=await send('Page.captureScreenshot',{format:'png'});
  writeFileSync('hophdnd-review-r02-after.png',Buffer.from(r02shot.data,'base64'));

  // Owner L019 explicit fallback: group adjacent reaches physical minimum
  // before the last visible ID (52px default) begins to compensate.
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+'/compact-qa/compact-qa.html'});
  await eventually("document.querySelectorAll('.item-heading-row th').length===6",
    'L019 fallback baseline missing');
  await selectManualGroupWidths();
  await moveLast('partyLevel');
  await moveLast('displayCode');
  const fallbackBefore=await widthSnapshot();
  const staffMinimum=async()=>Number(await evaluate("document.querySelector('col[data-protected-column=room]')?.dataset.contentMinimum"));
  const fallbackStaffMinimum=await staffMinimum();
  if(!Number.isFinite(fallbackStaffMinimum)||fallbackStaffMinimum<130||fallbackStaffMinimum>fallbackBefore.staff)
    throw Error('Invalid measured staff minimum '+fallbackStaffMinimum);
  // The responsive projection changes how much room the staff group can
  // donate. Drag far enough to exhaust its actual current capacity plus the
  // 6px compact-ID fallback, not an obsolete hard-coded 160px baseline.
  const fallbackTravel=Math.max(160,
    fallbackBefore.staff-fallbackStaffMinimum+(fallbackBefore.id-46)+8);
  const fallbackEdge=await evaluate(`(()=>{
    const el=document.querySelector('th[data-column-key=content] .column-resizer');
    el.scrollIntoView({block:'center',inline:'nearest'});
    const r=el.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};
  })()`);
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',...fallbackEdge});
  await send('Input.dispatchMouseEvent',{type:'mousePressed',...fallbackEdge,button:'left',clickCount:1});
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:fallbackEdge.x+fallbackTravel,y:fallbackEdge.y,button:'left'});
  await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:fallbackEdge.x+fallbackTravel,y:fallbackEdge.y,button:'left',clickCount:1});
  await eventually("document.querySelector('td[data-col-key=displayCode]')?.getBoundingClientRect().width<=46.5",
    'L019 fallback failed to use last ID after adjacent reached minimum');
  const fallbackAfter=await widthSnapshot();
  assertSameTotal(fallbackBefore,fallbackAfter,'L019 adjacent exhausted => last fallback');
  if(fallbackAfter.content!==fallbackBefore.content+(fallbackBefore.staff-fallbackStaffMinimum)+(fallbackBefore.id-46)||
    fallbackAfter.staff!==fallbackStaffMinimum||fallbackAfter.party!==fallbackBefore.party||fallbackAfter.id!==46)
    throw Error('L019 fallback exceeded min or skipped adjacent: '+
      JSON.stringify({fallbackBefore,fallbackAfter}));
  const l019BeforeShot=await send('Page.captureScreenshot',{format:'png'});
  writeFileSync('hophdnd-l019-adjacent-exhausted-fallback.png',Buffer.from(l019BeforeShot.data,'base64'));

  await send('Page.navigate',{url:'http://127.0.0.1:'+port+'/compact-qa/compact-qa.html?custom-id=1'});
  await eventually("document.querySelector('.item-data-table td[data-col-key=displayCode]')?.getBoundingClientRect().width>=95",
    'R02 custom ID source width 125 not projected');
  await selectManualGroupWidths();
  await moveLast('partyLevel');
  await moveLast('displayCode');
  const customBefore=await widthSnapshot();
  await evaluate("document.querySelector('th[data-column-key=content] .column-resizer')?.focus()");
  await realArrow('ArrowRight');
  await eventually("document.querySelector('.item-data-table td[data-col-key=room]')?.getBoundingClientRect().width<"+customBefore.staff,
    'L019 custom-ID adjacent group did not give pixels');
  const customAfter=await widthSnapshot();
  assertSameTotal(customBefore,customAfter,'R02 custom ID');
  if(customAfter.content!==customBefore.content+10||
    customAfter.staff!==customBefore.staff-10||customAfter.party!==customBefore.party||customAfter.id!==customBefore.id)
    throw Error('L019 custom ID must stay untouched while adjacent can shrink: '+JSON.stringify({customBefore,customAfter}));

  await send('Page.navigate',{url:'http://127.0.0.1:'+port+'/compact-qa/compact-qa.html'});
  await eventually("document.querySelectorAll('.item-heading-row th').length===6",'R02 grouped fixture missing');
  await selectManualGroupWidths();
  await moveLast('partyLevel');
  const groupedBefore=await widthSnapshot();
  await evaluate("document.querySelector('th[data-column-key=content] .column-resizer')?.focus()");
  await realArrow('ArrowRight');
  await eventually("document.querySelector('td[data-col-key=content]')?.getBoundingClientRect().width>="+
    (groupedBefore.content+9.5),
    'R02 grouped last-column compensation did not move relative to fitted baseline');
  const groupedAfter=await widthSnapshot();
  assertSameTotal(groupedBefore,groupedAfter,'R02 grouped last');
  if(groupedAfter.party!==groupedBefore.party)throw Error('L03 last group was resized indirectly');
  console.log('L019_ADJACENT_ID_LAST_KEYBOARD_DRAG_CUSTOM_GROUP_PASS',
    JSON.stringify({r02Before,r02Right,r02Left,r02Drag,customBefore,customAfter,groupedBefore,groupedAfter}));



  // Owner L019: exact screenshot order — Tiến độ hiện tại is immediately
  // before the roomy Lãnh đạo / Phòng / CV group, with Ghi chú last.
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+
    '/compact-qa/compact-qa.html?progress-before-staff=1'});
  await eventually("document.querySelectorAll('.item-heading-row th').length===6",
    'L019 reported column order missing');
  await selectManualGroupWidths();
  const reportedBefore=await widthSnapshot();
  const progressIndex=reportedBefore.keys.indexOf('specificProgress');
  if(progressIndex<0||reportedBefore.keys[progressIndex+1]!=='room'||
    reportedBefore.keys.at(-1)!=='note')
    throw Error('L019 fixture is not progress | staff | note: '+JSON.stringify(reportedBefore));
  const reportBeforeShot=await send('Page.captureScreenshot',{format:'png'});
  writeFileSync('hophdnd-l019-progress-staff-before.png',Buffer.from(reportBeforeShot.data,'base64'));
  const reportedEdge=await evaluate(`(()=>{
    const el=document.querySelector('th[data-column-key=specificProgress] .column-resizer');
    el.scrollIntoView({block:'center',inline:'nearest'});
    const r=el.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};
  })()`);
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',...reportedEdge});
  await send('Input.dispatchMouseEvent',{type:'mousePressed',...reportedEdge,button:'left',clickCount:1});
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:reportedEdge.x+50,y:reportedEdge.y,button:'left'});
  await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:reportedEdge.x+50,y:reportedEdge.y,button:'left',clickCount:1});
  await eventually("document.querySelector('td[data-col-key=specificProgress]')?.getBoundingClientRect().width>="+
    (reportedBefore.widths[progressIndex]+49.5),'L019 reported progress column not wider after pointer drag');
  const reportedAfter=await widthSnapshot();
  assertSameTotal(reportedBefore,reportedAfter,'L019 progress+staff exact sample');
  if(reportedAfter.widths[progressIndex]!==reportedBefore.widths[progressIndex]+50||
    reportedAfter.widths[progressIndex+1]!==reportedBefore.widths[progressIndex+1]-50||
    reportedAfter.widths[reportedAfter.keys.indexOf('note')]!==
      reportedBefore.widths[reportedBefore.keys.indexOf('note')])
    throw Error('L019 reported neighbor was not compensated: '+
      JSON.stringify({reportedBefore,reportedAfter}));
  const reportAfterShot=await send('Page.captureScreenshot',{format:'png'});
  writeFileSync('hophdnd-l019-progress-staff-after.png',Buffer.from(reportAfterShot.data,'base64'));
  // Distinct from manual drag: widening the selected List frame allocates
  // available width without a trailing white band; shrinking allows local
  // horizontal scroll if source minimums exceed the frame.
  const frameCases=[];
  for(const frame of ['900','auto']){
    await send('Page.navigate',{url:'http://127.0.0.1:'+port+
      '/compact-qa/compact-qa.html?fit=1'+(frame==='900'?'&frame=900':'')});
    await eventually("document.querySelector('.item-table-scroll colgroup')!==null",
      'L019 selected frame fixture '+frame+' missing');
    const shape=await evaluate(`(()=>{
      const wrap=document.querySelector('.item-table-scroll');
      const cols=[...wrap.querySelectorAll('colgroup col')];
      const widths=cols.map(x=>x.getBoundingClientRect().width);
      const sum=widths.reduce((a,b)=>a+b,0);
      const outer=wrap.getBoundingClientRect().width;
      // The visible vertical scrollbar occupies 12px in CI Chromium.
      // ResizeObserver fits against the actual content box, not border width.
      return {viewport:wrap.clientWidth,outer,scrollbar:outer-wrap.clientWidth,
        table:sum,id:widths[0],document:document.scrollingElement.scrollWidth,
        windowWidth:innerWidth};
    })()`);
    if(shape.table+1<shape.viewport||shape.document>shape.windowWidth+5||
      shape.id>53)
      throw Error('L019 frame fill/ID regression '+frame+': '+JSON.stringify(shape));
    frameCases.push({frame,...shape});
  }
  console.log('L019_PROGRESS_STAFF_ADJACENT_AND_FRAME_FILL_PASS',
    JSON.stringify({reportedBefore,reportedAfter,frameCases}));
  
  // Owner 29/10 screenshot: normal word spacing, a centered HC/department
  // heading and a full-height divider large enough to grab with a mouse.
  // Use editable synthetic mode so the real InlineNoteEditor buttons exist.
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+
    '/compact-qa/compact-qa.html?progress-before-staff=1&edit=1'});
  await eventually("document.querySelector('th[data-column-key=specificProgress] .column-resizer')!==null",
    'L023 visible divider fixture missing');
  await selectManualGroupWidths();
  const textGeometry=await evaluate(`(()=>{
    const style=selector=>{const node=document.querySelector(selector);
      return node?getComputedStyle(node):null;};
    const badge=document.querySelector('.compact-document-badge');
    const dept=document.querySelector('.compact-document-department');
    const center=node=>node?(node.getBoundingClientRect().top+
      node.getBoundingClientRect().bottom)/2:null;
    return {
      grip:document.querySelector('th[data-column-key=specificProgress] .column-resizer')
        .getBoundingClientRect().width,
      progressAlign:style('td[data-col-key=specificProgress]')?.textAlign,
      progressButtonAlign:style('td[data-col-key=specificProgress] .inline-note-trigger')?.textAlign,
      noteAlign:style('td[data-col-key=note]')?.textAlign,
      noteButtonAlign:style('td[data-col-key=note] .inline-note-trigger')?.textAlign,
      contentAlign:style('.compact-document-content')?.textAlign,
      headingAlign:style('.compact-document-heading')?.alignItems,
      badgeY:center(badge),departmentY:center(dept)
    };
  })()`);
  if(textGeometry.grip<13||textGeometry.progressAlign!=='left'||
    textGeometry.progressButtonAlign!=='left'||textGeometry.noteAlign!=='left'||
    textGeometry.noteButtonAlign!=='left'||textGeometry.contentAlign!=='left'||
    textGeometry.headingAlign!=='center'||textGeometry.badgeY===null||
    textGeometry.departmentY===null||
    Math.abs(textGeometry.badgeY-textGeometry.departmentY)>7)
    throw Error('L023 text alignment/grip from owner screenshot: '+JSON.stringify(textGeometry));
  // Staff must retain both its original physical floor and the measured text floor.
  // A 250px pointer move is CLAMPED to the actual remaining slack in Staff
  // then Note after responsive fit. Neither saved min nor total may be broken.
  const wideBefore=await widthSnapshot();
  const wideStaffMinimum=await staffMinimum();
  if(!Number.isFinite(wideStaffMinimum)||wideStaffMinimum<130||wideStaffMinimum>wideBefore.staff)
    throw Error('Invalid wide protected staff minimum '+wideStaffMinimum);
  const wideStaffSlack=Math.max(0,wideBefore.staff-wideStaffMinimum);
  const wideNoteSlack=Math.max(0,wideBefore.widths.at(-1)-60);
  const wideDragBudget=Math.min(250,wideStaffSlack+wideNoteSlack);
  const wideEdge=await evaluate(`(()=>{
    const r=document.querySelector('th[data-column-key=specificProgress] .column-resizer')
      .getBoundingClientRect();
    return {x:r.left+r.width/2,y:r.top+r.height/2};
  })()`);
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',...wideEdge});
  await send('Input.dispatchMouseEvent',{type:'mousePressed',...wideEdge,
    button:'left',clickCount:1});
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:wideEdge.x+250,y:wideEdge.y,
    button:'left'});
  await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:wideEdge.x+250,y:wideEdge.y,
    button:'left',clickCount:1});
  await eventually("document.querySelector('td[data-col-key=specificProgress]')?.getBoundingClientRect().width>="+
    (wideBefore.widths[wideBefore.keys.indexOf('specificProgress')]+wideDragBudget-.5),
    'L023 owner drag did not reach its dynamically clamped target');
  const wideAfter=await widthSnapshot();
  assertSameTotal(wideBefore,wideAfter,'L023 owner wide drag');
  const ix=wideBefore.keys.indexOf('specificProgress');
  const expectedStaff=wideBefore.staff-Math.min(wideDragBudget,wideStaffSlack);
  const expectedNote=wideBefore.widths.at(-1)-Math.max(0,wideDragBudget-wideStaffSlack);
  if(wideAfter.widths[ix]!==wideBefore.widths[ix]+wideDragBudget||
    wideAfter.widths[ix+1]!==expectedStaff||
    wideAfter.widths.at(-1)!==expectedNote||
    wideAfter.id!==wideBefore.id||wideAfter.party!==wideBefore.party||wideAfter.content!==wideBefore.content)
    throw Error('L023 adjacent→last fallback incorrect: '+
      JSON.stringify({wideBefore,wideAfter,wideDragBudget,expectedStaff,expectedNote}));
  console.log('L023_OWNER_COLUMN_DRAG_250_AND_TEXT_ALIGNMENT_PASS',
    JSON.stringify({textGeometry,wideBefore,wideAfter}));

  // V3: guest never receives resize handles or mutable column layout,
  // even if the previous V2 guest-only local-width store exists.
  const guestResizeUrl='http://127.0.0.1:'+port+
    '/compact-qa/compact-qa.html?progress-before-staff=1&guest=1';
  await send('Page.navigate',{url:guestResizeUrl});
  await eventually("document.querySelector('td[data-col-key=specificProgress]')!==null",
    'V3 guest table must remain viewable');
  const guestBefore=await widthSnapshot();
  const storedBefore=await evaluate("localStorage.getItem('hdnd.qa.group-labels-synthetic')");
  const noGuestResize=await evaluate(`(()=>{
    const heading=document.querySelector('th[data-column-key=specificProgress]');
    const sort=heading?.querySelector('.column-sort-button');
    if(!heading||sort||heading.hasAttribute('aria-sort')||heading.querySelector('.column-resizer')||
      document.querySelector('.source-column-visibility,.compact-columns-menu'))
      return false;
    return true;
  })()`);
  if(!noGuestResize)throw Error('Guest must not sort, resize or choose columns');
  const guestAfter=await widthSnapshot();
  if(JSON.stringify(guestBefore.widths)!==JSON.stringify(guestAfter.widths)||
    storedBefore!==await evaluate("localStorage.getItem('hdnd.qa.group-labels-synthetic')"))
    throw Error('V3 guest view changed physical widths or shared storage: '+JSON.stringify({guestBefore,guestAfter}));
  await send('Page.navigate',{url:guestResizeUrl});
  await eventually("document.querySelector('td[data-col-key=specificProgress]')!==null",
    'V3 guest remount missing');
  const guestReload=await widthSnapshot();
  if(JSON.stringify(guestReload.widths)!==JSON.stringify(guestBefore.widths)||
    await evaluate("!!document.querySelector('.column-resizer,.guest-compact-menu-bar,.compact-columns-menu')"))
    throw Error('V3 guest private column UI returned after reload: '+JSON.stringify({guestBefore,guestReload}));
  console.log('V3_GUEST_NO_SORT_RESIZE_OR_SHARED_WRITE_PASS',
    JSON.stringify({guestBefore,guestAfter,guestReload}));

  // L03 owns independent track widths: legacy source widths cannot resize it.
  const l03LegacyWidths=[];
  for(const sourceCap of [1470,1550,1600]){
    await send('Page.navigate',{url:'http://127.0.0.1:'+port+
      '/compact-qa/compact-qa.html?cap-party='+sourceCap});
    await eventually("document.querySelectorAll('.item-heading-row th').length===6",
      'L03 legacy width fixture did not mount');
    const before=await widthSnapshot();
    const l03Viewport=await evaluate("document.querySelector('.item-table-scroll')?.clientWidth");
    if(before.party<=0||Math.abs(before.total-l03Viewport)>1||
      (l03LegacyWidths.length&&JSON.stringify(before.widths)!==
        JSON.stringify(l03LegacyWidths[0].before.widths))||
      await evaluate("!!document.querySelector('th[data-column-key=partyLevel] .column-resizer')"))
      throw Error('L03 independent tracks changed with legacy source width: '+
        JSON.stringify({sourceCap,l03Viewport,before}));
    l03LegacyWidths.push({sourceCap,before,l03Viewport});
  }
  console.log('L03_LEGACY_SOURCE_WIDTH_INDEPENDENCE_PASS',JSON.stringify(l03LegacyWidths));

  // Keep the physical 1600px cap regression on an ordinarily resizable field.
  // L03 deliberately has no resize handle in the approved independent-rail UI.
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+
    '/compact-qa/compact-qa.html?cap-progress=1'});
  await eventually("!!document.querySelector('.item-table-scroll')",
    'Capped ordinary column fixture did not mount');
  // Dedicated wide synthetic viewport: a 1600px source column cannot stay
  // physically 1600px inside a normal 1362px responsive List, by design.
  // Expand only this QA container to test the real physical cap, without
  // weakening responsive fit on actual screens or changing persisted widths.
  await evaluate("(()=>{const main=document.querySelector('[data-qa=compact-real-itemlist] main');main.style.width='3000px';main.style.maxWidth='none';})()");
  await eventually("document.querySelector('td[data-col-key=specificProgress]')?.getBoundingClientRect().width===1600",
    '1600px ordinary column fixture did not fit after widening QA container');
  const capBefore=await widthSnapshot();
  const capWidth=s=>s.widths[s.keys.indexOf('specificProgress')];
  await evaluate("document.querySelector('th[data-column-key=specificProgress] .column-resizer').focus()");
  await realArrow('ArrowRight');
  const capRight=await widthSnapshot();
  assertSameTotal(capBefore,capRight,'1600 cap ArrowRight');
  if(capWidth(capRight)!==1600||JSON.stringify(capRight.widths)!==JSON.stringify(capBefore.widths))
    throw Error('Capped column transferred hidden pixels: '+JSON.stringify(capRight));
  await realArrow('ArrowLeft');
  await eventually("document.querySelector('td[data-col-key=specificProgress]')?.getBoundingClientRect().width===1590",
    'Capped ordinary column did not shrink');
  const capLeft=await widthSnapshot();
  assertSameTotal(capBefore,capLeft,'1600 cap ArrowLeft');
  if(capLeft.widths[capLeft.keys.indexOf('note')]!==capBefore.widths[capBefore.keys.indexOf('note')]+10||
    capLeft.party!==capBefore.party)
    throw Error('Cap shrink must grow adjacent note and preserve L03: '+JSON.stringify(capLeft));
  const capPoint=await evaluate(`(()=>{
    const el=document.querySelector('th[data-column-key=specificProgress] .column-resizer');
    el.scrollIntoView({block:'center',inline:'nearest'});
    const r=el.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};
  })()`);
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',...capPoint});
  await send('Input.dispatchMouseEvent',{type:'mousePressed',...capPoint,button:'left',clickCount:1});
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:capPoint.x+30,y:capPoint.y,button:'left'});
  await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:capPoint.x+30,y:capPoint.y,button:'left',clickCount:1});
  await eventually("document.querySelector('td[data-col-key=specificProgress]')?.getBoundingClientRect().width===1600",
    'Pointer drag did not clamp to physical cap');
  const capDrag=await widthSnapshot();
  assertSameTotal(capBefore,capDrag,'1600 cap pointer');
  if(JSON.stringify(capDrag.widths)!==JSON.stringify(capBefore.widths))
    throw Error('Pointer cap did not restore exact adjacent widths: '+JSON.stringify(capDrag));
  console.log('ORDINARY_COLUMN_1600_CAP_KEYBOARD_DRAG_PASS',JSON.stringify({capBefore,capRight,capLeft,capDrag}));


  // Lượt 018: real main-list cards and stable group titles, not report modal cards.
  await send('Emulation.setDeviceMetricsOverride',{width:1600,height:1000,deviceScaleFactor:1,mobile:false});
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+'/compact-qa/compact-qa.html?group-title=1&r05=1'});
  await eventually("document.querySelectorAll('.item-summary-grid [data-summary-card]').length===4",
    'Lượt 018: four summary cards missing from main list');
  const fourDesktop=await evaluate(`(()=>{
    const cards=[...document.querySelectorAll('.item-summary-grid > article')];
    const totalBounds=cards[0].getBoundingClientRect();
    const workflowBounds=cards.slice(1).map(c=>c.getBoundingClientRect());
    const summary=document.querySelector('.item-summary-grid').getBoundingClientRect();
    const table=document.querySelector('.item-table-scroll').getBoundingClientRect();
    const region=document.querySelector('.item-data-region').getBoundingClientRect();
    const headings=[...document.querySelectorAll('.item-heading-row th')].map(c=>c.textContent.trim());
    const total=Number(document.querySelector('[data-summary-card=total] .item-summary-total-count')?.textContent);
    const qppl=Number(document.querySelector('[data-summary-kind=qppl] strong')?.textContent);
    const hc=Number(document.querySelector('[data-summary-kind=hc] strong')?.textContent);
    const bc=Number(document.querySelector('[data-summary-kind=bc] strong')?.textContent);
    const kindButtons=[...document.querySelectorAll('button[data-summary-kind]')]
      .map(button=>button.getAttribute('data-summary-kind'));
    // This synthetic QA fixture has only classified NQ/BC; real unknown
    // source records remain included in total and are covered separately
    // by the L4 zero/unknown render and filter parity regression.
    const classified=qppl+hc+bc;
    const stages=['party','build','nq'].map(k=>{
      const card=document.querySelector('[data-summary-card='+k+']');
      const buckets=[...card.querySelectorAll('.item-summary-bucket')];
      const tops=buckets.map(button=>Math.round(button.getBoundingClientRect().top));
      const rows=[...new Set(tops)].map(top=>tops.filter(value=>value===top).length);
      const labelsFit=buckets.every(button=>{
        const label=button.querySelector('span');
        const range=document.createRange();range.selectNodeContents(label);
        const text=range.getBoundingClientRect(),frame=button.getBoundingClientRect();
        return text.left>=frame.left+1&&text.right<=frame.right-1;
      });
      const heading=card.querySelector('.item-summary-card-head');
      const fraction=heading.querySelector('.item-summary-fraction');
      const progress=card.querySelector('[role=progressbar]');
      const fractionMatch=fraction?.textContent.trim().match(/^hoàn thành ([0-9]+)[/]([0-9]+) nội dung$/);
      const expectedTone=fractionMatch?(Number(fractionMatch[2])===0?'empty':
        Number(fractionMatch[1])/Number(fractionMatch[2])>=.9?'high':'low'):null;
      const fill=progress.firstElementChild;
      const progressPercent=Number(progress.getAttribute('aria-valuenow'));
      const bounds=progress.getBoundingClientRect();
      return {key:k,status:buckets.length,rows,labelsFit,
        fraction:fraction?.textContent,percent:progressPercent,
        fractionOk:!!fractionMatch&&card.dataset.completionTone===expectedTone&&
          !card.querySelector('.item-summary-percent')&&
          progress.getAttribute('aria-valuetext')?.includes(fractionMatch[1]+'/'+fractionMatch[2]),
        barOk:Math.abs(fill.getBoundingClientRect().width-bounds.width*progressPercent/100)<=1,
        headTop:heading.getBoundingClientRect().top,barTop:bounds.top,
        bucketTop:buckets[0].getBoundingClientRect().top,
        bucketHeights:buckets.map(button=>button.getBoundingClientRect().height),
        height:card.getBoundingClientRect().height,width:card.getBoundingClientRect().width};
    });
    // Owner: compact total is centered ABOVE the three-workflow row.
    return {ok:cards.length===4&&totalBounds.width>0&&totalBounds.width<summary.width*.75&&
      Math.abs(totalBounds.left+totalBounds.width/2-summary.left-summary.width/2)<2&&
      cards[0].scrollWidth<=cards[0].clientWidth+1&&
      totalBounds.bottom<workflowBounds[0].top&&workflowBounds.every(r=>
        Math.abs(r.top-workflowBounds[0].top)<2)&&
      // New owner reference: equally sized cards and aligned content rows.
      workflowBounds.every(r=>Math.abs(r.width-workflowBounds[0].width)<2&&
        Math.abs(r.height-workflowBounds[0].height)<2)&&
      stages.every((stage,index)=>JSON.stringify(stage.rows)===
        JSON.stringify(index===2?[3]:[4])&&stage.labelsFit&&stage.fractionOk&&stage.barOk)&&
      stages.every(s=>Math.abs(s.barTop-stages[0].barTop)<2&&
        Math.abs(s.bucketTop-stages[0].bucketTop)<2)&&
      summary.bottom<table.top&&Math.abs(summary.width-region.width)<2&&
      headings.some(x=>x.includes('Hồ sơ tùy chỉnh'))&&
      headings.some(x=>x.includes('Ba khâu tùy chỉnh'))&&
      headings.some(x=>x.includes('Nhóm phụ trách tùy chỉnh'))&&
      kindButtons.join(',')==='qppl,hc,bc'&&total===classified&&
      stages.map(x=>x.status).join(',')==='4,4,3',
      total,qppl,hc,bc,classified,kindButtons,regionWidth:region.width,summaryWidth:summary.width,
      summaryBottom:summary.bottom,tableTop:table.top,headings,stages};
  })()`);
  if(!fourDesktop.ok)throw Error('Equal workflow cards/heading/progress desktop geometry: '+JSON.stringify(fourDesktop));
  console.log('THREE_PROGRESS_CARDS_LAYOUT_PASS '+JSON.stringify(fourDesktop.stages));
  const fourDesktopShot=await send('Page.captureScreenshot',{format:'png'});
  writeFileSync('hophdnd-l018-four-cards-desktop.png',Buffer.from(fourDesktopShot.data,'base64'));
  const pr95List=await evaluate(`(()=>{
    const text=document.body.textContent??'';
    return {presets:!!document.querySelector('.list-view-tools'),
      personalName:text.includes('Mẫu hiển thị cá nhân')||text.includes('Tên mẫu mới')||
        text.includes('Lưu mẫu mới'),
      specialistToggle:text.includes('Chọn chuyên viên toàn cơ quan'),
      toolbar:!!document.querySelector('.list-filter-toolbar input[aria-label="Tìm kiếm không dấu"]'),
      legacyFilterRow:!!document.querySelector('.item-column-filter-row'),
      summaryCards:document.querySelectorAll('[data-summary-card]').length};
  })()`);
  if(pr95List.presets||pr95List.personalName||pr95List.specialistToggle||
    pr95List.summaryCards!==4||!pr95List.toolbar||pr95List.legacyFilterRow)
    throw Error('PR95 V2 compact toolbar/personal UI regression '+JSON.stringify(pr95List));
  const pr95ListShot=await send('Page.captureScreenshot',{format:'png'});
  writeFileSync('hophdnd-pr95-list-compact-synthetic.png',Buffer.from(pr95ListShot.data,'base64'));
  console.log('PR95_REMOVED_PERSONAL_PRESETS_RETAINED_COLUMN_FILTERS_PASS',JSON.stringify(pr95List));
  // Clickable summary counts use live normalized report conditions. Counts
  // retain column-filter context so another quick condition remains selectable.
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+'/compact-qa/compact-qa.html?group-title=1'});
  await eventually("document.querySelectorAll('button.item-summary-bucket').length===11",
    'Summary quick-filter buttons missing');
  const summaryRows=()=>evaluate("document.querySelectorAll('.item-data-table tbody tr.color-row').length");
  const originalSummaryRows=await summaryRows();
  await evaluate("document.querySelector('[data-summary-report=party][data-summary-stage=next]').click()");
  await eventually("document.querySelectorAll('.item-data-table tbody tr.color-row').length===2",
    'Party next must filter both post-VP records, not only one literal status');
  // V4 L1: the 7-row synthetic SOURCE still contains the historic alias,
  // but the filtered grouped VIEW must show canonical labels. Keep the exact
  // two selected row IDs/counts, never migrate the source to satisfy this check.
  const v4NextVisible=await evaluate(`[...document.querySelectorAll('.item-data-table tbody tr.color-row td[data-col-key=partyLevel]')]
    .map(x=>x.textContent)`);
  if(!v4NextVisible.some(x=>x.includes('UB đã gửi ĐU'))||
      !v4NextVisible.some(x=>x.includes('ĐU đã gửi TU, chưa họp'))||
      v4NextVisible.some(x=>x.includes('ĐU gửi TU, chưa họp')))
    throw Error('Next bucket must preserve distinct source member IDs and show Excel labels: '+JSON.stringify(v4NextVisible));
  console.log('UI_V4_L1_NEXT_BUCKET_CANONICAL_DISPLAY_IDS_PRESERVED_PASS',JSON.stringify(v4NextVisible));

  const quickSummary=await evaluate(`({
    selected:document.querySelectorAll('.item-summary-bucket[aria-pressed=true]').length,
    total:Number(document.querySelector('.item-summary-total-count').textContent),
    result:document.querySelector('.list-active-filter-results')?.textContent,
    selectedSummary:document.querySelector('.list-active-filters [data-active-filter-id=summary]')?.textContent,
    totalLabelBeforeCount:document.querySelector('.item-summary-total-lead h3').getBoundingClientRect().right<=
      document.querySelector('.item-summary-total-count').getBoundingClientRect().left,
    bucketHeights:[...document.querySelectorAll('.item-summary-bucket')].map(button=>button.getBoundingClientRect().height),
    bucketContentsFit:[...document.querySelectorAll('.item-summary-bucket')].every(button=>{
      const frame=button.getBoundingClientRect();
      return [...button.querySelectorAll('span,strong')].every(part=>{
        const range=document.createRange();range.selectNodeContents(part);
        const text=range.getBoundingClientRect();
        return text.left>=frame.left+1&&text.right<=frame.right-1&&
          text.top>=frame.top+1&&text.bottom<=frame.bottom-1;
      });
    })
  })`);
  // Seven active-summary rows, eight source rows: the unified active bar counts
  // all source rows before filters, unlike the historical B00 active-only card.
  // The 30/11 desktop reference intentionally increases the status tile
  // minimum from 44px to 74px. Verify all eleven real tiles, content fit and
  // no geometry jump when the selection outline/check appears; keep exact
  // filtering/count/order assertions and the separate compact mobile limit.
  const originalBucketHeights=fourDesktop.stages.flatMap(stage=>stage.bucketHeights);
  const selectedGeometry=quickSummary.bucketHeights.length===11&&
    quickSummary.bucketHeights.every((height,index)=>height>=73.5&&height<=90&&
      Math.abs(height-originalBucketHeights[index])<=1)&&quickSummary.bucketContentsFit;
  if(quickSummary.selected!==1||quickSummary.total!==7||quickSummary.result.replace(/\s/g,'')!=='2/8'||
      quickSummary.selectedSummary!=='Bước tiếp theo'||
      !quickSummary.totalLabelBeforeCount||!selectedGeometry)
    throw Error('Summary compact/order/selected-state regression: '+JSON.stringify(quickSummary));
  console.log('THREE_PROGRESS_CARDS_SELECTED_GEOMETRY_PASS '+JSON.stringify(quickSummary.bucketHeights));
  // Public PR QA: record the actual SELECTED filter on the synthetic 7-row
  // fixture. Mobile labels may occupy two lines in the 30/11 design.
  const selectedDesktopShot=await send('Page.captureScreenshot',{format:'png'});
  writeFileSync('hophdnd-summary-filter-selected-desktop.png',
    Buffer.from(selectedDesktopShot.data,'base64'));
  await send('Emulation.setDeviceMetricsOverride',
    {width:390,height:844,deviceScaleFactor:1,mobile:false});
  const selectedMobile=await evaluate(`(()=>{
    const grid=document.querySelector('.item-summary-grid');
    const buttons=[...grid.querySelectorAll('.item-summary-bucket')];
    const labels=buttons.map(b=>b.querySelector('span'));
    // V6 L4: selected stage lives in the single filter bar outside the cards.
    const active=document.querySelector('.list-active-filters [data-active-filter-id=summary]');
    return {width:window.innerWidth,
      cardOverflow:grid.scrollWidth>grid.clientWidth+1,
      labelOverflow:labels.some(l=>l.scrollWidth>l.clientWidth+1),
      labelTooTall:labels.some(l=>l.getBoundingClientRect().height>
        parseFloat(getComputedStyle(l).lineHeight)*2.05),
      textFits:buttons.every(button=>{
        const frame=button.getBoundingClientRect();
        return [...button.querySelectorAll('span,strong')].every(part=>{
          const range=document.createRange();range.selectNodeContents(part);
          const text=range.getBoundingClientRect();
          return text.left>=frame.left-.5&&text.right<=frame.right+.5&&
            text.top>=frame.top-.5&&text.bottom<=frame.bottom+.5;
        });
      }),
      maxButtonHeight:Math.max(...buttons.map(b=>b.getBoundingClientRect().height)),
      selected:buttons.filter(b=>b.getAttribute('aria-pressed')==='true').length,
      active:!!active,clear:!!active?.querySelector('button')
    };
  })()`);
  if(selectedMobile.width!==390||selectedMobile.cardOverflow||
      selectedMobile.labelOverflow||selectedMobile.labelTooTall||!selectedMobile.textFits||
      selectedMobile.maxButtonHeight>72||selectedMobile.selected!==1||
      !selectedMobile.active||!selectedMobile.clear)
    throw Error('Mobile summary quick-filter layout regression: '+JSON.stringify(selectedMobile));
  const selectedMobileShot=await send('Page.captureScreenshot',{format:'png'});
  writeFileSync('hophdnd-summary-filter-selected-mobile-390.png',
    Buffer.from(selectedMobileShot.data,'base64'));
  await send('Emulation.setDeviceMetricsOverride',
    {width:1600,height:1000,deviceScaleFactor:1,mobile:false});
  console.log('SUMMARY_SELECTED_DESKTOP_MOBILE_SCREENSHOTS_PASS',JSON.stringify(selectedMobile));
  await evaluate("document.querySelector('[data-summary-report=nq][data-summary-stage=source]').click()");
  await eventually("document.querySelectorAll('.item-data-table tbody tr.color-row').length===3",
    'Choosing a new summary condition must replace the previous quick condition');
  await evaluate("document.querySelector('[data-summary-report=nq][data-summary-stage=source]').click()");
  await eventually("document.querySelectorAll('.item-data-table tbody tr.color-row').length==="+originalSummaryRows,
    'Second click did not clear summary filter');
  await evaluate("document.querySelector('[data-summary-report=build][data-summary-stage=completed]').click()");
  await eventually("document.querySelectorAll('.item-data-table tbody tr.color-row').length===0&&!!document.querySelector('.item-data-table td.empty')",
    'Zero-count summary condition must show an empty list');
  await evaluate("document.querySelector('.list-active-filters [data-active-filter-id=summary] button').click()");
  await eventually("document.querySelectorAll('.item-data-table tbody tr.color-row').length==="+originalSummaryRows,
    'Clear summary filter failed');
  await evaluate("document.querySelector('[data-summary-report=party][data-summary-stage=source]').focus()");
  await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
  await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
  await eventually("document.querySelector('[data-summary-report=party][data-summary-stage=source]').getAttribute('aria-pressed')==='true'",
    'Summary keyboard activation failed');
  // Native button also supports Space. Toggling it off must remove the badge
  // without removing any column filter; reselect for the next combined case.
  await send('Input.dispatchKeyEvent',{type:'keyDown',key:' ',code:'Space',windowsVirtualKeyCode:32});
  await send('Input.dispatchKeyEvent',{type:'keyUp',key:' ',code:'Space',windowsVirtualKeyCode:32});
  await eventually("!document.querySelector('.list-active-filters [data-active-filter-id=summary]')",
    'Space must deactivate the selected summary button');
  await send('Input.dispatchKeyEvent',{type:'keyDown',key:' ',code:'Space',windowsVirtualKeyCode:32});
  await send('Input.dispatchKeyEvent',{type:'keyUp',key:' ',code:'Space',windowsVirtualKeyCode:32});
  await eventually("!!document.querySelector('.list-active-filters [data-active-filter-id=summary]')",
    'Space must reactivate the selected summary button');
  console.log('SUMMARY_QUICK_FILTER_TOGGLE_SWITCH_ZERO_KEYBOARD_PASS',JSON.stringify(quickSummary));

  // Column filters intersect the quick condition; clearing the quick filter
  // must preserve the existing column filter and summary base counts.
  const inputFocus=await evaluate(`(()=>{
    const el=document.querySelector('input[aria-label="Tìm kiếm không dấu"]');
    if(!el)return false;el.focus();return document.activeElement===el;
  })()`);
  if(!inputFocus)throw Error('Lượt 018 ID filter missing');
  await send('Input.insertText',{text:'NQ01'});
  await eventually("document.querySelectorAll('.item-data-table tbody tr.color-row').length===1&&document.querySelector('input[aria-label=\"Tìm kiếm không dấu\"]')?.value==='NQ01'",
    'Search must intersect the selected summary condition before clearing');
  await evaluate("document.querySelector('.list-active-filters [data-active-filter-id=summary] button').click()");
  await eventually(`!document.querySelector('.list-active-filters [data-active-filter-id=summary]')&&document.querySelector('input[aria-label="Tìm kiếm không dấu"]')?.value==='NQ01'`,
    'Clearing summary condition must preserve the ID column filter');
  const filteredSummary=await evaluate(`(()=>{
    const cards=[...document.querySelectorAll('.item-summary-grid [data-summary-card]')];
    const total=Number(cards[0].querySelector('.item-summary-total-count').textContent);
    const rows=document.querySelectorAll('.item-data-table tbody tr.color-row').length;
    return {total,rows};
  })()`);
  if(filteredSummary.total!==7||filteredSummary.rows!==1)
    throw Error('Source summary must stay at 7 while filtered list contains one row: '+JSON.stringify(filteredSummary));
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+'/compact-qa/compact-qa.html?group-title=1&popup=1'});
  await eventually("document.querySelector('.report-detail-grid .compact-stages')!==null",
    'Lượt 018 popup group missing');
  const popupHeadings=await evaluate(`[...document.querySelectorAll('.report-grid-heading-row th')].map(c=>c.textContent.trim())`);
  if(!popupHeadings.some(x=>x.includes('Hồ sơ tùy chỉnh'))||
      !popupHeadings.some(x=>x.includes('Ba khâu tùy chỉnh'))||
      (await evaluate("document.querySelector('.item-summary-grid')!==null")))
    throw Error('Lượt 018 popup title fallback or unexpected KPI cards: '+JSON.stringify(popupHeadings));
  const popupShot=await send('Page.captureScreenshot',{format:'png'});
  writeFileSync('hophdnd-l018-group-titles-popup.png',Buffer.from(popupShot.data,'base64'));

  await send('Emulation.setDeviceMetricsOverride',{width:390,height:850,deviceScaleFactor:1,mobile:false});
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+'/compact-qa/compact-qa.html?group-title=1&r05=1'});
  await eventually("document.querySelectorAll('.item-summary-grid [data-summary-card]').length===4",
    'Lượt 018 mobile cards missing');
  const fourMobile=await evaluate(`(()=>{
    const cards=[...document.querySelectorAll('.item-summary-grid > article')];
    const bounds=cards.map(x=>x.getBoundingClientRect());
    const s=document.querySelector('.item-summary-grid').getBoundingClientRect();
    const table=document.querySelector('.item-table-scroll').getBoundingClientRect();
    return {ok:bounds.length===4&&bounds.every((r,i)=>r.width<=s.width+2&&
      r.left>=s.left-1&&(i===0||r.top>=bounds[i-1].bottom-1))&&
      bounds[3].bottom<table.top&&document.scrollingElement.scrollWidth<=innerWidth+4,
      widths:bounds.map(r=>r.width),tops:bounds.map(r=>r.top),
      bottom:bounds.at(-1).bottom,tableTop:table.top,body:document.scrollingElement.scrollWidth,viewport:innerWidth};
  })()`);
  if(!fourMobile.ok)throw Error('Lượt 018 mobile stacked cards overflow: '+JSON.stringify(fourMobile));
  const l018MobileShot=await send('Page.captureScreenshot',{format:'png'});
  writeFileSync('hophdnd-l018-four-cards-mobile.png',Buffer.from(l018MobileShot.data,'base64'));
  console.log('L018_GROUP_LABELS_AND_FOUR_CARDS_PASS',JSON.stringify({fourDesktop,filteredSummary,popupHeadings,fourMobile}));
  await send('Emulation.setDeviceMetricsOverride',{width:1600,height:1000,deviceScaleFactor:1,mobile:false});


  // R12: an admin must see a DIRECT header-rename entry in the normal
  // list, not only a collapsed subpanel several screens into customization.
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+'/compact-qa/compact-qa.html'});
  await eventually("!!document.querySelector('.inline-g01-mode-toggle:not(:disabled)')",
    'R12 List layout editor entry missing');
  await evaluate("document.querySelector('.inline-g01-mode-toggle').click()");
  await evaluate("document.querySelector('.compact-columns-menu').open=true");
  await eventually("!!document.querySelector('[data-group-label-edit=partyTogether]:not(:disabled)')",
    'R12 group rename pencil missing from column options');
  const groupPencils=await evaluate("[...document.querySelectorAll('.compact-columns-options-floating [data-group-label-edit]')].map(b=>b.dataset.groupLabelEdit)");
  if(groupPencils.length!==5||new Set(groupPencils).size!==5)throw Error('Expected one rename pencil per group: '+JSON.stringify(groupPencils));
  await evaluate("document.querySelector('[data-group-label-edit=partyTogether]').click()");
  await eventually("!document.querySelector('.compact-columns-options-floating')",
    'Column options should close when the targeted name editor opens');
  // A native dialog mounts its form before React's showModal() effect runs.
  // Focus must wait for the dialog's real open state; closed dialogs are inert.
  await eventually("!!document.querySelector('dialog.modal[open] .group-label-quick-editor input[aria-label=\\\"Đổi tên cột gộp partyTogether\\\"]')",
    'R12 header rename dialog not yet open');
  if(await evaluate("document.querySelectorAll('.group-label-quick-editor input[type=text]').length!==1"))
    throw Error('Rename pencil must open exactly one group title field');
  const quickNameFocus=await evaluate(`(()=>{
    const input=document.querySelector('.group-label-quick-editor input[aria-label="Đổi tên cột gộp partyTogether"]');
    input?.focus();return document.activeElement===input;
  })()`);
  if(!quickNameFocus)throw Error('R12 header title editor focus missing');
  await send('Input.insertText',{text:'Tiến độ công việc 3 bước'});
  await eventually("document.querySelector('.group-label-quick-editor input[aria-label=\\\"Đổi tên cột gộp partyTogether\\\"]')?.value==='Tiến độ công việc 3 bước'",
    'R12 header rename input lost controlled state');
  await evaluate("document.querySelector('.group-label-quick-editor button[type=submit]').click()");
  await eventually("document.querySelector('th[data-column-key=partyLevel] .column-heading-label')?.textContent.trim()==='Tiến độ công việc 3 bước'",
    'R12 group title draft did not update live preview');
  await eventually("!!document.querySelector('.inline-layout-save:not(:disabled)')",
    'R12 group title draft did not request explicit save');
  await evaluate("document.querySelector('.inline-layout-save').click()");
  await eventually("!document.querySelector('.inline-layout-savebar')",
    'R12 grouped title Save did not exit layout-edit mode');
  const quickRename=await evaluate(`({
    heading:document.querySelector('th[data-column-key=partyLevel] .column-heading-label')?.textContent.trim(),
    modalOpen:!!document.querySelector('.group-label-quick-editor'),
    originalSourceField:!!document.querySelector('td[data-col-key=progressBuild]')
  })`);
  if(quickRename.modalOpen)throw Error('R12 save did not close rename popup');
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+'/compact-qa/compact-qa.html?guest=1'});
  await eventually("!!document.querySelector('.item-data-table')",
    'R12 guest table failed to load');
  if(await evaluate("!!document.querySelector('.guest-compact-menu-bar,.compact-columns-menu')"))
    throw Error('R12 guest personal column menu unexpectedly present');
  if(await evaluate("!!document.querySelector('.group-label-pencil,.group-label-shortcut')"))
    throw Error('R12 guest received admin-only group-title edit control');
  console.log('R12_MAIN_LIST_GROUP_RENAME_SHORTCUT_PASS',JSON.stringify(quickRename));

  // Real administrator UI: type, cancel, save with the existing layout
  // persistence callback, remount from the saved synthetic snapshot and reset.
  await evaluate("localStorage.removeItem('hdnd.qa.group-labels-synthetic')");
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+'/compact-qa/compact-qa.html?layout-admin=1'});
  // The dedicated editor opens with the roster visible and secondary settings folded.
  await eventually("document.querySelector('.column-manager-advanced-toggle')?.getAttribute('aria-expanded')==='true' && document.querySelector('.column-manager-grid')?.getBoundingClientRect().height>0 && document.querySelector('.column-save-button')?.disabled && document.querySelector('.group-label-editor')?.open===false",
    'Column manager should open with a visible roster and no pending save');
  await evaluate("document.querySelector('.column-manager-advanced-toggle').click()");
  await eventually("document.querySelector('.column-manager-advanced-toggle')?.getAttribute('aria-expanded')==='false' && !document.querySelector('.column-manager-savebar') && document.querySelector('.column-manager-body')?.getBoundingClientRect().height===0",
    'The clean collapsed column manager should only show its heading');
  await evaluate("document.querySelector('.column-manager-advanced-toggle').click()");
  await eventually("document.querySelector('.column-manager-advanced-toggle')?.getAttribute('aria-expanded')==='true' && document.querySelector('.column-manager-advanced')?.hidden===false",
    'Lượt 018 advanced column manager failed to expand');
  await eventually("document.querySelector('.group-label-editor summary')!==null",
    'Lượt 018 admin group-name panel missing');
  await evaluate("document.querySelector('.group-label-editor').open=true");
  const adminNameFocus=await evaluate(`(()=>{
    const el=document.querySelector('input[aria-label="Tên nhóm gộp partyTogether"]');
    if(!el)return false;el.focus();return document.activeElement===el;
  })()`);
  if(!adminNameFocus)throw Error('Lượt 018 admin title input not editable');
  await send('Input.insertText',{text:'Tên khâu do quản trị đặt'});
  await eventually("document.querySelector('input[aria-label=\"Tên nhóm gộp partyTogether\"]')?.value==='Tên khâu do quản trị đặt'",
    'Lượt 018 group-title input lost draft');
  await evaluate("document.querySelectorAll('.group-label-editor-row')[1]?.querySelector('button')?.click()");
  await eventually("document.querySelectorAll('.group-label-editor input')[1]?.value===''",
    'Lượt 018 Cancel did not restore last saved group name');
  const cancelled=await evaluate(`document.querySelector('input[aria-label="Tên nhóm gộp partyTogether"]')?.value`);
  if(cancelled!=='')throw Error('Lượt 018 Hủy did not restore saved blank name '+cancelled);
  await evaluate("document.querySelectorAll('.group-label-editor input')[1]?.focus()");
  await send('Input.insertText',{text:'Tên ba khâu sau lưu'});
  await eventually("document.querySelector('.column-save-button:not(:disabled)')!==null",
    'Lượt 018 shared Save not enabled after title edit');
  await evaluate("document.querySelector('.column-manager-advanced-toggle').click()");
  await eventually("document.querySelector('.column-manager-advanced')?.hidden && document.querySelector('.column-save-button:not(:disabled)')?.getBoundingClientRect().height>0",
    'Collapsing with a draft should keep Save available');
  await evaluate("document.querySelector('.column-save-button').click()");
  await eventually("!!JSON.parse(localStorage.getItem('hdnd.qa.group-labels-synthetic')||'{}').groupLabels?.partyTogether",
    'Lượt 018 synthetic CAS save did not persist group title');
  await eventually("!document.querySelector('.column-manager-savebar') && document.querySelector('.column-save-success')?.textContent.includes('Đã lưu')",
    'Saving a collapsed draft should hide the save bar and confirm the save');
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+'/compact-qa/compact-qa.html?use-saved-layout=1'});
  await eventually("[...document.querySelectorAll('.item-heading-row th')].some(c=>c.textContent.includes('Tên ba khâu sau lưu'))",
    'Lượt 018 shared group-title reload not shown');
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+'/compact-qa/compact-qa.html?use-saved-layout=1&popup=1'});
  await eventually("[...document.querySelectorAll('.report-grid-heading-row th')].some(c=>c.textContent.includes('Tên ba khâu sau lưu'))",
    'Lượt 018 popup did not inherit saved shared group title');
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+'/compact-qa/compact-qa.html?layout-admin=1'});
  await eventually("document.querySelector('.column-manager-advanced')?.hidden===false",
    'Lượt 018 reloaded advanced manager should open by default');
  await eventually("document.querySelector('.group-label-editor summary')!==null",
    'Lượt 018 admin group-title reload missing');
  await evaluate("document.querySelector('.group-label-editor').open=true");
  await evaluate(`(()=>{
    const row=document.querySelector('input[aria-label="Tên nhóm gộp partyTogether"]').closest('.group-label-editor-row');
    [...row.querySelectorAll('button')].find(b=>b.textContent.includes('Khôi phục tên mặc định')).click();
  })()`);
  await eventually("document.querySelector('.column-save-button:not(:disabled)')!==null",
    'Lượt 018 default-title reset not detected as change');
  await evaluate("document.querySelector('.column-save-button').click()");
  await eventually("JSON.parse(localStorage.getItem('hdnd.qa.group-labels-synthetic')||'{}').groupLabels?.partyTogether===undefined",
    'Lượt 018 reset did not remove only the group override');
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+'/compact-qa/compact-qa.html?use-saved-layout=1'});
  await eventually("[...document.querySelectorAll('.item-heading-row th')].some(c=>c.textContent.includes('Tiến độ 3 khâu'))",
    'Lượt 018 default title failed after reset/reload');
  await evaluate("localStorage.removeItem('hdnd.qa.group-labels-synthetic')");
  console.log('L018_GROUP_TITLE_ADMIN_SAVE_CANCEL_RELOAD_RESET_PASS');

  // G00: the advanced screen has no second data table, and the one real List
  // requires an explicit Save/Cancel for a layout change (no silent CAS).
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+'/compact-qa/compact-qa.html?layout-admin=1'});
  await eventually("document.querySelector('.column-manager-advanced-toggle')!==null",
    'G00 advanced field configuration missing');
  if(await evaluate("!!document.querySelector('.item-data-table,.item-data-region')"))
    throw Error('G00 duplicate large data table still exists in advanced settings');
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+'/compact-qa/compact-qa.html?edit=1'});
  await eventually("document.querySelector('.item-data-table')!==null",
    'G00 ordinary data table missing');
  await evaluate("document.querySelector('.inline-g01-mode-toggle').click()");
  await eventually("!!document.querySelector('.inline-layout-savebar')",
    'G00 no Save/Cancel bar in ordinary List');
  const singleTable=await evaluate(`(()=>({
    tableCount:document.querySelectorAll('.item-data-table').length,
    advanced:!!document.querySelector('.column-manager'),
    hasSave:!!document.querySelector('.inline-layout-save'),
    hasCancel:!!document.querySelector('.inline-layout-cancel'),
    initiallyClean:document.querySelector('.inline-layout-save')?.disabled
  }))()`);
  if(singleTable.tableCount!==1||singleTable.advanced||!singleTable.hasSave||
     !singleTable.hasCancel||!singleTable.initiallyClean)
    throw Error('G00 single-table edit mode invalid: '+JSON.stringify(singleTable));
  await evaluate("document.querySelector('th[data-column-key=content] .inline-g01-column-direct-hide').click()");
  await eventually("!document.querySelector('th[data-column-key=content]')",
    'One click on the eye must hide the column immediately');
  if(await evaluate("!!document.querySelector('.inline-g01-column-menu')"))
    throw Error('Eye unexpectedly opened an intermediate menu');
  await eventually("!!document.querySelector('.inline-layout-save:not(:disabled)')",
    'G00 hiding a column did not mark layout as a draft');
  if(await evaluate("!!document.querySelector('th[data-column-key=content]')"))
    throw Error('G00 draft hide did not update the only List table');
  await evaluate("document.querySelector('.inline-layout-cancel').click()");
  await eventually("!!document.querySelector('th[data-column-key=content]') && !document.querySelector('.inline-layout-savebar')",
    'G00 Cancel did not restore the saved column layout');
  console.log('G00_SINGLE_TABLE_ADVANCED_NO_DUPLICATE_SAVE_CANCEL_PASS',JSON.stringify(singleTable));



  // Codex Lượt 020 R06/P1: this fixture MUST carry the actual App.tsx
  // wide-table-page + list-fit-page shell, not just a standalone ItemList.
  // Verify document scrolling to an actual data row and internal table scroll,
  // not merely grid stacking or horizontal body overflow.
  const r06Screens=[];
  for(const {width,height,mode} of [
    {width:390,height:844,mode:'mobile'},
    {width:768,height:750,mode:'tablet'},
    {width:1280,height:800,mode:'laptop'},
    {width:1280,height:600,mode:'short-desktop'}
  ]){
    await send('Emulation.setDeviceMetricsOverride',
      {width,height,deviceScaleFactor:1,mobile:false});
    await send('Page.navigate',{url:'http://127.0.0.1:'+port+
      '/compact-qa/compact-qa.html?app-shell=1&r05=1'});
    await eventually("document.querySelector('.app-shell.wide-table-page.list-fit-page .item-data-table tbody tr')!==null",
      'R06 real App shell fixture missing '+mode);
    const before=await evaluate(`(()=>{
      const root=document.querySelector('.app-shell'),grid=document.querySelector('.item-summary-grid');
      const table=document.querySelector('.item-table-scroll'),body=document.scrollingElement;
      const row=document.querySelector('.item-data-table tbody tr:first-child');
      const card=grid.getBoundingClientRect(),tb=table.getBoundingClientRect();
      return {shell:root.className,viewport:innerHeight,bodyHeight:body.scrollHeight,
        bodyClient:body.clientHeight,bodyOverflow:getComputedStyle(root).overflowY,
        cardsHeight:card.height,cardsBottom:card.bottom,tableTop:tb.top,tableHeight:tb.height,
        scrollMode:getComputedStyle(table).overflowY,
        firstRow:row.getBoundingClientRect().top,bodyWidth:body.scrollWidth,screenWidth:innerWidth};
    })()`);
    // R06 follow-up: CSS for wide-table-page is more specific than the old
    // list-fit rule; assert the 48dvh cap is really applied on each breakpoint.
    const intendedHeight=Math.min(520,Math.max(260,height*0.48));
    if(Math.abs(before.tableHeight-intendedHeight)>5)
      throw Error('R06 responsive table-height override lost CSS specificity at '+
        mode+': '+JSON.stringify({actual:before.tableHeight,intendedHeight}));
    if(!before.shell.includes('wide-table-page')||!before.shell.includes('list-fit-page')||
      before.tableHeight<260||before.bodyHeight<=height+20||
      before.bodyWidth>width+5||before.scrollMode!=='auto')
      throw Error('R06 P1: real list-fit App still clips table at '+mode+': '+JSON.stringify(before));
    if(mode==='mobile'){
      const shot=await send('Page.captureScreenshot',{format:'png'});
      writeFileSync('hophdnd-r06-mobile-app-shell-top.png',Buffer.from(shot.data,'base64'));
    }
    const scrolled=await evaluate(`(()=>{
      const table=document.querySelector('.item-table-scroll');
      // This is an actual user-reachable document scroll, not a DOM transform.
      table.scrollIntoView({block:'start'});
      const row=document.querySelector('.item-data-table tbody tr:first-child');
      const filter=document.querySelector('.list-filter-toolbar');
      const tableRect=table.getBoundingClientRect();
      const rowRect=row.getBoundingClientRect();
      const filterRect=filter.getBoundingClientRect();
      return {documentY:document.scrollingElement.scrollTop,tableTop:tableRect.top,
        tableBottom:tableRect.bottom,rowTop:rowRect.top,rowBottom:rowRect.bottom,
        filterTop:filterRect.top,filterBottom:filterRect.bottom,
        rowVisible:rowRect.bottom>Math.max(0,tableRect.top)&&
          rowRect.top<Math.min(innerHeight,tableRect.bottom),
        tableHeight:tableRect.height};
    })()`);
    if(scrolled.documentY<50||!scrolled.rowVisible||
      scrolled.tableTop>=height||scrolled.tableBottom<=0)
      throw Error('R06 P1: cannot scroll to live table row '+mode+': '+JSON.stringify({before,scrolled}));
    const internal=await evaluate(`(()=>{
      const table=document.querySelector('.item-table-scroll');
      const start=table.scrollTop;table.scrollTop+=180;
      const heading=document.querySelector('.item-data-table .item-heading-row');
      const filter=document.querySelector('.list-filter-toolbar');
      const viewport=table.getBoundingClientRect();
      return {start,end:table.scrollTop,scrollHeight:table.scrollHeight,
        clientHeight:table.clientHeight,headingTop:heading.getBoundingClientRect().top,
        filterTop:filter.getBoundingClientRect().top,viewportTop:viewport.top,
        filterBottom:filter.getBoundingClientRect().bottom};
    })()`);
    if(internal.end<=internal.start||internal.scrollHeight<=internal.clientHeight||
      !Number.isFinite(internal.headingTop)||!Number.isFinite(internal.filterTop))
      throw Error('R06 P1: sticky filter/internal table scroll regression '+mode+': '+JSON.stringify(internal));
    if(mode==='mobile'){
      const shot=await send('Page.captureScreenshot',{format:'png'});
      writeFileSync('hophdnd-r06-mobile-app-shell-table-reachable.png',Buffer.from(shot.data,'base64'));
    }
    r06Screens.push({mode,before,scrolled,internal});
  }
  // Desktop with sufficient space retains the original one-screen flex layout.
  await send('Emulation.setDeviceMetricsOverride',
    {width:1600,height:1000,deviceScaleFactor:1,mobile:false});
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+
    '/compact-qa/compact-qa.html?app-shell=1'});
  await eventually("document.querySelector('.app-shell.list-fit-page .item-data-table tbody tr')!==null",
    'R06 desktop App fixture missing');
  const r06Desktop=await evaluate(`(()=>{
    const shell=document.querySelector('.app-shell'),body=document.scrollingElement;
    const table=document.querySelector('.item-table-scroll').getBoundingClientRect();
    return {shell:getComputedStyle(shell).overflowY,body:body.scrollHeight,
      client:body.clientHeight,tableHeight:table.height,viewport:innerHeight};
  })()`);
  if(r06Desktop.body>r06Desktop.client+3||r06Desktop.tableHeight<250||
    r06Desktop.shell!=='hidden')
    throw Error('R06 desktop list-fit changed while enough room: '+JSON.stringify(r06Desktop));
  console.log('R06_APP_SHELL_MOBILE_TABLE_REACHABLE_PASS',JSON.stringify({r06Screens,r06Desktop}));


  // Exact live default-view CSS parity: the production List hides .card-header
  // when collapsed. Use a real pointer click, not menu.open=true or .click()
  // on a hidden DOM node. Verify both desktop widths and small screens.
  const productionColumnChecks=[];
  const pointerClick=async(selector)=>{
    const hit=await evaluate(`(()=>{
      const node=document.querySelector(${JSON.stringify(selector)});
      if(!node)return {ok:false,why:'missing'};
      node.scrollIntoView({block:'nearest',inline:'nearest'});
      const r=node.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;
      const at=document.elementFromPoint(x,y);
      return {ok:r.width>0&&r.height>0&&x>=0&&x<innerWidth&&y>=0&&y<innerHeight&&
        !!at&&(at===node||node.contains(at)),x,y,rect:{left:r.left,top:r.top,width:r.width,height:r.height}};
    })()`);
    if(!hit.ok)throw Error('Production visible pointer target failed '+selector+' '+JSON.stringify(hit));
    await send('Input.dispatchMouseEvent',{type:'mousePressed',x:hit.x,y:hit.y,button:'left',clickCount:1});
    await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:hit.x,y:hit.y,button:'left',clickCount:1});
    return hit.rect;
  };
  for(const [width,height] of [[1600,900],[1280,800],[390,844]]){
    await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
    await send('Page.navigate',{url:'http://127.0.0.1:'+port+
      '/compact-qa/compact-qa.html?app-shell=1&dense-chrome=1&production-chrome=1&review-staff=1'});
    await eventually("!!document.querySelector('.list-visual-parity .item-data-region[data-preview-options=closed] .admin-list-heading')",
      'Production default admin List did not mount');
    const defaultView=await evaluate(`(()=>{
      const region=document.querySelector('.item-data-region');
      const old=region.querySelector(':scope > .card-header');
      const button=region.querySelector('.admin-list-heading .compact-columns-menu > summary');
      return {ok:(!old||getComputedStyle(old).display==='none')&&!!button&&
        !region.querySelector('.admin-column-arrange-hint,.inline-g01-restore-columns,.source-column-visibility')&&
        button.getClientRects().length>0&&region.querySelectorAll('.compact-columns-menu').length===1&&
        !region.querySelector('.inline-layout-savebar'),oldHeader:old?getComputedStyle(old).display:null,
        title:button?.textContent?.trim()};
    })()`);
    if(!defaultView.ok)throw Error('PRODUCTION_COLUMN_OPTIONS_NOT_VISIBLE '+JSON.stringify({width,defaultView}));
    await verifyStaffRails('production-admin-'+width);
    const triggerRect=await pointerClick('.admin-list-heading .compact-columns-menu > summary');
    await eventually("!!document.querySelector('.compact-columns-options-floating')",
      'Production column popup did not open from visible button');
    const popup=await evaluate(`(()=>{
      const panel=document.querySelector('.compact-columns-options-floating'),r=panel.getBoundingClientRect();
      const names=[...panel.querySelectorAll('input[data-compact-choice=shortSpecialist],input[data-compact-choice=shortLeaders]')];
      return {ok:r.left>=0&&r.right<=innerWidth+.5&&r.top>=0&&r.bottom<=innerHeight+.5&&
        !!panel.querySelector('.column-options-checklist input[data-column-choice]')&&
        panel.textContent.includes('Gộp cột')&&names.length===2&&
        !!panel.querySelector('input[data-compact-choice=mergeTypeIntoContent]')&&
        !!panel.querySelector('input[data-compact-choice=mergeDepartmentIntoContent]')&&
        names.every(x=>!x.closest('details')&&x.getClientRects().length>0)&&
        !document.querySelector('.inline-layout-savebar'),rect:{left:r.left,top:r.top,width:r.width,height:r.height}};
    })()`);
    if(!popup.ok)throw Error('Production popup sections or geometry invalid '+JSON.stringify({width,popup}));
    if(width===1600){
      const shot=await send('Page.captureScreenshot',{format:'png'});
      writeFileSync('hophdnd-production-column-options-visible.png',Buffer.from(shot.data,'base64'));
      const typeToggle='.compact-columns-options-floating input[data-compact-choice=mergeTypeIntoContent]';
      const deptToggle='.compact-columns-options-floating input[data-compact-choice=mergeDepartmentIntoContent]';
      await pointerClick(typeToggle);
      await eventually("!!document.querySelector('th[data-column-key=type]') && !document.querySelector('th[data-column-key=department]')",'Type split not independent');
      await pointerClick(deptToggle);
      await eventually("!!document.querySelector('th[data-column-key=type]') && !!document.querySelector('th[data-column-key=department]')",'Both document fields should be separate');
      const headingSpace=await evaluate(`(['type','department'].map(key=>{
        const cell=document.querySelector('th[data-column-key='+key+']');
        const label=cell.querySelector('.column-heading-label');
        const content=cell.querySelector('.column-heading-content');
        const c=cell.getBoundingClientRect(),l=label.getBoundingClientRect();
        const css=getComputedStyle(content),style=getComputedStyle(label);
        const textNode=[...label.childNodes].find(n=>n.nodeType===3&&n.textContent.trim());
        const range=document.createRange();range.selectNodeContents(textNode);
        const lines=range.getClientRects().length;
        const saved=label.style.whiteSpace;label.style.whiteSpace='nowrap';
        const naturalWidth=range.getBoundingClientRect().width;label.style.whiteSpace=saved;
        return {key,cellWidth:c.width,labelWidth:l.width,padding:parseFloat(css.paddingLeft)+parseFloat(css.paddingRight),lines,naturalWidth,
          ok:l.width>=c.width-14&&parseFloat(css.paddingLeft)+parseFloat(css.paddingRight)<=1&&style.wordBreak==='normal'&&(naturalWidth>l.width+1||lines===1)};
      }))`);
      if(headingSpace.some(x=>!x.ok))throw Error('Admin split heading wastes space: '+JSON.stringify(headingSpace));
      console.log('ADMIN_SPLIT_HEADINGS_FULL_WIDTH_PASS',JSON.stringify(headingSpace));
      await pointerClick(typeToggle);
      await eventually("!document.querySelector('th[data-column-key=type]') && !!document.querySelector('th[data-column-key=department]')",'Department split not independent');
      await pointerClick(deptToggle);
      await eventually("!document.querySelector('th[data-column-key=type]') && !document.querySelector('th[data-column-key=department]')",'Both document fields should merge');
      const stageToggle='.compact-columns-options-floating input[data-compact-choice=mergeProgressStages]';
       await pointerClick(stageToggle);
       await eventually("['partyLevel','progressParty','progressBuild','progressCouncil'].every(key=>!!document.querySelector('th[data-column-key='+key+']')) && !document.querySelector('.item-data-table .compact-stages')",'Progress split must expose all original fields');
       await pointerClick(stageToggle);
       await eventually("!!document.querySelector('.item-data-table .compact-stages') && ['progressParty','progressBuild','progressCouncil'].every(key=>!document.querySelector('th[data-column-key='+key+']'))",'Progress grouping must restore original compact view');
       const checkbox='.compact-columns-options-floating input[data-compact-choice=shortSpecialist]';
      await pointerClick(checkbox);
      await eventually("!!document.querySelector('.inline-layout-cancel') && document.querySelector('.compact-columns-options-floating input[data-compact-choice=shortSpecialist]')?.checked===false",
        'Visible name checkbox did not stage shared layout draft');
      await evaluate("document.querySelector('.column-options-close').click()");
      await pointerClick('.inline-layout-cancel');
      await eventually("!document.querySelector('.inline-layout-savebar')",'Cancel did not restore default admin view');
      await pointerClick('.admin-list-heading .compact-columns-menu > summary');
      await eventually("document.querySelector('.compact-columns-options-floating input[data-compact-choice=shortSpecialist]')?.checked===true",
        'Visible default menu did not restore abbreviated name choice');
    }
    await evaluate("document.querySelector('.column-options-close').click()");
    await eventually("!document.querySelector('.compact-columns-options-floating')",'Column popup did not close');
    const layoutTrigger='.saved-layout-trigger';
    const layoutPanel='.saved-layout-popup';
    const sameTone=await evaluate(`(()=>{
      const a=document.querySelector('.admin-list-heading .compact-columns-menu > summary');
      const b=document.querySelector('.saved-layout-trigger');
      if(!a||!b)return false;
      const as=getComputedStyle(a),bs=getComputedStyle(b),ar=a.getBoundingClientRect(),br=b.getBoundingClientRect();
      return as.backgroundColor===bs.backgroundColor&&as.borderTopColor===bs.borderTopColor&&
        as.fontSize===bs.fontSize&&Math.abs(ar.height-br.height)<=2&&
        (innerWidth<1000||Math.abs(ar.top+ar.height/2-br.top-br.height/2)<=2);
    })()`);
    if(!sameTone)throw Error('Saved layout trigger must match column options tone and alignment');
    await pointerClick(layoutTrigger);
    await eventually("!!document.querySelector('.saved-layout-popup .saved-layout-add')",'Saved layout popup missing');
    const layoutRect=await evaluate(`(()=>{
      const r=document.querySelector('.saved-layout-popup').getBoundingClientRect();
      return {left:r.left,right:r.right,top:r.top,bottom:r.bottom};
    })()`);
    if(layoutRect.left<0||layoutRect.right>width+1||layoutRect.top<0||layoutRect.bottom>height+1)
      throw Error('Saved layout popup overflow: '+JSON.stringify(layoutRect));
    const plus=await evaluate(`(()=>{
      const button=document.querySelector('.saved-layout-add'),icon=button?.querySelector('svg');
      if(!button||!icon)return null;
      const b=button.getBoundingClientRect(),s=icon.getBoundingClientRect();
      return {w:b.width,h:b.height,dx:Math.abs(b.left+b.width/2-s.left-s.width/2),
        dy:Math.abs(b.top+b.height/2-s.top-s.height/2),iw:s.width,ih:s.height};
    })()`);
    if(!plus||Math.abs(plus.w-plus.h)>0.5||plus.dx>0.5||plus.dy>0.5||plus.iw!==16||plus.ih!==16)
      throw Error('Saved layout plus must be centered in a square: '+JSON.stringify(plus));
    console.log('SAVED_LAYOUT_PLUS_CENTER_PASS',width,JSON.stringify(plus));
    if(width===1600){
      const nameForm='form[aria-label="Lưu giao diện mới"]';
      const renameForm='form[aria-label="Đổi tên mẫu"]';
      const selected=()=>evaluate("document.querySelector('.saved-layout-choice[aria-pressed=true]')?.textContent?.trim()");
      const openMenu=async()=>{if(!await evaluate("!!document.querySelector('.saved-layout-popup')"))await pointerClick(layoutTrigger);
        await eventually("!!document.querySelector('.saved-layout-popup')",'Saved layout menu did not open');};
      const openNew=async()=>{await openMenu();await pointerClick('.saved-layout-add');};
      const enterName=async(form,name)=>{
        await eventually("!!document.querySelector("+JSON.stringify(form+" input")+")",'Named layout form did not open');
        await evaluate(`(()=>{const i=document.querySelector(${JSON.stringify(form+' input')});i.focus();i.select()})()`);
        await send('Input.insertText',{text:name});
        await evaluate(`document.querySelector(${JSON.stringify(form+' button[type=submit]')}).click()`);
        await eventually("!document.querySelector("+JSON.stringify(form)+")",'Named layout did not commit');
      };
      await openNew();await enterName(nameForm,'QA gộp');
      await openMenu();
      if(!(await selected())?.includes('QA gộp'))throw Error('New layout not ticked');
      const original=await evaluate("document.querySelector('.saved-layout-choice[aria-pressed=true]').closest('[data-layout-id]').dataset.layoutId");
      await pointerClick('.saved-layout-row[data-layout-id="'+original+'"] button[title="Đổi tên mẫu"]');
      await enterName(renameForm,'QA đổi tên');
      await openMenu();
      if(!(await selected())?.includes('QA đổi tên'))throw Error('Rename not saved');
      await openNew();await enterName(nameForm,'QA mẫu hai');
      await openMenu();
      if(await evaluate("document.querySelectorAll('.saved-layout-choice').length")!==2)throw Error('Both presets must remain');
      await pointerClick('.saved-layout-row[data-layout-id="'+original+'"] .saved-layout-choice');
      await eventually("!document.querySelector('.saved-layout-popup')",'Named layout did not close after select');
      await openMenu();
      if(!(await selected())?.includes('QA đổi tên'))throw Error('Named layout not reselected');
      console.log('SHARED_LAYOUT_PRESET_BROWSER_PASS');
    }
    await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    await eventually("!document.querySelector('.saved-layout-popup')",'Escape must dismiss layout menu');
    if(width===1600){
      // Copy a real changed layout, including long, unabbreviated names and the
      // combined specialist (room) row, rather than testing only short initials.
      await pointerClick('.admin-list-heading .compact-columns-menu > summary');
      for(const [key,desired] of [['shortSpecialist',false],['shortLeaders',false],['cvRoomInline',true]]){
        const choice='.compact-columns-options-floating input[data-compact-choice='+key+']';
        await eventually("!!document.querySelector("+JSON.stringify(choice)+")",'Missing staff preference '+key);
        if(await evaluate("document.querySelector("+JSON.stringify(choice)+").checked")!==desired)await pointerClick(choice);
      }
      await evaluate("document.querySelector('.column-options-close').click()");
      await eventually("!!document.querySelector('.compact-staff-inline-values')",'Full-name specialist + room fixture not rendered');
      // Actual font controls, not just a synthetic CSS variable override.
      const groupWidths=()=>evaluate(`(()=>{
        const table=document.querySelector('.item-data-table');
        const h=[...table.querySelectorAll('thead .item-heading-row th')],cols=[...table.querySelectorAll('colgroup col')];
        const entries=h.map((th,i)=>({key:th.dataset.columnKey,width:cols[i].getBoundingClientRect().width,auto:cols[i].dataset.autoGroupWidth==='true'}));
        const stageCells=[...table.querySelectorAll('td[data-l03-layout]')].map(td=>{
          const stages=td.querySelector('.compact-stages[data-rev2=true]');const t=td.getBoundingClientRect(),s=stages?.getBoundingClientRect();
          return s?{left:s.left-t.left,right:t.right-s.right,scroll:stages.scrollWidth-stages.clientWidth}:null;
        }).filter(Boolean);
        return {entries,stageCells,mode:table.dataset.listGroupWidths};
      })()`);
      const smallWidths=await groupWidths();
      if(smallWidths.mode!=='auto'||smallWidths.entries.filter(c=>c.auto).length!==2||
        smallWidths.stageCells.some(c=>c.left>13||c.right>14||c.scroll>2))
        throw Error('Default grouped widths are not snug: '+JSON.stringify(smallWidths));
      const fontAudit=String.raw`(()=>{
        const table=document.querySelector('.item-data-table');
        const groups=[...table.querySelectorAll('.compact-pair-lines,.compact-stages[data-rev2=true]')];
        const cells=[...table.querySelectorAll('tbody td[data-col-key]')];
        const textTargets=[...table.querySelectorAll('.compact-pair-lines .compact-highlight-member,.compact-staff-inline-values,.compact-stage-title,.compact-stage-state,.compact-stage-level[data-level-editor=true]')];
        const texts=textTargets.map(el=>{
          const range=document.createRange(),walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
          const rects=[];
          for(let n=walker.nextNode();n;n=walker.nextNode()){
            if(!n.textContent.trim()||n.parentElement.closest('.warning-text,.error-text,[role=alert],[role=status]'))continue;
            range.selectNodeContents(n);rects.push(...[...range.getClientRects()].filter(r=>r.width>0));
          }
          const box=el.getBoundingClientRect(),td=el.closest('td').getBoundingClientRect();
          return {text:el.textContent.trim(),wrap:rects.length>0&&Math.max(...rects.map(r=>r.top))-Math.min(...rects.map(r=>r.top))>5,
            outside:rects.some(r=>r.left<td.left-2||r.right>td.right+2),font:getComputedStyle(el).fontSize,
            overflow:el.scrollWidth>el.clientWidth+2};
        });
        return {groups:groups.length,fonts:[...new Set(cells.map(c=>getComputedStyle(c).fontSize))],
          textFonts:[...new Set(texts.map(t=>t.font))],failures:texts.filter(t=>t.wrap||t.outside||t.overflow)};
      })()`;
      for(let i=0;i<7;i++){
        await evaluate("document.querySelector('.list-font-controls button[aria-label=\"Tăng cỡ chữ bảng\"]').click()");
        await new Promise(resolve=>setTimeout(resolve,60));
      }
      await eventually("document.querySelector('.list-font-controls output')?.textContent==='20px'",'A+ did not reach 20px');
      const large=await evaluate(fontAudit);
      const largeWidths=await groupWidths();
      for(const col of smallWidths.entries.filter(c=>c.auto)){
        const after=largeWidths.entries.find(c=>c.key===col.key);
        if(!after||!after.auto||after.width<=col.width)throw Error('Auto group did not grow with font: '+JSON.stringify({col,after}));
      }
      if(!large.groups||large.fonts.some(f=>f!=='20px')||large.textFonts.some(f=>f!=='20px')||large.failures.length)
        throw Error('Font 20px protected one-line contract failed: '+JSON.stringify(large));
      await pointerClick('.inline-layout-save-as');
      const saveAsForm='form[aria-label="Lưu thành giao diện mới"]';
      await eventually("!!document.querySelector("+JSON.stringify(saveAsForm+" input")+")",'Save As next to Save/Cancel did not open');
      await evaluate(`document.querySelector(${JSON.stringify(saveAsForm+' input')}).focus()`);
      await send('Input.insertText',{text:'QA bản sao 20px'});
      await evaluate(`document.querySelector(${JSON.stringify(saveAsForm+' button[type=submit]')}).click()`);
      await eventually("!document.querySelector('.inline-layout-savebar') && document.querySelector('.list-font-controls output')?.textContent==='20px'",'Save As did not commit new font preset');
      await pointerClick(layoutTrigger);
      await eventually("document.querySelectorAll('.saved-layout-choice').length===3",'Save As overwrote a prior preset');
      const copied=await evaluate("document.querySelector('.saved-layout-choice[aria-pressed=true]')?.textContent");
      if(!copied?.includes('QA bản sao 20px'))throw Error('Save As must select the new named preset');
      const originalChoice=await evaluate("Array.from(document.querySelectorAll('.saved-layout-choice')).find(b=>b.textContent.includes('QA đổi tên')).closest('[data-layout-id]').dataset.layoutId");
      await pointerClick('.saved-layout-row[data-layout-id="'+originalChoice+'"] .saved-layout-choice');
      await eventually("document.querySelector('.list-font-controls output')?.textContent==='13px' && !document.querySelector('.compact-staff-inline-values')",'Save As mutated original font or CV/room grouping');
      const restoredWidths=await groupWidths();
      for(const col of largeWidths.entries.filter(c=>c.auto)){
        const after=restoredWidths.entries.find(c=>c.key===col.key);
        if(!after||!after.auto||after.width>=col.width)throw Error('Auto group did not shrink after returning to smaller font: '+JSON.stringify({col,after}));
      }
      console.log('LIST_GROUP_AUTO_WIDTH_GROW_SHRINK_PASS',JSON.stringify({smallWidths,largeWidths,restoredWidths}));
      await evaluate("document.querySelector('.list-font-controls button[aria-label=\"Tăng cỡ chữ bảng\"]').click()");
      await eventually("document.querySelector('.list-font-controls output')?.textContent==='14px'",'Font draft did not change');
      await pointerClick('.inline-layout-cancel');
      await eventually("document.querySelector('.list-font-controls output')?.textContent==='13px'",'Font Cancel did not restore previous size');
      console.log('LIST_FONT_AND_NOWRAP_20PX_PASS',JSON.stringify({groups:large.groups,fonts:large.fonts,textFonts:large.textFonts}));
      console.log('SAVE_AS_PRESERVES_ORIGINAL_LAYOUT_PASS');
    }
    productionColumnChecks.push({width,height,triggerRect,popup:popup.rect});
  }
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+
    '/compact-qa/compact-qa.html?app-shell=1&dense-chrome=1&production-chrome=1&guest=1&edit=1'});
  await eventually("!!document.querySelector('.list-visual-parity .item-data-table')",'Production guest List did not mount');
  await verifyStaffRails('production-guest-editable');
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+
    '/compact-qa/compact-qa.html?app-shell=1&dense-chrome=1&production-chrome=1&guest=1&edit=1&clear-qa=1'});
  await eventually("!!document.querySelector('.list-visual-parity .compact-pair-lines [data-ui-reference-part=ubndLeader] button.cell-picker-trigger') && !!document.querySelector('.list-visual-parity .compact-pair-lines [data-ui-reference-part=room]')",
    'Mixed-access production guest fixture did not mount');
  await verifyStaffTextRails('production-guest-mixed');
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+
    '/compact-qa/compact-qa.html?app-shell=1&dense-chrome=1&production-chrome=1&guest=1'});
  await eventually("!!document.querySelector('.list-visual-parity .item-data-table tbody .compact-pair-lines')",
    'Production guest grouped readonly List did not mount');
  await verifyStaffRails('production-guest-readonly');
  if(await evaluate("!!document.querySelector('.compact-columns-menu,.inline-g01-search-trigger,.compact-columns-options-floating,.saved-layout-menu,.list-font-controls,.item-data-table .cell-history-action')"))
    throw Error('Guest received admin-only column or search menu in production chrome');
  console.log('PRODUCTION_COLUMN_OPTIONS_VISIBLE_POINTER_PASS',JSON.stringify(productionColumnChecks));

  // Desktop List must NOT trap expanded admin options inside its locked
  // viewport. Real ItemList + real CSS, only loopback synthetic source data.
  // The collapsed desktop stays one screen; expanding L03 controls makes the
  // entire DOCUMENT scrollable while the table keeps its own scrollbar.
  await send('Emulation.setDeviceMetricsOverride',
    {width:1600,height:900,deviceScaleFactor:1,mobile:false});
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+
    '/compact-qa/compact-qa.html?app-shell=1&dense-chrome=1&r05=1'});
  await eventually("!!document.querySelector('.app-shell.list-fit-page .inline-g01-mode-toggle:not(:disabled)')",
    'Dense admin layout edit button missing');
  const adminClosedScroll=await evaluate(`(()=>{
    const shell=document.querySelector('.app-shell.list-fit-page'),doc=document.scrollingElement;
    return {overflow:getComputedStyle(shell).overflowY,max:doc.scrollHeight-doc.clientHeight,
      hidden:!document.querySelector('.admin-list-controls')};
  })()`);
  if(!adminClosedScroll.hidden||adminClosedScroll.max>3||adminClosedScroll.overflow!=='hidden')
    throw Error('ADMIN_OPTIONS_COLLAPSED_ONE_SCREEN_FAIL '+JSON.stringify(adminClosedScroll));
  await evaluate("document.querySelector('.inline-g01-mode-toggle').click()");
  await eventually("!!document.querySelector('.admin-list-controls:not([hidden])')",
    'Dense admin options did not expand');
  await evaluate("document.querySelector('.admin-control-section-l03 > summary')?.click()");
  await eventually("!!document.querySelector('.admin-control-section-l03[open]')",
    'L03 advanced section did not expand');
  await evaluate("document.querySelector('.admin-l03-widths button')?.click()");
  await eventually("!!document.querySelector('#admin-l03-width-editor button[type=submit]')",
    'Five L03 widths admin editor missing');
  const adminOpenScroll=await evaluate(`(()=>{
    const shell=document.querySelector('.app-shell.list-fit-page'),doc=document.scrollingElement;
    const table=document.querySelector('.item-table-scroll');
    return {overflow:getComputedStyle(shell).overflowY,max:doc.scrollHeight-doc.clientHeight,
      docScroll:doc.scrollTop,tableHeight:table.clientHeight,
      tableScrollMax:table.scrollHeight-table.clientHeight,
      tableOverscroll:getComputedStyle(table).overscrollBehaviorY,
      mainOverflow:getComputedStyle(shell.querySelector('main')).overflowY,
      itemOverflow:getComputedStyle(shell.querySelector('.item-list-card')).overflowY};
  })()`);
  if(adminOpenScroll.overflow!=='visible'||adminOpenScroll.mainOverflow!=='visible'||
    adminOpenScroll.itemOverflow!=='visible'||adminOpenScroll.max<120||
    adminOpenScroll.tableHeight<300||adminOpenScroll.tableScrollMax<10||
    adminOpenScroll.tableOverscroll!=='auto')
    throw Error('ADMIN_OPTIONS_OPEN_DOCUMENT_SCROLL_FAIL '+JSON.stringify(adminOpenScroll));
  // Actual document scroll: all fields can be brought into view, independently
  // of the table scroll and without writing any configuration to Firebase.
  const l03Reach=await evaluate(`(()=>{
    const save=document.querySelector('#admin-l03-width-editor button[type=submit]');
    save.scrollIntoView({block:'center'});
    const rect=save.getBoundingClientRect();
    return {y:document.scrollingElement.scrollTop,top:rect.top,bottom:rect.bottom,
      height:innerHeight};
  })()`);
  if(l03Reach.top<0||l03Reach.bottom>l03Reach.height)
    throw Error('ADMIN_L03_EDITOR_UNREACHABLE '+JSON.stringify(l03Reach));
  const pageAndTable=await evaluate(`(()=>{
    const doc=document.scrollingElement,table=document.querySelector('.item-table-scroll');
    doc.scrollTop=0;
    const pageBefore=doc.scrollTop;
    doc.scrollTop=doc.scrollHeight;
    const pageAfter=doc.scrollTop;
    const tableBefore=table.scrollTop;table.scrollTop+=115;
    return {pageBefore,pageAfter,pageMax:doc.scrollHeight-doc.clientHeight,
      tableBefore,tableAfter:table.scrollTop,tableMax:table.scrollHeight-table.clientHeight};
  })()`);
  if(pageAndTable.pageAfter<=pageAndTable.pageBefore||
    pageAndTable.tableAfter<=pageAndTable.tableBefore)
    throw Error('ADMIN_PAGE_AND_INNER_TABLE_SCROLL_NOT_INDEPENDENT '+JSON.stringify(pageAndTable));
  console.log('ADMIN_OPTIONS_DOCUMENT_AND_TABLE_SCROLL_PASS',JSON.stringify({
    collapsed:adminClosedScroll,expanded:adminOpenScroll,l03Reach,pageAndTable}));
  await evaluate("document.querySelector('.inline-layout-cancel').click()");
  await eventually("!document.querySelector('.admin-list-controls')",
    'Dense layout options did not close on Cancel');
  const restored=await evaluate(`(()=>{
    const root=document.querySelector('.app-shell.list-fit-page'),doc=document.scrollingElement;
    return {overflow:getComputedStyle(root).overflowY,
      max:doc.scrollHeight-doc.clientHeight};
  })()`);
  if(restored.overflow!=='hidden'||restored.max>3)
    throw Error('ADMIN_OPTIONS_COLLAPSE_RESTORES_VIEWPORT_FAIL '+JSON.stringify(restored));
  console.log('ADMIN_OPTIONS_COLLAPSE_RESTORE_PASS',JSON.stringify(restored));

  // The same page-shell CSS must not activate admin scrolling for a guest,
  // including a granted editable cell in the guest's real ItemList.
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+
    '/compact-qa/compact-qa.html?app-shell=1&dense-chrome=1&guest=1&edit=1'});
  await eventually("!!document.querySelector('.app-shell.list-fit-page .item-table-scroll')",
    'Guest List scroll fixture missing');
  const guestDoc=await evaluate(`(()=>{
    const shell=document.querySelector('.app-shell.list-fit-page'),doc=document.scrollingElement;
    const footer=document.querySelector('.item-list-table-footer');
    const table=document.querySelector('.item-table-scroll');
    const bodyShellBottom=shell?.getBoundingClientRect().bottom??0;
    return {adminMenu:!!document.querySelector('.admin-list-controls'),
      overflow:getComputedStyle(shell).overflowY,
      max:doc.scrollHeight-doc.clientHeight,table:table?.clientHeight,
      tableMax:table?table.scrollHeight-table.clientHeight:null,
      footer:footer?.textContent?.trim()??null,
      footerCount:footer?.dataset.visibleCount,
      trailing:footer?bodyShellBottom-footer.getBoundingClientRect().bottom:null};
  })()`);
  // Guests can now scroll the document naturally when their content is tall;
  // no admin settings, no artificial void below the actual List footer.
  if(guestDoc.adminMenu||guestDoc.overflow!=='visible'||
    guestDoc.table<200||guestDoc.tableMax<10||
    guestDoc.footerCount!=='8'||guestDoc.trailing===null||
    guestDoc.trailing>50||guestDoc.trailing<0)
    throw Error('GUEST_LIST_SCROLL_ISOLATION_FAIL '+JSON.stringify(guestDoc));
  console.log('GUEST_LIST_SCROLL_ISOLATION_PASS',JSON.stringify(guestDoc));

  // 15 Nov: L03 must not show another visible horizontal scrollbar within
  // each row at Chrome's 75%-equivalent device scale. Test owner 326/399px
  // rails in read-only, editable and granted-guest modes without persistence.
  const l03ZoomMatrix=[];
  for(const mode of ['readonly','editable','guest-editable']){
    const params=mode==='readonly'?'':'&edit=1';
    const guest=mode==='guest-editable'?'&guest=1':'';
    await send('Emulation.setDeviceMetricsOverride',
      {width:2133,height:1200,deviceScaleFactor:0.75,mobile:false});
    await send('Page.navigate',{url:'http://127.0.0.1:'+port+
      '/compact-qa/compact-qa.html?app-shell=1&dense-chrome=1&l03-zoom=1'+params+guest});
    await eventually("document.querySelectorAll('td[data-l03-layout] .compact-stages[data-rev2=true]').length>=3",
      '75%-equivalent L03 owner rail fixture did not mount: '+mode);
    const audit=await evaluate(`(()=>{
      const cells=[...document.querySelectorAll('td[data-l03-layout]')].slice(0,5);
      const rows=cells.map(td=>{
        const s=td.querySelector('.compact-stages[data-rev2=true]');
        if(!s)return {missing:true};
        const style=getComputedStyle(s),labels=[...s.querySelectorAll('.compact-stage-label')];
        const states=[...s.querySelectorAll('.compact-stage-state')];
        return {kind:td.dataset.l03Layout,tdWidth:td.getBoundingClientRect().width,
          stageWidth:s.getBoundingClientRect().width,client:s.clientWidth,
          scroll:s.scrollWidth,excess:s.scrollWidth-s.clientWidth,
          scrollbar:style.scrollbarWidth,overflow:style.overflowX,
          grid:style.gridTemplateColumns,
          labelExcess:labels.map(n=>n.scrollWidth-n.clientWidth),
          stateExcess:states.map(n=>n.scrollWidth-n.clientWidth)};
      });
      const shell=document.querySelector('.app-shell.list-fit-page');
      const footer=document.querySelector('.item-list-table-footer');
      const list=document.querySelector('.item-table-scroll');
      return {width:innerWidth,height:innerHeight,dpr:devicePixelRatio,rows,
        footer:footer?{count:footer.dataset.visibleCount,
          text:footer.textContent.trim(),bottom:footer.getBoundingClientRect().bottom,
          height:footer.getBoundingClientRect().height}:null,
        shell:getComputedStyle(shell).overflowY,table:list?.clientHeight,
        tableHeight:list?.querySelector('table')?.getBoundingClientRect().height};
    })()`);
    console.log('L03_ZOOM_75_GEOMETRY_AUDIT',mode,JSON.stringify(audit));
    if(audit.rows.length<3||audit.rows.some(r=>r.missing||
      r.scrollbar!=='none'||r.labelExcess.some(n=>n>2)||
      r.stateExcess.some(n=>n>6))||
      !audit.footer||audit.footer.count!=='8'||audit.footer.height<15)
      throw Error('L03_ZOOM75_OR_FOOTER_FAIL '+mode+' '+JSON.stringify(audit));
    if(mode!=='guest-editable'&&(audit.shell!=='hidden'||
      audit.footer.bottom>audit.height-5||audit.footer.bottom<audit.height-120))
      throw Error('ADMIN_FOOTER_VIEWPORT_REACH_FAIL '+mode+' '+JSON.stringify(audit));
    l03ZoomMatrix.push({mode,audit});
  }
  console.log('L03_ZOOM75_NO_NESTED_SCROLLBAR_PASS',
    JSON.stringify(l03ZoomMatrix.map(({mode,audit})=>({
      mode,dpr:audit.dpr,excess:audit.rows.map(r=>r.excess),
      footer:audit.footer,scrollbar:audit.rows.map(r=>r.scrollbar)
    }))));

  // A guest filtering down to two records must get a 2-row table viewport,
  // not hundreds of pixels of empty white area beneath the last real row.
  await send('Emulation.setDeviceMetricsOverride',
    {width:1600,height:900,deviceScaleFactor:1,mobile:false});
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+
    '/compact-qa/compact-qa.html?app-shell=1&dense-chrome=1&guest=1&short-rows=1'});
  await eventually("document.querySelector('.item-list-table-footer')?.dataset.visibleCount==='2'",
    'Short guest List with 2 records did not render');
  const guestShort=await evaluate(`(()=>{
    const table=document.querySelector('.item-table-scroll');
    const footer=document.querySelector('.item-list-table-footer');
    const shell=document.querySelector('.app-shell.list-fit-page');
    const innerTable=table.querySelector('table');
    const page=document.scrollingElement;
    return {rows:innerTable.querySelectorAll('tbody tr').length,
      viewport:table.getBoundingClientRect().height,
      content:innerTable.getBoundingClientRect().height,
      blank:table.clientHeight-innerTable.getBoundingClientRect().height,
      footer:footer?.textContent.trim(),footerCount:footer?.dataset.visibleCount,
      trail:shell.getBoundingClientRect().bottom-footer.getBoundingClientRect().bottom,
      documentExcess:page.scrollHeight-page.clientHeight,
      shellOverflow:getComputedStyle(shell).overflowY};
  })()`);
  if(guestShort.rows!==2||guestShort.blank>8||guestShort.trail>50||
    guestShort.trail<0||guestShort.footerCount!=='2'||
    guestShort.shellOverflow!=='visible')
    throw Error('GUEST_SHORT_TABLE_TRAILING_SPACE_FAIL '+JSON.stringify(guestShort));
  console.log('GUEST_SHORT_TABLE_NATURAL_HEIGHT_PASS',JSON.stringify(guestShort));

  // Regression for the owner screenshot: 59 guest records at a tall 75%-zoom
  // equivalent viewport must fill down to the footer, not stop at 64dvh.
  // The short-list test above separately proves we never add blank fake rows.
  await send('Emulation.setDeviceMetricsOverride',
    {width:2133,height:1200,deviceScaleFactor:0.75,mobile:false});
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+
    '/compact-qa/compact-qa.html?app-shell=1&dense-chrome=1&guest=1&long-rows=1'});
  await eventually("document.querySelector('.item-list-table-footer')?.dataset.visibleCount==='59'",
    '59-row guest viewport fixture did not render');
  const guestLong=await evaluate(`(()=>{
    const shell=document.querySelector('.app-shell.guest-view.list-fit-page');
    const table=document.querySelector('.item-table-scroll');
    const footer=document.querySelector('.item-list-table-footer');
    const rect=table.getBoundingClientRect();
    const footerRect=footer.getBoundingClientRect();
    const style=getComputedStyle(table);
    return {count:footer.dataset.visibleCount,viewport:innerHeight,top:rect.top,
      bottom:rect.bottom,height:rect.height,footerBottom:footerRect.bottom,
      footGap:innerHeight-footerRect.bottom,
      maxHeight:style.maxHeight,scrollDelta:table.scrollHeight-table.clientHeight,
      cssMax:table.style.getPropertyValue('--hdnd-guest-table-max-height'),
      documentOverflow:document.scrollingElement.scrollHeight-
        document.scrollingElement.clientHeight,
      shell:getComputedStyle(shell).overflowY};
  })()`);
  if(guestLong.count!=='59'||!guestLong.cssMax||
    guestLong.scrollDelta<50||guestLong.footGap<-3||guestLong.footGap>24||
    guestLong.height<guestLong.viewport*.60||guestLong.shell!=='visible')
    throw Error('GUEST_LONG_LIST_VIEWPORT_FILL_FAIL '+JSON.stringify(guestLong));
  console.log('GUEST_LONG_LIST_VIEWPORT_FILL_PASS',JSON.stringify(guestLong));

  // Return Chrome dimensions to the existing smoke baseline.
  await send('Emulation.setDeviceMetricsOverride',
    {width:1600,height:1000,deviceScaleFactor:1,mobile:false});

  // Codex Lượt 020 R07/P2: use real popup configuration input (not an
  // injected localStorage value).  Verify immediately after save, reopening
  // settings, closing/reopening modal via remount, and full reload.
  await evaluate(`Object.keys(localStorage).filter(k=>k.startsWith('hdnd.report-detail-grid.v1:')&&
    k.includes('compact-qa-synthetic-popup-only')).forEach(k=>localStorage.removeItem(k))`);
  const r07Url='http://127.0.0.1:'+port+
    '/compact-qa/compact-qa.html?group-title=1&popup=1&popup-settings=1';
  await send('Page.navigate',{url:r07Url});
  await eventually("document.querySelector('.report-grid-actions button[aria-expanded=false]')!==null",
    'R07 popup configuration controls missing');
  const popupTitle=()=>evaluate(`document.querySelector('.report-grid-heading-row th[data-column-key="progressParty"] .column-heading-label')?.textContent.trim()`);
  const openR07=async()=>{
    await evaluate(`[...document.querySelectorAll('.report-grid-actions button')]
      .find(b=>b.textContent.includes('Cấu hình popup / cột'))?.click()`);
    await eventually("document.querySelector('.report-grid-group-labels summary')!==null",
      'R07 config panel did not open');
    await evaluate("document.querySelector('.report-grid-group-labels').open=true");
  };
  const inputR07=()=>evaluate(`document.querySelector('input[aria-label="Tên nhóm popup partyTogether"]')?.value`);
  const replaceR07=async(textValue)=>{
    const focused=await evaluate(`(()=>{
      const el=document.querySelector('input[aria-label="Tên nhóm popup partyTogether"]');
      if(!el)return false;el.focus();el.select();return document.activeElement===el;
    })()`);
    if(!focused)throw Error('R07 group-name input not focusable');
    if(textValue)await send('Input.insertText',{text:textValue});
    else{
      await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Backspace',code:'Backspace',windowsVirtualKeyCode:8});
      await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Backspace',code:'Backspace',windowsVirtualKeyCode:8});
    }
    await eventually("document.querySelector('input[aria-label=\"Tên nhóm popup partyTogether\"]')?.value==="+JSON.stringify(textValue),
      'R07 typed value was not reflected in controlled input');
  };
  const saveR07=async()=>{
    await evaluate(`[...document.querySelectorAll('.report-grid-settings-footer button')]
      .find(b=>b.textContent.includes('Lưu cấu hình cột'))?.click()`);
    await eventually("document.querySelector('.report-grid-settings')===null",
      'R07 popup settings failed to close after Save');
  };
  if((await popupTitle())!=='Ba khâu tùy chỉnh')
    throw Error('R07 shared title baseline missing: '+await popupTitle());
  await openR07();
  await replaceR07('Tên popup riêng');
  await saveR07();
  await eventually("document.querySelector('.report-grid-heading-row th[data-column-key=progressParty] .column-heading-label')?.textContent.trim()==='Tên popup riêng'",
    'R07 popup override title not immediately rendered');
  await openR07();
  await replaceR07('   ');
  await saveR07();
  await eventually("document.querySelector('.report-grid-heading-row th[data-column-key=progressParty] .column-heading-label')?.textContent.trim()==='Ba khâu tùy chỉnh'",
    'R07 whitespace-only title did not immediately inherit shared name');
  const r07Whitespace=await evaluate(`(()=>{
    const key=Object.keys(localStorage).find(k=>k.startsWith('hdnd.report-detail-grid.v1:')&&
      k.includes('compact-qa-synthetic-popup-only'));
    const stored=key?JSON.parse(localStorage.getItem(key)):null;
    return {title:document.querySelector('.report-grid-heading-row th[data-column-key=progressParty] .column-heading-label')?.textContent.trim(),
      hasOverride:Object.prototype.hasOwnProperty.call(stored?.groupLabels??{},'partyTogether'),
      storedName:stored?.groupLabels?.partyTogether};
  })()`);
  if(r07Whitespace.hasOverride||r07Whitespace.title!=='Ba khâu tùy chỉnh')
    throw Error('R07 applied/persisted mismatch after whitespace Save: '+JSON.stringify(r07Whitespace));
  const r07Shot=await send('Page.captureScreenshot',{format:'png'});
  writeFileSync('hophdnd-r07-popup-empty-save-fallback.png',Buffer.from(r07Shot.data,'base64'));
  await openR07();
  if((await inputR07())!=='')
    throw Error('R07 reopen settings did not use normalized state after whitespace save');
  await replaceR07('Tên riêng lần 2');
  await saveR07();
  await openR07();
  // "Khôi phục" removes only the popup override, no shared field mutation.
  await evaluate(`(()=>{
    const el=document.querySelector('input[aria-label="Tên nhóm popup partyTogether"]');
    el.closest('.group-label-editor-row').querySelector('button').click();
  })()`);
  await eventually("document.querySelector('input[aria-label=\"Tên nhóm popup partyTogether\"]')?.value===''",
    'R07 reset did not clear popup-only title draft');
  await saveR07();
  await eventually("document.querySelector('.report-grid-heading-row th[data-column-key=progressParty] .column-heading-label')?.textContent.trim()==='Ba khâu tùy chỉnh'",
    'R07 restored title not visible after reset/save');
  await openR07();
  await replaceR07('Tên tạm để xóa');
  await replaceR07('');
  await saveR07();
  await eventually("document.querySelector('.report-grid-heading-row th[data-column-key=progressParty] .column-heading-label')?.textContent.trim()==='Ba khâu tùy chỉnh'",
    'R07 empty-string title persisted in applied state');
  await send('Page.navigate',{url:r07Url});
  await eventually("document.querySelector('.report-grid-heading-row th[data-column-key=progressParty] .column-heading-label')?.textContent.trim()==='Ba khâu tùy chỉnh'",
    'R07 empty title did not survive popup remount/reload');
  await openR07();
  if((await inputR07())!=='')throw Error('R07 saved empty override returned in reloaded settings');
  console.log('R07_POPUP_EMPTY_WHITESPACE_RESET_REOPEN_RELOAD_PASS',JSON.stringify(r07Whitespace));

  // R-V3-03: real Chromium, actual ReportTable/ReportDetailGrid/CellPicker,
  // using the existing FULL synthetic QA shell (no Firebase, Excel or credentials).
  // The separate real-App Emulator workflow still owns server rights E2E.
  const v3PopupUrl='http://127.0.0.1:'+port+'/compact-qa/compact-qa.html?full=1';
  await send('Page.navigate',{url:v3PopupUrl});
  // L5 full QA defaults to guest. Do NOT restore the obsolete role selector.
  // Exercise the actual V3 gear controls for synthetic login/logout.
  await eventually("document.querySelector('.pr95-full-preview[data-role=guest] .pr95-preview-gear')!==null",
    'R-V3-03 L5 guest-default full QA component not mounted');
  const setPopupRole=async role=>{
    const current=await evaluate("document.querySelector('.pr95-full-preview')?.dataset.role");
    if(current===role)return;
    if(!['guest','admin'].includes(role))throw Error('R-V3-03 invalid synthetic role');
    const label=role==='admin'?'Đăng nhập quản trị (mô phỏng)':'Đăng xuất mô phỏng';
    const hasGear=await evaluate("!!document.querySelector('.pr95-preview-gear')");
    if(!hasGear)throw Error('R-V3-03 L5 gear missing');
    if(!await evaluate("!!document.querySelector('.pr95-preview-gear-menu')"))
      await evaluate("document.querySelector('.pr95-preview-gear').click()");
    // React/Preact commits the popover in the next render, not synchronously
    // inside the same evaluate() that clicked the gear.
    await eventually("[...document.querySelectorAll('.pr95-preview-gear-menu button')].some(b=>b.textContent.trim()==="+JSON.stringify(label)+")",
      'R-V3-03 verified gear menu action '+label);
    const changed=await evaluate("(()=>{const label="+JSON.stringify(label)+";const button=[...document.querySelectorAll('.pr95-preview-gear-menu button')].find(b=>b.textContent.trim()===label);if(!button)return false;button.click();return true;})()");
    if(!changed)throw Error('R-V3-03 role change through V3 gear unavailable: '+label);
    await eventually("document.querySelector('.pr95-full-preview')?.dataset.role==="+JSON.stringify(role),
      'R-V3-03 gear role transition missing');
    if(await evaluate("!!document.querySelector('#pr95-role,.pr95-preview-role')"))
      throw Error('R-V3-03 obsolete role toolbar was restored');
  };
  const openSourceCouncil=async()=>{
    const navigated=await evaluate("(()=>{const b=[...document.querySelectorAll('.pr95-preview-nav button')].find(x=>x.querySelector('.section-card-title')?.textContent.trim()==='Báo cáo tổng hợp');if(!b)return false;b.click();return true;})()");
    if(!navigated)throw Error('R-V3-03 full report navigation missing');
    await eventually("document.querySelectorAll('.pr95-full-preview .report-surface').length===5",
      'R-V3-03 five real reports not mounted');
    const opened=await evaluate("(()=>{const s=[...document.querySelectorAll('.pr95-full-preview .report-surface')].find(x=>x.querySelector('h3')?.textContent.includes('Tiến độ các Nghị quyết và Báo cáo trình HĐND'));const b=[...s?.querySelectorAll('tfoot .count-drill')??[]].find(x=>x.getAttribute('aria-label')?.startsWith('Tổng cộng · Sở chưa trình,'));if(!b)return false;b.click();return true;})()");
    if(!opened)throw Error('R-V3-03 unfinished Council report drilldown missing');
    await eventually("document.querySelector('dialog.report-detail-modal[open] .report-detail-grid tbody tr')!==null",
      'R-V3-03 ReportDetailGrid did not mount');
  };
  const councilStageSel='dialog.report-detail-modal[open] .report-detail-grid tbody tr:first-child td[data-col-key=progressParty] .compact-stage-row:last-child';
  const stageValuesExpr="(()=>{const row=document.querySelector("+JSON.stringify(councilStageSel)+")?.closest('tr');return [...row?.querySelectorAll('.compact-stage-row')??[]].map(x=>x.querySelector('.compact-stage-state')?.textContent.trim()??'');})()";
  await setPopupRole('guest');
  // UI6-R02: guest cannot open Reports; assert true DOM-level denial, not
  // fake guest permission or a privileged report masquerading as guest PASS.
  const v6GuestDenied=await evaluate(`(()=>{
    const root=document.querySelector('.pr95-full-preview[data-role=guest]');
    return !!root&&!root.querySelector('.pr95-preview-nav,.report-surface')&&
      !!root.querySelector('.pr95-preview-gear')&&
      !!root.querySelector('.item-data-table');
  })()`);
  if(!v6GuestDenied)throw Error('V6 synthetic guest unexpectedly received Report navigation');
  const v3GuestShot=await send('Page.captureScreenshot',{format:'png'});
  writeFileSync('hophdnd-pr95-v6-l3-no-guest-reports.png',Buffer.from(v3GuestShot.data,'base64'));
  console.log('UI6_R02_SYNTHETIC_GUEST_REPORT_DENIED_PASS');

  // The actual ReportDetailGrid/CellPicker readonly fixture now runs as
  // verified SYNTHETIC ADMIN in *view mode*, explicitly not guest.
  await setPopupRole('admin');
  await openSourceCouncil();
  const readonlyCouncil=await evaluate("(()=>{const modal=document.querySelector('dialog.report-detail-modal[open]');const row=document.querySelector("+JSON.stringify(councilStageSel)+");return {text:row?.querySelector('.compact-stage-state')?.textContent.trim(),picker:!!row?.querySelector('.cell-picker-trigger'),button:[...modal?.querySelectorAll('.report-grid-actions button')??[]].some(b=>b.textContent.trim()==='Chỉnh sửa nháp')};})()");
  if(readonlyCouncil.text!=='Sở chưa trình'||readonlyCouncil.picker||!readonlyCouncil.button)
    throw Error('R-V3-03 admin VIEW-ONLY Council unexpectedly editable: '+JSON.stringify(readonlyCouncil));
  const v4PopupReadonly=await evaluate("(()=>{const state=document.querySelector("+JSON.stringify(councilStageSel+" .compact-stage-state")+");const wrapper=state?.querySelector('.workflow-status-value');return {ok:!!state&&!state.querySelector('button.cell-picker-trigger')&&!state.hasAttribute('data-editable')&&getComputedStyle(state,'::before').content==='none'&&(!wrapper||getComputedStyle(wrapper,'::before').content==='none'),stateDot:state?getComputedStyle(state,'::before').content:null,legacyDot:wrapper?getComputedStyle(wrapper,'::before').content:null};})()");
  if(!v4PopupReadonly.ok)throw Error('UI V4 readonly popup status still has caret/dot: '+JSON.stringify(v4PopupReadonly));
  const v4PopupReadonlyShot=await send('Page.captureScreenshot',{format:'png'});
  writeFileSync('hophdnd-v4-l2-after-popup-readonly.png',Buffer.from(v4PopupReadonlyShot.data,'base64'));
  console.log('UI6_R02_ADMIN_VIEW_ONLY_POPUP_READONLY_DOTLESS_PASS',JSON.stringify(v4PopupReadonly));
  await evaluate("document.querySelector('dialog.report-detail-modal .modal-header button')?.click()");
  await eventually("!document.querySelector('dialog.report-detail-modal[open]')",
    'R-V3-03 readonly popup close before independent editable reopen');
  await openSourceCouncil();
  const originalCouncilStages=await evaluate(stageValuesExpr);
  if(originalCouncilStages.length!==3||originalCouncilStages[2]!=='Sở chưa trình')
    throw Error('R-V3-03 unfinished council fixture missing: '+JSON.stringify(originalCouncilStages));
  const editingStarted=await evaluate("(()=>{const b=[...document.querySelectorAll('dialog.report-detail-modal[open] .report-grid-actions button')].find(x=>x.textContent.trim()==='Chỉnh sửa nháp');if(!b)return false;b.click();return true;})()");
  if(!editingStarted)throw Error('R-V3-03 authorized edit button missing');
  await eventually("document.querySelector("+JSON.stringify(councilStageSel+" .cell-picker-trigger")+")!==null",
    'R-V3-03 authorized Council picker missing');
  const v4PopupEditable=await evaluate("(()=>{const stage=document.querySelector("+JSON.stringify(councilStageSel)+");const state=stage?.querySelector('.compact-stage-state');const b=state?.querySelector('button.cell-picker-trigger');if(!stage||!state||!b)return {ok:false,reason:'no authorized popup status editor'};b.scrollIntoView({block:'center',inline:'nearest'});const br=b.getBoundingClientRect(),st=getComputedStyle(b),dot=getComputedStyle(state,'::before'),arrow=getComputedStyle(b,'::after');const hit=x=>document.elementFromPoint(x,br.top+br.height/2)?.closest('button.cell-picker-trigger')===b;return {ok:st.display==='flex'&&br.height>=26&&br.height<=38&&st.borderTopWidth!=='0px'&&dot.content==='none'&&arrow.display==='block'&&hit(br.left+4)&&hit(br.right-4),width:br.width,height:br.height,ink:st.color,fill:st.backgroundColor,dot:dot.content,arrowColumn:arrow.gridColumnStart,hitLeft:hit(br.left+4),hitRight:hit(br.right-4)};})()");
  if(!v4PopupEditable.ok)throw Error('UI V4 real popup full-width hitbox: '+JSON.stringify(v4PopupEditable));
  const v4PopupEditableShot=await send('Page.captureScreenshot',{format:'png'});
  writeFileSync('hophdnd-v4-l2-after-popup-editable.png',Buffer.from(v4PopupEditableShot.data,'base64'));
  console.log('UI_V4_L2_POPUP_EDITABLE_CARET_HITBOX_PASS',JSON.stringify(v4PopupEditable));
  await evaluate("document.querySelector("+JSON.stringify(councilStageSel+" .cell-picker-trigger")+")?.click()");
  await eventually("document.querySelector('.cell-picker-popover:popover-open .cell-picker-option')!==null",
    'R-V3-03 actual Council choices did not open');
  const councilChoices=await evaluate("([...document.querySelectorAll('.cell-picker-popover:popover-open .cell-picker-option')].map(x=>({label:x.textContent.trim(),selected:x.getAttribute('aria-selected')==='true'})))");
  // Integrated L2 clear-policy + L3 authoritative catalog: *exactly* these
  // three Council statuses, no empty/alias/legacy choice (unless raw is current).
  const canonicalCouncilChoices=['Sở chưa trình','VP đang xử lý','Hoàn thành'];
  if(JSON.stringify(councilChoices.map(x=>x.label))!==JSON.stringify(canonicalCouncilChoices)||
      councilChoices.filter(x=>x.selected).length!==1||
      !councilChoices.some(x=>x.label==='Sở chưa trình'&&x.selected))
    throw Error('R-V3-03 integrated canonical Council options not EXACT: '+JSON.stringify(councilChoices));
  const v3ChoiceShot=await send('Page.captureScreenshot',{format:'png'});
  writeFileSync('hophdnd-pr95-v3-l1-popup-council-choices.png',Buffer.from(v3ChoiceShot.data,'base64'));
  const clicked=await evaluate("(()=>{const b=[...document.querySelectorAll('.cell-picker-popover:popover-open .cell-picker-option')].find(x=>x.textContent.trim()==='Hoàn thành');if(!b)return false;b.click();return true;})()");
  if(!clicked)throw Error('R-V3-03 cannot select canonical Hoàn thành');
  await eventually("document.querySelector("+JSON.stringify(councilStageSel+" .compact-stage-state")+")?.textContent.trim()==='Hoàn thành'",
    'R-V3-03 onUpdate did not apply Council completion');
  const updatedCouncilStages=await evaluate(stageValuesExpr);
  const patchNotice=await evaluate("(()=>{const row=document.querySelector("+JSON.stringify(councilStageSel)+")?.closest('tr');return {draft:!!row?.querySelector('.report-grid-id small'),notice:[...document.querySelectorAll('.pr95-full-preview [role=status]')].some(x=>x.textContent?.includes('Đã sửa dữ liệu giả trong bộ nhớ'))};})()");
  if(updatedCouncilStages.length!==3||
     updatedCouncilStages[0]!==originalCouncilStages[0]||
     updatedCouncilStages[1]!==originalCouncilStages[1]||
     updatedCouncilStages[2]!=='Hoàn thành'||!patchNotice.draft||!patchNotice.notice)
    throw Error('R-V3-03 canonical-only RAM patch failed: '+JSON.stringify({originalCouncilStages,updatedCouncilStages,patchNotice}));
  const v3CompletedShot=await send('Page.captureScreenshot',{format:'png'});
  writeFileSync('hophdnd-pr95-v3-l1-popup-completed.png',Buffer.from(v3CompletedShot.data,'base64'));
  await evaluate("(()=>{const b=[...document.querySelectorAll('dialog.report-detail-modal[open] .report-grid-actions button')].find(x=>x.textContent.trim()==='Về chế độ xem');b?.click();})()");
  await eventually("!document.querySelector("+JSON.stringify(councilStageSel+" .cell-picker-trigger")+")",
    'R-V3-03 did not return to view mode');
  const readAfter=await evaluate("document.querySelector("+JSON.stringify(councilStageSel+" .compact-stage-state")+")?.textContent.trim()");
  if(readAfter!=='Hoàn thành')throw Error('R-V3-03 canonical patch lost in read mode: '+readAfter);
  console.log('UI6_R02_GUEST_REPORT_DENIED_ADMIN_READONLY_AND_CANONICAL_PATCH_PASS',
    JSON.stringify({guestReportDenied:v6GuestDenied,readonlyCouncil,originalCouncilStages,updatedCouncilStages,patchNotice,councilChoices,
      realComponent:'ReportDetailGrid/CellPicker',storage:'synthetic RAM only',screenshots:3}));

  
  // L2 incremental REAL-Chromium two-tab witness. These are two separate
  // browser targets (not two Firebase SDK contexts): guest List and then
  // VERIFIED Emulator Google-admin Reports after an owner-seeded pointer swap.
  // This is READ-ONLY epoch coverage; same-admin edit/lease/CAS + lost-ACK
  // remain separate explicit harness requests, never claimed by this fixture.
  const twoTabConnections=[];
  const debuggerPort=new URL(tab.webSocketDebuggerUrl).port;
  async function makeUiTab(name,{waitForList=true}={}){
    const response=await fetch('http://127.0.0.1:'+debuggerPort+'/json/new?about:blank',
      {method:'PUT',signal:AbortSignal.timeout(5000)});
    if(!response.ok)throw Error('Could not create genuine Chrome tab '+name+': '+response.status);
    const target=await response.json();
    if(!target.id||!target.webSocketDebuggerUrl)throw Error('Tab '+name+' has no CDP target');
    const socket=new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((done,fail)=>{
      socket.addEventListener('open',done,{once:true});
      socket.addEventListener('error',fail,{once:true});
    });
    const pendingTab=new Map();let tabSeq=0;
    socket.addEventListener('message',event=>{
      const data=JSON.parse(event.data),entry=pendingTab.get(data.id);
      if(!entry)return;
      pendingTab.delete(data.id);
      data.error?entry.reject(Error(JSON.stringify(data.error))):entry.resolve(data.result);
    });
    const call=(method,params={})=>new Promise((resolve,reject)=>{
      const id=++tabSeq;pendingTab.set(id,{resolve,reject});
      socket.send(JSON.stringify({id,method,params}));
      setTimeout(()=>{if(pendingTab.has(id)){pendingTab.delete(id);
        reject(Error('Chrome tab '+name+' CDP timed out: '+method));}},16000);
    });
    const js=async expression=>{
      const result=await call('Runtime.evaluate',{
        expression,returnByValue:true,awaitPromise:true
      });
      if(result.exceptionDetails)throw Error('Chrome tab '+name+' JS error');
      return result.result?.value;
    };
    const until=async(expression,meaning)=>{
      for(let i=0;i<100;i++){
        if(await js(expression))return;
        await sleep(150);
      }
      throw Error('Two-tab '+name+' failed '+meaning);
    };
    twoTabConnections.push(socket);
    await call('Page.enable');
    await call('Runtime.enable');
    await call('Page.navigate',{url:'http://127.0.0.1:'+port+'/'});
    // UI6-R02 guest App shell has a corner login gear, not A01/A02.
    await until("document.querySelector('.v3-settings-menu summary')!==null",'App gear shell');
    if(waitForList){
      await until("document.querySelector('.item-data-table tbody')?.textContent?.includes('NQ01')===true&&"+
        "!document.querySelector('nav.primary-section-switcher')",
        'guest current-generation NQ01 without navigation');
    }
    return {id:target.id,name,js,until,call,socket};
  }
  try{
    const first=await makeUiTab('A'),second=await makeUiTab('B');
    if(first.id===second.id)throw Error('Two-tab CDP returned the same target');
    const newOp='pr95_browser_two_tab_epoch_20261030';
    const newGen='gen_'+newOp;
    const changed=firebaseRows.map((row,index)=>index===0
      ?{...row,displayCode:'BC77',documentKind:'BC',
        content:'Nội dung generation mới xác nhận ở hai tab',department:'Sở V2 thử nghiệm'}
      :row);
    const newer=Object.fromEntries(changed.map(row=>[row.recordId,row]));
    const ownerHeaders={Authorization:'Bearer owner','Content-Type':'application/json'};
    const putFixture=async(path,value)=>{
      const result=await fetch(EMULATOR_DB+path+'.json?ns='+EMULATOR_NAMESPACE,{
        method:'PUT',headers:ownerHeaders,body:JSON.stringify(value),
        signal:AbortSignal.timeout(8000)
      });
      if(!result.ok)throw Error('Cannot stage two-tab Emulator fixture '+path+': '+result.status);
    };
    // Stage the immutable generation before flipping the active pointer,
    // exactly as the source subscribers expect. A privileged fixture PUT is
    // NOT a CAS test and is never described as one.
    await putFixture('/hdnd/datasetV2/generations/'+newGen+'/items',newer);
    await putFixture('/hdnd/datasetV2/permissions/'+newGen,{columns:{}});
    await putFixture('/hdnd/datasetV2/active',{
      generationId:newGen,operationId:newOp,revision:2,
      rowCount:changed.length,digest:'b'.repeat(64)
    });
    await Promise.all([first,second].map(async side=>{
      await side.until("document.querySelector('.item-data-table tbody')?.textContent?.includes('BC77')===true",
        'new active-generation record BC77');
      const view=await side.js(`(()=>{
        const rows=[...document.querySelectorAll('.item-data-table tbody tr')];
        return {rows:rows.length,newItem:rows.some(r=>r.textContent?.includes('BC77')&&
          r.textContent?.includes('Nội dung generation mới xác nhận ở hai tab')),
          oldItem:rows.some(r=>r.textContent?.includes('NQ01'))};
      })()`);
      if(view.rows!==54||!view.newItem||view.oldItem)
        throw Error('Two-tab '+side.name+' stale List: '+JSON.stringify(view));
      // Report is never a guest route in V6. Sign in through the original
      // pages-test real Auth Emulator SDK hook for a VERIFIED Google admin,
      // then require both nav cards and the report of the switched epoch.
      await side.until("typeof window.__pr95EmulatorGoogleAdminSignIn==='function'",
        'real Emulator admin SDK hook');
      const credentials=await side.js("window.__pr95EmulatorGoogleAdminSignIn()");
      if(credentials?.email!=='cavoixanh638@gmail.com'||
        !credentials?.emailVerified||!credentials?.providerIds?.includes('google.com'))
        throw Error('Two-tab Report requires verified Emulator Google admin: '+side.name);
      await side.until("document.querySelectorAll('nav.primary-section-switcher button.primary-section-card').length===3",
        'verified admin three navigation cards');
      await side.js("document.querySelectorAll('nav.primary-section-switcher button.primary-section-card')[0].click()");
      await side.until("document.querySelector('.report-table tbody')?.textContent?.includes('Sở V2 thử nghiệm')===true",
        'verified admin Report from new active generation');
      const tables=await side.js("document.querySelectorAll('.report-surface .report-table').length");
      if(tables!==5)throw Error('Two-tab verified admin Reports count '+tables);
    }));
    console.log('BROWSER_TWO_REAL_TABS_READ_SWITCH_PASS',JSON.stringify({
      distinctChromeTargets:true,firstTab:first.id,secondTab:second.id,
      previousGeneration:SMOKE_GENERATION,nextGeneration:newGen,
      currentRowsPerTab:54,reportedDepartment:'Sở V2 thử nghiệm',
      scope:'guest List epoch switch then verified Emulator Google admin Reports; NOT admin write/lease/lost ACK'
    }));
  }finally{
    for(const socket of twoTabConnections)socket.close();
  }

  // L2 Excel-only UI journey, ONE real Chrome tab authenticated through the
  // Auth Emulator Google-provider SDK bridge. Other lanes own two-tab CAS
  // and application/network ACK-loss investigations.
  const adminE2eDir=mkdtempSync(join(tmpdir(),'pr95-admin-ui-e2e-'));
  const adminTargets=[];
  try{
    const adminOwnerHeaders={Authorization:'Bearer owner','Content-Type':'application/json'};
    const rootSeed={hdnd:{
      items:Object.fromEntries(firebaseRows.slice(0,2).map(item=>[item.recordId,item])),
      permissions:{columns:{}},
      control:{revision:1,editingLocked:false,changedAt:new Date().toISOString()},
      freezeControl:{mode:'FROZEN',revision:1,epoch:1,actor:'pr95-seed',
        changedAt:Date.now()-10000,deadline:0,closedAt:Date.now()-9000}
    }};
    const rootPut=await fetch(EMULATOR_ROOT,{
      method:'PUT',headers:adminOwnerHeaders,body:JSON.stringify(rootSeed),
      signal:AbortSignal.timeout(10000)
    });
    if(!rootPut.ok)throw Error('Cannot seed FROZEN legacy root in test Emulator: '+rootPut.status);
    const adminA=await makeUiTab('Excel admin',{waitForList:false});
    adminTargets.push(adminA);
    const adminIdentity=[];
    for(const side of adminTargets){
      await side.until("typeof window.__pr95EmulatorGoogleAdminSignIn==='function'",
        'Emulator Google-admin SDK hook');
      const credentials=await side.js("window.__pr95EmulatorGoogleAdminSignIn()");
      if(!credentials?.uid||credentials.email!=='cavoixanh638@gmail.com'||
        !credentials.emailVerified||!credentials.providerIds?.includes('google.com'))
        throw Error('Wrong Google Emulator SDK identity in '+side.name+': '+JSON.stringify(credentials));
      adminIdentity.push({tabId:side.id,...credentials});
      await side.until("document.querySelector('.options-menu summary[aria-label=\"Cài đặt\"]')!==null",
        'authenticated admin settings');
    }
    console.log('BROWSER_EXCEL_ADMIN_AUTH_PASS',JSON.stringify({
      targetId:adminA.id,identity:adminIdentity[0],
      source:'real Auth Emulator SDK signInWithCredential',
      notProductionGoogleLogin:true
    }));
    // V4 L3 tests the ACTUAL App with a verified Google-provider admin on
    // local Auth + RTDB Emulators, independently from synthetic full preview.
    await adminA.until("[...document.querySelectorAll('.v3-settings-menu .options-popover button')].some(b=>b.textContent.trim()==='Hiện mã khu vực')",
      'verified admin-only region toggle');
    const referenceDefault=await adminA.js(`(()=>{
      const button=[...document.querySelectorAll('.v3-settings-menu .options-popover button')]
        .find(b=>b.textContent.trim()==='Hiện mã khu vực');
      return !!button&&button.getAttribute('aria-pressed')==='false'&&
        !document.querySelector('[data-ui-reference-layer]')&&
        !document.querySelector('[data-ui-reference-active]');
    })()`);
    if(!referenceDefault)throw Error('UI V4 L3 App admin reference codes must default OFF');
    await adminA.js(`(()=>{
      document.querySelector('.v3-settings-menu > summary').click();
      const advanced=document.querySelector('.v3-settings-menu .settings-menu-advanced');
      if(!advanced)throw Error('Advanced diagnostics section missing');
      advanced.open=true;
      [...document.querySelectorAll('.v3-settings-menu .options-popover button')]
        .find(b=>b.textContent.trim()==='Hiện mã khu vực').click();
    })()`);
    await adminA.until("!!document.querySelector('[data-ui-reference-layer]')",
      'real App admin hover reference layer');
    const appCodes={codes:[],hasAdminToggle:false,nonblocking:true};
    for(const [code,selector] of [
      ['A01','.primary-section-switcher [data-ui-reference-nav=overview]'],
      ['A02','.primary-section-switcher [data-ui-reference-nav=items]'],
      ['A03','.v3-settings-menu > summary']]){
      const point=await adminA.js(`(()=>{
        const el=document.querySelector(${JSON.stringify(selector)});
        el.scrollIntoView({block:'center',inline:'nearest'});
        const r=el.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};
      })()`);
      await adminA.call('Input.dispatchMouseEvent',{type:'mouseMoved',...point});
      await adminA.until("!!document.querySelector('[data-ui-ref-code="+code+"]')",
        'semantic hover code '+code);
      const observed=await adminA.js(`(()=>{
        const layer=document.querySelector('[data-ui-reference-layer]');
        const badge=layer?.querySelector('[data-ui-ref-code]');
        const copy=badge?.querySelector('.ui-reference-copy');
        return {code:badge?.dataset.uiRefCode,
          hasAdminToggle:!!document.querySelector('.v3-settings-menu .ui-reference-toggle[aria-pressed=true]'),
          nonblocking:!!layer&&getComputedStyle(layer).pointerEvents==='none'&&
            [...layer.querySelectorAll('*')].every(node=>getComputedStyle(node).pointerEvents===
              (node.classList.contains('ui-reference-copy')?'auto':'none')),
          copyLabel:copy?.getAttribute('aria-label'),
          badgeCount:document.querySelectorAll('[data-ui-ref-code]').length};
      })()`);
      if(observed.code!==code||!observed.hasAdminToggle||!observed.nonblocking||
        observed.copyLabel!=='Sao chép mã '+code||observed.badgeCount!==1)
        throw Error('Admin hover reference/copy regression: '+JSON.stringify(observed));
      appCodes.codes.push(observed.code);appCodes.hasAdminToggle=observed.hasAdminToggle;
      appCodes.nonblocking=appCodes.nonblocking&&observed.nonblocking;
    }
    await adminA.js(`(()=>{
      document.querySelector('.v3-settings-menu > summary').click();
      const advanced=document.querySelector('.v3-settings-menu .settings-menu-advanced');
      if(!advanced)throw Error('Advanced diagnostics section missing');
      advanced.open=true;
      [...document.querySelectorAll('.v3-settings-menu .options-popover button')]
        .find(b=>b.textContent.trim()==='Hiện mã khu vực').click();
    })()`);
    await adminA.until("!document.querySelector('[data-ui-reference-layer]')",
      'real App admin overlay fully unmounted after toggle');
    console.log('PR95_UI_V4_L3_REAL_APP_ADMIN_ON_OFF_PASS',JSON.stringify({
      codes:appCodes.codes,defaultHidden:referenceDefault,pointerEventsNone:appCodes.nonblocking,
      emulatorOnly:true}));
    const headers=[
      'Mã nội dung','STT','Nội dung trình','Sở, ngành','Loại VB',
      'Cấp cho ý kiến Thành ủy','Tiến độ xin ý kiến Thành ủy',
      'Trình HĐND xây dựng NQ','Trình HĐND ban hành NQ',
      'Chuyên viên','Phòng','Lãnh đạo VP','Lãnh đạo UBND',
      'Tiến độ hiện tại','Ghi chú'
    ];
    const makeXlsx=(name,variant)=>{
      const workbook=XLSX.utils.book_new();
      const sheet=XLSX.utils.aoa_to_sheet([headers,
        ['NQ90',1,'PR95 '+variant+' nghị quyết','Sở QA '+variant,'QPPL',
          '','','','','Chuyên viên QA','Phòng QA','','','Sở đang thực hiện','Ghi chú '+variant],
        ['BC91',2,'PR95 '+variant+' báo cáo','Sở QA '+variant,'BC',
          '','','','','Chuyên viên QA','Phòng QA','','','Sở đang thực hiện','Ghi chú '+variant]]);
      XLSX.utils.book_append_sheet(workbook,sheet,'DATA_AO');
      const file=join(adminE2eDir,name);
      writeFileSync(file,XLSX.write(workbook,{type:'buffer',bookType:'xlsx'}));
      return file;
    };
    const initialXlsx=makeXlsx('pr95-initial.xlsx','INITIAL');
    const replaceXlsx=makeXlsx('pr95-replacement.xlsx','REPLACE');
    const clickText=async(side,selector,fragment)=>{
      const clicked=await side.js(`(()=>{
        const el=[...document.querySelectorAll(${JSON.stringify(selector)})]
          .find(x=>x.textContent?.includes(${JSON.stringify(fragment)}));
        if(!el||el.disabled)return false;el.click();return true;
      })()`);
      if(!clicked){
        const snapshot=await side.js(`(()=>{
          const el=[...document.querySelectorAll(${JSON.stringify(selector)})]
            .find(x=>x.textContent?.includes(${JSON.stringify(fragment)}));
          const panel=document.querySelector('section[aria-label="Thử nghiệm thế hệ Firebase"]');
          return {found:!!el,disabled:el?.disabled??null,
            panelText:panel?.innerText?.slice(0,1000)??null,
            notices:[...document.querySelectorAll('[role="alert"],[role="status"]')]
              .map(x=>x.innerText?.slice(0,160)).slice(-12)};
        })()`);
        console.error('PR95_ADMIN_UI_BLOCKER_DIAGNOSTIC',JSON.stringify({
          tab:side.name,action:fragment,selector,...snapshot
        }));
        // Best effort only; a failing CDP screenshot must never obscure the
        // original disabled button/state cause (the prior CI timed out here).
        try{
          const shot=await Promise.race([
            side.call('Page.captureScreenshot',{format:'png'}),
            sleep(2500).then(()=>null)
          ]);
          if(shot?.data)writeFileSync('hophdnd-pr95-admin-ui-blocker.png',
            Buffer.from(shot.data,'base64'));
        }catch(e){
          console.warn('PR95_ADMIN_UI_SCREENSHOT_NONFATAL',String(e));
        }
        throw Error(side.name+' cannot click '+fragment+' within '+selector+
          ' diagnostic='+JSON.stringify(snapshot));
      }
    };
    const enter=async(side,selector,value)=>{
      const focus=await side.js(`(()=>{
        const el=document.querySelector(${JSON.stringify(selector)});
        if(!el||el.disabled)return false;el.focus();el.select?.();return document.activeElement===el;
      })()`);
      if(!focus)throw Error(side.name+' cannot focus '+selector);
      await side.call('Input.insertText',{text:value});
      await side.until(`document.querySelector(${JSON.stringify(selector)})?.value===${JSON.stringify(value)}`,
        'controlled input value '+selector);
    };
    const upload=async(side,filename)=>{
      const {root}=await side.call('DOM.getDocument',{depth:1});
      const {nodeId}=await side.call('DOM.querySelector',{
        nodeId:root.nodeId,selector:'.business-excel-review input[type=file]'
      });
      if(!nodeId)throw Error(side.name+' no real business Excel file input');
      await side.call('DOM.setFileInputFiles',{nodeId,files:[filename]});
      await side.until("document.querySelector('.business-excel-review [role=status]')?.textContent?.includes('Đã chọn:')===true",
        'A-O file selected');
      await side.js(`(()=>{
        const el=document.querySelector('.business-excel-review select');
        if(!el)return false;const setter=Object.getOwnPropertyDescriptor(
          HTMLSelectElement.prototype,'value').set;
        setter.call(el,'DATA_AO');el.dispatchEvent(new Event('change',{bubbles:true}));return true;
      })()`);
      await side.until("document.querySelector('.business-excel-review select')?.value==='DATA_AO'",
        'explicit workbook sheet selection');
      await clickText(side,'.business-excel-review button','Kiểm tra toàn bộ file');
      await side.until("document.querySelector('section[aria-label=\"Bản xem trước chưa áp dụng\"]')!==null",
        'real file parsed/previewed');
    };
    const openTransfer=async side=>{
      // V3 renders the gear for guests too. A Google SDK sign-in is not yet
      // verified admin readiness: common profile, epoch and connected state
      // must all have passed before any admin-only menu item is rendered.
      // Wait for the *real* admin menu, never bypass or replace that guard.
      await side.until("[...document.querySelectorAll('header.v3-shell-topbar .options-popover button')].some(b=>b.textContent.trim()==='Tài khoản')",
        'verified V3 administrator tools (not the guest login menu)');
      await clickText(side,'.options-menu summary','⚙');
      await clickText(side,'.options-popover button','Tài khoản');
      await side.until("document.querySelector('.settings-hub-tabs')!==null",'admin settings tabs');
      await clickText(side,'.settings-hub-tabs button','Excel · Nhập/Xuất');
      await side.until("document.querySelector('.business-excel-review')!==null",
        'business Excel importer visible');
    };
    const ownerValue=async path=>{
      const response=await fetch(EMULATOR_DB+path+'.json?ns='+EMULATOR_NAMESPACE,{
        headers:{Authorization:'Bearer owner'},signal:AbortSignal.timeout(8000)});
      if(!response.ok)throw Error('Cannot verify real Emulator server '+path+' HTTP '+response.status);
      return response.json();
    };
    const operationCounts=async()=>{
      const v2=await ownerValue('/hdnd/datasetV2');
      return {active:v2?.active??null,
        operations:Object.keys(v2?.operations??{}),
        generations:Object.keys(v2?.generations??{})};
    };
    const stagedId=async side=>{
      // The App does not permit staging while the Firebase profile, current
      // generation, in-flight workspace refresh or stale draft is unsettled.
      // Wait for those guards rather than clicking a transient disabled UI.
      const selector='section[aria-label="Thử nghiệm thế hệ Firebase"] button';
      for(let i=0;i<100;i++){
        if(await side.js(`[...document.querySelectorAll(${JSON.stringify(selector)})]
          .some(x=>x.textContent?.includes('Ghi staging, đọc lại')&&!x.disabled)`))break;
        await sleep(120);
      }
      await clickText(side,selector,'Ghi staging, đọc lại và sao lưu thử nghiệm');
      await side.until("document.querySelector('section[aria-label=\"Xem trước dữ liệu staging\"] code')?.textContent?.includes(' V2 ')===true || document.querySelector('section[aria-label=\"Xem trước dữ liệu staging\"] code')?.textContent?.startsWith('THAY ')===true",
        'readback staging and confirmation');
      const text=await side.js("document.querySelector('section[aria-label=\"Xem trước dữ liệu staging\"] code')?.textContent");
      const op=text?.split(' ')[text.startsWith('THAY ')?1:3];
      if(!/^excel_[A-Za-z0-9_]{12,80}$/.test(op))throw Error('Invalid UI staged operationId '+text);
      return {text,op};
    };
    const verifyCommit=async(op,before,label)=>{
      const after=await operationCounts();
      const expectedRevision=(before.active?.revision??0)+1;
      if(after.active?.operationId!==op||after.active.revision!==expectedRevision||
        after.operations.filter(x=>x===op).length!==1||
        after.operations.length!==before.operations.length+1||
        after.generations.length!==before.generations.length+1)
        throw Error(label+' did not commit exactly once on Emulator server: '+JSON.stringify({before,after}));
      return after;
    };
    const takeShot=async(label)=>{
      try{
        const shot=await Promise.race([
          adminA.call('Page.captureScreenshot',{format:'png'}),
          sleep(3000).then(()=>null)
        ]);
        if(shot?.data){
          const file='hophdnd-pr95-excel-'+label+'.png';
          const bytes=Buffer.from(shot.data,'base64');
          writeFileSync(file,bytes);
          // Existing L1-owned workflow already uploads these two standard
          // screenshot paths. Preserve the actual initial UNKNOWN screen as
          // the failure artifact without modifying the workflow/runner.
          if(label==='initial-blocked')writeFileSync('hophdnd-ui-smoke-failure.png',bytes);
          if(label==='restore')writeFileSync('hophdnd-ui-smoke-pass.png',bytes);
          console.log('BROWSER_EXCEL_SCREENSHOT_SAVED',file);
        }else console.warn('BROWSER_EXCEL_SCREENSHOT_SKIPPED',label,'CDP timeout');
      }catch(e){console.warn('BROWSER_EXCEL_SCREENSHOT_SKIPPED',label,String(e));}
    };
    const assertUiCommitted=async(label,operationId)=>{
      let last=null;
      for(let attempt=0;attempt<115;attempt++){
        last=await adminA.js(`(()=>{
          const panel=document.querySelector('section[aria-label="Thử nghiệm thế hệ Firebase"]');
          const statuses=[...document.querySelectorAll('p[aria-label^="Trạng thái thao tác"]')];
          return {status:statuses.map(x=>x.innerText),messages:[...panel?.querySelectorAll('p[role="status"],p[role="alert"]')??[]].map(x=>x.innerText),
            panel:panel?.innerText.slice(-1000)??null,
            ready:!!panel,buttons:[...panel?.querySelectorAll('button')??[]].map(x=>({text:x.textContent.trim(),disabled:x.disabled}))};
        })()`);
        if(last.status.some(x=>x.includes('ĐÃ COMMIT')))return last;
        // Other status values can be transient; allow the documented
        // application to resolve operationId and render the final result.
        await sleep(180);
      }
      const server=await operationCounts();
      throw Error('REAL_UI_'+label+'_STATUS_NOT_CONFIRMED '+JSON.stringify({
        operationId,ui:last,server
      }));
    };
    await openTransfer(adminA);
    await upload(adminA,initialXlsx);
    await adminA.until("document.querySelector('section[aria-label=\"Thử nghiệm thế hệ Firebase\"]')?.textContent?.includes('Kích hoạt V2 lần đầu')===true",
      'initial activation UI on FROZEN legacy');
    const initial=await stagedId(adminA);
    const initialCandidate=JSON.parse(await ownerValue('/hdnd/datasetV2/candidates/'+initial.op));
    const initialRows=Object.values(initialCandidate.items??{});
    if(initialRows.length!==2||
      initialRows.some(row=>Object.hasOwn(row,'partyMeeting')||Object.hasOwn(row,'examined'))||
      !initialRows.some(row=>row.content==='PR95 INITIAL nghị quyết'))
      throw Error('V2 staging still contains legacy P/Q or did not preserve parsed A–O Excel content.');
    console.log('BROWSER_EXCEL_AO_V2_PAYLOAD_CANONICAL_PASS',JSON.stringify({
      operationId:initial.op,serverRows:initialRows.length,
      keys:Object.keys(initialRows[0]),nonemptyLegacyDropped:false
    }));
    const initialBefore=await operationCounts();
    await enter(adminA,'input[aria-label="Xác nhận kích hoạt V2 lần đầu"]',initial.text);
    await clickText(adminA,'section[aria-label="Thử nghiệm thế hệ Firebase"] button',
      'Kích hoạt V2 lần đầu bằng CAS');
    const checkLiveListReport=async(stage,expectedContent,expectedDepartment)=>{
      // The application intentionally disables the main navigation while
      // inside Excel settings. Use the visible "Về chế độ xem" UI action,
      // rather than bypassing React's disabled tab buttons.
      if(await adminA.js("document.querySelector('.nav-tabs button')?.disabled===true")){
        await clickText(adminA,'.card-header button','Về chế độ xem');
        await adminA.until("document.querySelector('.nav-tabs button')?.disabled===false",
          stage+' leave Excel settings through real UI');
      }
      await clickText(adminA,'.nav-tabs button','Danh sách các ND trình HĐND');
      await adminA.until(`document.querySelector('.item-data-table tbody')?.textContent?.includes(${JSON.stringify(expectedContent)})===true`,
        stage+' current List records');
      const list=await adminA.js(`(()=>{
        const rows=[...document.querySelectorAll('.item-data-table tbody tr')];
        return {count:rows.length,codes:rows.map(row=>row.textContent?.slice(0,150)),
          content:document.querySelector('.item-data-table tbody')?.textContent??''};
      })()`);
      if(list.count!==2||!list.content.includes(expectedContent)||
        !list.content.includes('NQ90')||!list.content.includes('BC91'))
        throw Error('LIVE_LIST_'+stage+'_MISMATCH '+JSON.stringify(list));
      await takeShot(stage.toLowerCase()+'-list');
      await clickText(adminA,'.nav-tabs button','Báo cáo tổng hợp');
      await adminA.until(`[...document.querySelectorAll('.report-table tbody')].some(x=>x.textContent?.includes(${JSON.stringify(expectedDepartment)}))`,
        stage+' current Report totals');
      const report=await adminA.js(`(()=>{
        const tables=[...document.querySelectorAll('.report-table')];
        return {tables:tables.length,rows:tables.map(t=>t.querySelectorAll('tbody tr').length),
          groups:tables.map(t=>t.querySelector('tbody')?.textContent?.slice(0,230))};
      })()`);
      if(report.tables<1||!report.groups.some(x=>x?.includes(expectedDepartment))||
        !report.groups.some(x=>x?.includes('2')))
        throw Error('LIVE_REPORT_'+stage+'_MISMATCH '+JSON.stringify(report));
      await takeShot(stage.toLowerCase()+'-report');
      console.log('BROWSER_EXCEL_'+stage+'_LIVE_LIST_REPORT_PASS',JSON.stringify({
        listRows:list.count,reportTables:report.tables,reportGroup:expectedDepartment,
        expectedContent,source:'live Chrome App reading active RTDB generation'
      }));
    };
    let initialBlocked=null;
    let initialAfter=null;
    try{
      await assertUiCommitted('INITIAL',initial.op);
      initialAfter=await verifyCommit(initial.op,initialBefore,'initial CAS');
      const initialV2=await ownerValue('/hdnd/datasetV2/generations/'+initialAfter.active.generationId+'/items');
      if(Object.keys(initialV2??{}).length!==2||
        !Object.values(initialV2).some(x=>x.content==='PR95 INITIAL nghị quyết'))
        throw Error('Initial generation not stored as parsed Excel business rows');
      console.log('BROWSER_EXCEL_INITIAL_UI_CAS_PASS',JSON.stringify({
        operationId:initial.op,revision:initialAfter.active.revision,
        serverRows:Object.keys(initialV2).length,backupVerified:true
      }));
      await takeShot('initial');
    }catch(error){
      const server=await operationCounts();
      console.error('BROWSER_EXCEL_FUNCTIONS_EMULATOR_DIAGNOSTIC',emulatorOutput.slice(-9500));
      console.error('BROWSER_EXCEL_INITIAL_UI_BLOCKED',JSON.stringify({
        operationId:initial.op,cause:String(error),server,
        noAutomaticRetry:true,noPrivilegedCasFallback:true
      }));
      await takeShot('initial-blocked');
      throw error; // Real UI CAS only: never substitute a privileged fixture.
    }
    await checkLiveListReport('INITIAL',
      'PR95 INITIAL nghị quyết','Sở QA INITIAL');
    await openTransfer(adminA);
    await adminA.until("document.querySelector('section[aria-label=\"Thử nghiệm thế hệ Firebase\"]')?.textContent?.includes('Thay dữ liệu theo thế hệ')===true",
      'active V2 switched in UI');
    await upload(adminA,replaceXlsx);
    const replacement=await stagedId(adminA);
    const replacementBefore=await operationCounts();
    await enter(adminA,'input[aria-label="Xác nhận thay thế toàn bộ"]',replacement.text);
    await clickText(adminA,'section[aria-label="Thử nghiệm thế hệ Firebase"] button',
      'Chuyển thế hệ bằng CAS');
    let replacementBlocked=null;
    try{
      await assertUiCommitted('REPLACE',replacement.op);
      const replacementAfter=await verifyCommit(replacement.op,replacementBefore,'replacement CAS');
      const replacementV2=await ownerValue('/hdnd/datasetV2/generations/'+replacementAfter.active.generationId+'/items');
      if(Object.keys(replacementV2??{}).length!==2||
        !Object.values(replacementV2).some(x=>x.content==='PR95 REPLACE nghị quyết'))
        throw Error('Replacement generation did not contain new Excel rows');
      console.log('BROWSER_EXCEL_REPLACEMENT_UI_CAS_PASS',JSON.stringify({
        operationId:replacement.op,revision:replacementAfter.active.revision,
        serverRows:Object.keys(replacementV2).length,backupVerified:true
      }));
      await takeShot('replacement');
    }catch(error){
      const server=await operationCounts();
      console.error('BROWSER_EXCEL_REPLACEMENT_UI_BLOCKED',JSON.stringify({
        operationId:replacement.op,cause:String(error),server,
        noAutomaticRetry:true,noPrivilegedCasFallback:true
      }));
      await takeShot('replacement-blocked');
      throw error; // A replace failure must not create a synthetic generation.
    }
    await checkLiveListReport('REPLACEMENT',
      'PR95 REPLACE nghị quyết','Sở QA REPLACE');
    await openTransfer(adminA);
    await enter(adminA,'input#v2-operation-lookup',replacement.op);
    await clickText(adminA,'section[aria-label="Thử nghiệm thế hệ Firebase"] button',
      'Tra cứu trạng thái operationId');
    const restoreOp='restore_pr95_excel_ui_20261030';
    await adminA.until("document.querySelector('input[aria-label=\"Mã khôi phục mới\"]')!==null",
      'restore UI from saved replacement backup');
    await enter(adminA,'input[aria-label="Mã khôi phục mới"]',restoreOp);
    await enter(adminA,'input[aria-label="Xác nhận khôi phục"]','KHOI PHUC '+restoreOp);
    const restoreBefore=await operationCounts();
    await clickText(adminA,'section[aria-label="Thử nghiệm thế hệ Firebase"] button',
      'Khôi phục bằng CAS');
    let restoreBlocked=null;
    try{
      await assertUiCommitted('RESTORE',restoreOp);
      const restoreAfter=await verifyCommit(restoreOp,restoreBefore,'restore CAS');
      const restoredV2=await ownerValue('/hdnd/datasetV2/generations/'+restoreAfter.active.generationId+'/items');
      if(Object.keys(restoredV2??{}).length!==2||
        !Object.values(restoredV2).some(x=>x.content==='PR95 INITIAL nghị quyết'))
        throw Error('Restored generation did not reproduce original Excel content');
      console.log('BROWSER_EXCEL_RESTORE_UI_CAS_PASS',JSON.stringify({
        operationId:restoreOp,revision:restoreAfter.active.revision,
        serverRows:Object.keys(restoredV2).length,restoredFrom:replacement.op
      }));
      await takeShot('restore');
      await checkLiveListReport('RESTORE','PR95 INITIAL nghị quyết','Sở QA INITIAL');
    }catch(error){
      const server=await operationCounts();
      restoreBlocked=String(error);
      console.error('BROWSER_EXCEL_RESTORE_UI_BLOCKED',JSON.stringify({
        operationId:restoreOp,reason:restoreBlocked,active:server.active,
        noAutomaticRetry:true
      }));
      await takeShot('restore-blocked');
    }
    if(initialBlocked||replacementBlocked||restoreBlocked)
      throw Error('PR95_REAL_EXCEL_UI_JOURNEY_INCOMPLETE '+JSON.stringify({
        initial:initialBlocked?'BLOCKED':'PASS',
        replacement:replacementBlocked?'BLOCKED':'PASS',
        restore:restoreBlocked?'BLOCKED':'PASS',
        fixtures:'disposable demo Emulator only; no skipped CAS marked PASS'
      }));
  }finally{
    for(const t of adminTargets)t.socket.close();
    rmSync(adminE2eDir,{recursive:true,force:true,maxRetries:6,retryDelay:120});
  }

  if(forbiddenNetwork.length)throw Error('Production/Sheets network access detected: '+JSON.stringify(forbiddenNetwork));
  await verifyExclusiveRules('after-browser-smoke');
  console.log('BROWSER_SMOKE_PASS: real Firebase Emulator V2 List/Report, guest-only controls, column search and UI regressions.');
}catch(error){
  // Do not overwrite the actual Excel admin-screen failure already captured
  // under the workflow's standard artifact path with an unrelated CDP tab.
  let preservedExcelFailure=false;
  try{preservedExcelFailure=statSync('hophdnd-ui-smoke-failure.png').isFile();}catch{}
  if(!preservedExcelFailure){
    try{if(ws?.readyState===WebSocket.OPEN){
      const shot=await Promise.race([
        send('Page.captureScreenshot',{format:'png'}),
        sleep(2500).then(()=>null)
      ]);
      if(shot?.data)writeFileSync('hophdnd-ui-smoke-failure.png',
        Buffer.from(shot.data,'base64'));
    }}catch{}
  }
  console.error('BROWSER_SMOKE_FAIL:',error);process.exitCode=1;
}finally{
  for(const p of pending.values())p.reject?.(Error('closing browser'));
  if(ws)ws.close();
  if(chrome)chrome.kill('SIGKILL');
  server.close();
  if(emulator&&emulator.exitCode===null){
    if(process.platform==='win32'&&emulator.pid)
      spawnSync('taskkill',['/PID',String(emulator.pid),'/T','/F'],{stdio:'ignore'});
    else emulator.kill('SIGTERM');
  }
  try{rmSync(userDir,{recursive:true,force:true,maxRetries:8,retryDelay:120});}
  catch(error){if(!['EPERM','EBUSY'].includes(error.code))throw error;
    console.warn('CHROME_PROFILE_CLEANUP_PENDING',error.code);}
  rmSync(emulatorConfigDir,{recursive:true,force:true,maxRetries:8,retryDelay:120});
}
