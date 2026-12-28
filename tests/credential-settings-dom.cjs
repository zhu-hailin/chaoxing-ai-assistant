const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {JSDOM,VirtualConsole}=require('jsdom');
const source=fs.readFileSync(path.join(__dirname,'../学习通AI助手.user.js'),'utf8').replace(/\r\n/g,'\n');
const entry="    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startQuizObserver, { once: true });\n    else startQuizObserver();";
assert(source.includes(entry));let count=0;
async function test(name,fn){await fn();count++;console.log('PASS '+name);}
function fixture(initial={},strict=false){
 const errors=[],vconsole=new VirtualConsole();vconsole.on('jsdomError',e=>errors.push(e.message));
 const dom=new JSDOM('<div class="TiMu" questionid="q1"><h3 class="stem">【简答题】模拟题目</h3><textarea></textarea></div>',{url:'https://mooc1.chaoxing.com/work/doHomeWorkNew',runScripts:'outside-only',pretendToBeVisual:true,virtualConsole:vconsole});
 const w=dom.window,storage=new Map(Object.entries(initial)),menus=new Map(),listeners=new Map(),requests=[],opened=[];let confirmed=true,confirmHook=null;
 w.GM_getValue=(k,f)=>storage.has(k)?storage.get(k):f;w.GM_setValue=(k,v)=>storage.set(k,v);w.GM_deleteValue=k=>storage.delete(k);w.GM_getResourceText=()=> '{}';
 w.GM_registerMenuCommand=(n,fn)=>{assert(!menus.has(n));menus.set(n,fn);};w.GM_addValueChangeListener=(k,fn)=>{listeners.set(k,fn);return k;};w.GM_removeValueChangeListener=k=>listeners.delete(k);
 w.GM_xmlhttpRequest=r=>{requests.push(r);return{abort(){r.onabort?.();}};};w.open=(...args)=>{opened.push(args);return null;};w.confirm=()=>{confirmHook?.();return confirmed;};w.alert=()=>{};
 let code=source.replace(entry,'globalThis.credentialTestAPI={initQuizAssistant,initCredentialSettings,readProviderConfiguration,saveProviderSetting,fetchConfiguredModels,renderModelSettings,setAssistantUiHidden,get controller(){return controller},get editor(){return credentialView}};');
 if(!strict)code=code.replace('/* TRUSTED_ASSISTANT_ACTIVATION */','return true; /* fixture only */');
 w.eval(code);w.credentialTestAPI.initQuizAssistant();const api=w.credentialTestAPI;
 return{w,api,storage,menus,listeners,requests,opened,errors,get s(){return w.document.getElementById('cx-ai-study-root').shadowRoot;},get input(){return api.editor.input;},
  provider(id){storage.set('cx_provider',id);api.renderModelSettings(api.controller);},save(value){this.input.value=value;api.editor.save.click();},deny(){confirmed=false;},duringConfirm(fn){confirmHook=fn;},
  close(){w.dispatchEvent(new w.Event('pagehide'));dom.window.close();}};
}
(async()=>{
 await test('元数据保持 DOM 隔离，更新源和本机请求按主机授权',()=>{
  assert.match(source,/^\/\/ @sandbox\s+DOM$/m);
  const hosts=Array.from(source.matchAll(/^\/\/ @connect[ \t]+(\S+)/gm),match=>match[1]);
  assert(!hosts.some(host=>host.includes('*')));
  for(const host of ['raw.githubusercontent.com','api.github.com','localhost','127.0.0.1'])assert(hosts.includes(host));
  assert(source.includes("const ASSISTANT_UPDATE_SOURCE = 'https://api.github.com/repos/zhu-hailin/chaoxing-ai-assistant/releases/latest'"));
 });
 await test('本地 Key 需核对保存的地址，取消和确认期间改地址均不能授权',()=>{
  const f=fixture({cx_provider:'local',cx_provider_local_baseURL:'http://127.0.0.1:15722/v1'});
  try{
   f.duringConfirm(()=>f.api.saveProviderSetting('baseURL','http://192.168.1.5:8080/v1','local'));
   f.save('mock-local');assert.equal(f.storage.has('cx_provider_local_key'),false);
   f.provider('local');
   f.duringConfirm(()=>{f.api.saveProviderSetting('baseURL','http://127.0.0.1:8001/v1','local');f.provider('local');});
   f.save('mock-rerender');assert.equal(f.storage.has('cx_provider_local_key'),false);
   f.duringConfirm(null);f.deny();f.save('mock-denied');
   assert.equal(f.storage.has('cx_provider_local_key'),false);
   assert.equal(f.requests.length,0);
  }finally{f.close();}
 });
 await test('Key 编辑器紧跟模型，直接显示掩码输入、保存与清除，不再有菜单和弹窗',()=>{const f=fixture();try{const model=f.s.getElementById('preset-model-block'),block=f.s.getElementById('api-key-editor').parentElement;assert.equal(model.closest('.settings-block').nextElementSibling,block);assert.equal(model.nextElementSibling.id,'custom-model-block');assert(model.nextElementSibling.hidden);assert.equal(f.input.type,'password');assert.equal(f.api.editor.save.textContent,'保存');assert.equal(f.api.editor.clear.textContent,'清除');assert(![...f.menus.keys()].some(n=>n.includes('模型 API Key')));assert.equal(f.s.getElementById('api-key-open'),null);assert.equal(f.opened.length,0);}finally{f.close();}});
 await test('已保存 Key 只显示状态不回填，闭合根不向课程暴露控件和 Key',()=>{const f=fixture({deepseek_api_key:'mock-old-secret'});try{assert.equal(f.input.value,'');assert.equal(f.api.editor.host.shadowRoot,null);assert.equal(f.s.querySelector('input[type=password]'),null);assert(!f.s.innerHTML.includes('mock-old-secret'));assert.match(f.s.getElementById('api-key-status').textContent,/已保存/);f.save('mock-new-secret');assert.equal(f.input.value,'');assert(!f.s.innerHTML.includes('mock-new-secret'));}finally{f.close();}});
 await test('六个平台分别保存，新 Key 不串平台，不请求模型',()=>{const f=fixture({cx_provider_custom_baseURL:'https://approved.example/v1',cx_provider_custom_model:'mock-model'});try{for(const id of ['deepseek','openai','qwen','kimi','glm','custom']){f.provider(id);f.save('mock-key-'+id);assert.equal(f.api.readProviderConfiguration(id).key,'mock-key-'+id);assert.equal(f.input.value,'');}assert.equal(f.storage.get('cx_provider_custom_keyBaseURL'),'https://approved.example/v1');assert.equal(f.requests.length,0);}finally{f.close();}});
 await test('空白或无效 Key 不覆盖旧配置，Enter 可保存且输入立即清空',()=>{const f=fixture({deepseek_api_key:'mock-old-secret'});try{for(const text of ['','  ','bad key','x'.repeat(4097)]){f.save(text);assert.equal(f.storage.get('deepseek_api_key'),'mock-old-secret');}f.input.value='mock-enter';f.input.dispatchEvent(new f.w.KeyboardEvent('keydown',{key:'Enter',bubbles:true}));assert.equal(f.storage.get('deepseek_api_key'),'mock-enter');assert.equal(f.input.value,'');}finally{f.close();}});
 await test('清除须确认，仅改变当前平台，取消确认保留原 Key',()=>{const f=fixture({deepseek_api_key:'mock-old-secret',cx_provider_openai_key:'mock-other'});try{f.api.editor.clear.click();assert.equal(f.storage.get('deepseek_api_key'),'');assert.equal(f.storage.get('cx_provider_openai_key'),'mock-other');}finally{f.close();}const cancel=fixture({deepseek_api_key:'mock-old-secret'});try{cancel.deny();cancel.api.editor.clear.click();assert.equal(cancel.storage.get('deepseek_api_key'),'mock-old-secret');}finally{cancel.close();}});
 await test('运行期间输入和按钮禁用，任务开始时清空未保存输入',()=>{const f=fixture({deepseek_api_key:'mock-old-secret'});try{f.input.value='draft';f.api.controller.report('running','generating',true);assert(f.input.disabled);assert(f.api.editor.save.disabled);assert(f.api.editor.clear.disabled);assert.equal(f.input.value,'');f.save('mock-busy');assert.equal(f.storage.get('deepseek_api_key'),'mock-old-secret');f.api.controller.report('','idle',false);assert(!f.input.disabled);}finally{f.close();}});
 await test('自定义旧 Key 未授权不发送；地址变更后的草稿不会误保存',async()=>{const f=fixture({cx_provider:'custom',cx_provider_custom_key:'mock-legacy',cx_provider_custom_baseURL:'https://approved.example/v1',cx_provider_custom_model:'mock-model'});try{assert.equal(f.api.readProviderConfiguration().key,'');await assert.rejects(f.api.fetchConfiguredModels(f.api.readProviderConfiguration()),error=>error.cxCode==='CX-CFG-005');f.input.value='draft';f.api.saveProviderSetting('baseURL','https://changed.example/v1','custom');f.api.editor.save.click();assert.equal(f.storage.get('cx_provider_custom_key'),'mock-legacy');assert.equal(f.input.value,'');f.save('mock-approved');assert.equal(f.storage.get('cx_provider_custom_keyBaseURL'),'https://changed.example/v1');assert.equal(f.api.readProviderConfiguration().key,'mock-approved');assert.equal(f.requests.length,0);}finally{f.close();}});
 await test('生产检查拒绝合成保存清除与旧凭据事件，真实控件上下文不可伪造',()=>{const f=fixture({deepseek_api_key:'mock-old-secret'},true);try{f.save('attacker-key');f.api.editor.clear.click();f.w.document.dispatchEvent(new f.w.CustomEvent('cx-ai-save-api-key',{detail:{key:'attacker'}}));assert.equal(f.storage.get('deepseek_api_key'),'mock-old-secret');assert.equal(f.requests.length,0);assert.equal(f.errors.length,0);}finally{f.close();}});
 await test('切平台、全隐藏、关闭面板和 pagehide 都清空草稿',()=>{const f=fixture();try{f.input.value='draft';f.provider('openai');assert.equal(f.input.value,'');f.input.value='draft';f.api.setAssistantUiHidden(true);assert.equal(f.input.value,'');f.api.setAssistantUiHidden(false);f.input.value='draft';f.s.getElementById('close').click();assert.equal(f.input.value,'');f.input.value='draft';f.w.dispatchEvent(new f.w.Event('pagehide'));assert.equal(f.input.value,'');assert.equal(f.listeners.size,0);}finally{f.close();}});
 await test('跨页 Key 改动只刷新状态并清空草稿，监听不重复',()=>{const f=fixture();try{f.input.value='draft';f.storage.set('deepseek_api_key','mock-remote');f.listeners.get('deepseek_api_key')('deepseek_api_key','','mock-remote',true);assert.equal(f.input.value,'');assert.match(f.s.getElementById('api-key-status').textContent,/已保存/);assert(!f.s.innerHTML.includes('mock-remote'));const size=f.listeners.size;f.api.initCredentialSettings();assert.equal(f.listeners.size,size);}finally{f.close();}});
 await test('清除确认期间配置变化时拒绝继续，不覆盖模型列表和其他配置',()=>{const f=fixture({deepseek_api_key:'mock-old-secret',cx_provider_openai_key:'mock-openai',cx_model:'saved-model',cx_provider_custom_model:'saved-custom'});try{f.duringConfirm(()=>f.storage.set('cx_provider','openai'));f.api.editor.clear.click();assert.equal(f.storage.get('deepseek_api_key'),'mock-old-secret');assert.equal(f.storage.get('cx_provider_openai_key'),'mock-openai');f.provider('deepseek');f.save('mock-current');assert.equal(f.storage.get('cx_model'),'saved-model');assert.equal(f.storage.get('cx_provider_custom_model'),'saved-custom');assert(!source.includes('CREDENTIAL_WINDOW_TEMPLATE'));assert(!source.includes('credentialWindowOpen'));}finally{f.close();}});
 console.log(`\n${count} credential settings checks passed`);
})().catch(e=>{console.error(e);process.exitCode=1;});
