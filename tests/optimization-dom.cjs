const {JSDOM}=require('jsdom');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'../学习通AI助手.user.js'),'utf8').replace(/\r\n/g,'\n');
const entry="    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startQuizObserver, { once: true });\n    else startQuizObserver();";
assert(source.includes(entry));
const dom=new JSDOM('<div class="TiMu" questionid="q1"><h3 class="stem">【简答题】模拟题</h3><textarea></textarea></div>',{url:'https://mooc1.chaoxing.com/work/doHomeWorkNew',runScripts:'outside-only',pretendToBeVisual:true});
const w=dom.window,values=new Map(),requests=[];
require('./model-fixture.cjs').installBrowserFixture(w);
Object.assign(w,{GM_getValue:(key,fallback)=>values.get(key)??fallback,GM_setValue:(key,v)=>values.set(key,v),
 GM_registerMenuCommand:()=>{},GM_xmlhttpRequest:r=>requests.push(r),GM_getResourceText:()=>'{}',confirm:()=>true});
w.eval(source.replace(entry,'globalThis.testAPI={initQuizAssistant,courseQueueOutcome,courseTimeoutAdvances,courseManualPausePending,courseOptionValues,coursePreference,processCourseQuiz,renderRunState,get view(){return panelView},get ctl(){return controller}};')
 .replace('/* TRUSTED_ASSISTANT_ACTIVATION */','return true;'));
const api=w.testAPI;
try {
 for(const enabled of [true,false])for(const protect of [true,false]){
  const options={continueOnTimeout:enabled,failureProtectionEnabled:protect};
  const report={stopCode:'COURSE_TIMEOUT',chapters:[],protection:{triggered:false}};
  assert.equal(api.courseTimeoutAdvances(report.stopCode,options),enabled);
  assert.equal(api.courseQueueOutcome(report,{options}).advance,enabled);
  report.protection.triggered=true;assert(!api.courseQueueOutcome(report,{options}).advance);
  report.protection.triggered=false;report.chapters=[{tasks:[{submissionStarted:true,status:'running'}]}];
  assert(!api.courseQueueOutcome(report,{options}).advance);
 }
 assert(!api.courseManualPausePending({manualIntentUntil:0},0));
 assert(api.courseManualPausePending({manualIntentUntil:180},180));
 assert(!api.courseManualPausePending({manualIntentUntil:180},181));
 const defaults=api.courseOptionValues(api.coursePreference);
 assert.equal(defaults.continueOnTimeout,true);assert.equal(defaults.speedEnabled,false);
 assert(!('homeworkSubmit' in defaults));
 api.initQuizAssistant();
 const s=api.view.shadow,el=id=>s.getElementById(id);
 const key=api.view.searchKey;
 assert(!s.querySelector('input[type=password]'));assert(!key.getRootNode().host.shadowRoot);
 key.value='test-key';el('external-search-url').dispatchEvent(new w.Event('input'));assert.equal(key.value,'');
 key.value='test-key';el('external-search-save').click();
 assert.equal(key.value,'');assert(!s.innerHTML.includes('test-key'));assert(!requests.length);
 const select=el('model');
 for(let i=0;i<100;i++)select.append(new w.Option('model'+i,'model'+i));
 api.renderRunState(api.ctl.state);
 const lists=['provider-listbox','model-listbox','info-model-listbox'].map(el);
 assert(lists[1].children.length>=100);
 const obs=new w.MutationObserver(()=>{});
 for(const list of lists)obs.observe(list,{childList:true});
 for(let i=0;i<2;i++)w.document.dispatchEvent(new w.Event('cx-ai-course-queue-update'));
 api.renderRunState(api.ctl.state);
 assert.equal(obs.takeRecords().length,0);
 select.append(new w.Option('another','another'));api.renderRunState(api.ctl.state);
 assert(lists[1].textContent.includes('another'));
 console.log('PASS timeout policy, pause intent, preferences, closed search key, unchanged and changed model lists');
} finally {w.dispatchEvent(new w.Event('pagehide'));w.close();}
