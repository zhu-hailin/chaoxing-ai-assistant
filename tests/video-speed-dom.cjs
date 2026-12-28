const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {JSDOM}=require('jsdom'),{installSpeedPlayer}=require('./video-speed-fixture.cjs');
const source=fs.readFileSync(path.join(__dirname,'../学习通AI助手.user.js'),'utf8');
const entry="    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startQuizObserver, { once: true });\n    else startQuizObserver();";
assert(source.includes(entry));const logs=[],failures=[];
function test(name,fn){try{fn();logs.push('PASS '+name);}catch(error){failures.push(name+': '+error.stack);}}
function fixture(){
 const dom=new JSDOM('',{url:'https://mooc1.chaoxing.com/mycourse/studentstudy',runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window;
 w.GM_getValue=(key,fallback)=>fallback;w.GM_setValue=()=>{};w.GM_registerMenuCommand=()=>{};w.GM_getResourceText=()=>'{}';w.GM_xmlhttpRequest=()=>{throw Error('不应联网')};
 w.eval(source.replace(entry,'globalThis.speedAPI={courseVideoSpeedCapability,courseApplyVideoSpeed};'));
 const add=(config={},doc=w.document)=>{const task=doc.createElement('section');task.setAttribute('data-course-task','');task.setAttribute('data-completed',String(config.complete===true));doc.body.append(task);const video=doc.createElement('video');task.append(video);let ready=config.ready??4;Object.defineProperty(video,'readyState',{get:()=>ready});const model=installSpeedPlayer(video,config);return {...model,video,task,setReady:value=>ready=value};};
 // 实际播放器分次轮询打开菜单、点击档位并确认结果。
 const apply=w.speedAPI.courseApplyVideoSpeed;
 const api={...w.speedAPI,courseApplyVideoSpeed(video,attempts,options={}){
  let now=0;
  for(let i=0;i<22;i++){
   const state=apply(video,attempts,{now:()=>now,confirmMs:100,...options});
   if(!['waiting-menu','confirming'].includes(state.outcome))return state;
   now+=150;
  }
  throw Error('档位选择没有结束');
 }};
 return {w,add,api,close:()=>dom.window.close()};
}
function run(name,fn){test(name,()=>{const f=fixture();try{fn(f);}finally{f.close();}});}
run('四个播放器按实例独立检测，不从完成状态或人脸提示推测权限',f=>{
 const players=[f.add({complete:true}),f.add({complete:true}),f.add({rates:false}),f.add({rates:false})];
 const face=f.w.document.createElement('div');face.className='chapterVideoFaceMaskDiv';players[3].task.append(face);
 assert.deepEqual(players.map(p=>f.api.courseVideoSpeedCapability(p.video).status),['allowed','allowed','disabled','disabled']);
 assert.deepEqual(Array.from(f.api.courseVideoSpeedCapability(players[0].video).rates),[.75,1,1.25,1.5,2]);
});
run('未完成视频有原生档位即可使用2x，重复扫描不重复点击',f=>{const p=f.add(),attempts=new WeakMap();assert.equal(f.api.courseApplyVideoSpeed(p.video,attempts).outcome,'selected');assert.equal(p.video.playbackRate,2);f.api.courseApplyVideoSpeed(p.video,attempts);assert.deepEqual(p.clicks,[2]);assert.equal(p.menuNode.style.display,'none');assert.equal(p.task.getAttribute('data-completed'),'false');});
run('实际最高1.5x使用1.5x，不选择超出2x的档位',f=>{for(const [rates,expected] of [[[1,1.5],1.5],[[1,1.5,3],1.5],[[1,3],1]]){const p=f.add({rates});f.api.courseApplyVideoSpeed(p.video,new WeakMap());assert.equal(p.video.playbackRate,expected);}});
run('readyState从0变4后重新识别，未初始化不误判禁止',f=>{const p=f.add({ready:0});assert.equal(f.api.courseVideoSpeedCapability(p.video).status,'unknown');assert.equal(f.api.courseApplyVideoSpeed(p.video,new WeakMap()).outcome,'preparing');p.setReady(4);assert.equal(f.api.courseApplyVideoSpeed(p.video,new WeakMap()).outcome,'selected');});
run('配置false、缺失、空列表、非法值和菜单冲突均不改速',f=>{for(const config of [{rates:false},{rates:[]},{rates:[1,'2']},{rates:[1,2],menuRates:[1,1.5]}]){const p=f.add(config);assert.notEqual(f.api.courseApplyVideoSpeed(p.video,new WeakMap()).status,'allowed');assert.equal(p.clicks.length,0);assert.equal(p.video.playbackRate,1);}const p=f.add();delete p.options.playbackRates;assert.equal(f.api.courseVideoSpeedCapability(p.video).status,'unknown');});
run('缺失菜单、禁用菜单、隐藏菜单按钮与未就绪实例降级unknown',f=>{for(const mode of ['missing','disabled','hidden','unready']){const p=f.add();if(mode==='missing')p.button.items=[];if(mode==='disabled')p.holder.setAttribute('aria-disabled','true');if(mode==='hidden')p.holder.style.display='none';if(mode==='unready')p.player.isReady_=false;assert.equal(f.api.courseApplyVideoSpeed(p.video,new WeakMap()).status,'unknown');assert.equal(p.clicks.length,0);}});
run('配置false却有可见倍速菜单视为冲突',f=>{const p=f.add({rates:false});p.holder.classList.remove('vjs-hidden');assert.equal(f.api.courseVideoSpeedCapability(p.video).status,'unknown');});
run('当前任务明确禁止倍速时不操作，隐藏提示和其他任务不干扰',f=>{const p=f.add(),other=f.add();const hint=f.w.document.createElement('p');hint.textContent='禁止开启倍速';other.task.append(hint);assert.equal(f.api.courseVideoSpeedCapability(p.video).status,'allowed');p.task.append(hint);assert.equal(f.api.courseApplyVideoSpeed(p.video,new WeakMap()).status,'disabled');assert.equal(p.clicks.length,0);hint.hidden=true;assert.equal(f.api.courseVideoSpeedCapability(p.video).status,'allowed');});
run('两层iframe中的相同播放器id不串用，重建iframe重新识别',f=>{for(let i=0;i<2;i++){const frame=f.w.document.createElement('iframe');f.w.document.body.append(frame);const inner=frame.contentDocument.createElement('iframe');frame.contentDocument.body.append(inner);const p=f.add({rates:i?[1,1.5]:false},inner.contentDocument);assert.equal(f.api.courseVideoSpeedCapability(p.video).status,i?'allowed':'disabled');if(i)assert.equal(f.api.courseApplyVideoSpeed(p.video,new WeakMap()).selectedRate,1.5);frame.remove();assert.equal(f.api.courseVideoSpeedCapability(p.video).status,'unknown');}});
run('播放器替换后旧节点无效，新播放器按新档位处理',f=>{const attempts=new WeakMap(),a=f.add();f.api.courseApplyVideoSpeed(a.video,attempts);a.root.remove();const b=f.add({rates:[1,1.25]});assert.equal(f.api.courseVideoSpeedCapability(a.video).status,'unknown');assert.equal(f.api.courseApplyVideoSpeed(b.video,attempts).selectedRate,1.25);assert.deepEqual(b.clicks,[1.25]);});
run('实例绑定冲突或同播放器多个video时不选择',f=>{const p=f.add();const other=f.add();f.w.videojs={getPlayer:()=>other.player};assert.equal(f.api.courseVideoSpeedCapability(p.video).status,'unknown');delete f.w.videojs;p.root.append(f.w.document.createElement('video'));assert.equal(f.api.courseVideoSpeedCapability(p.video).status,'unknown');});
run('平台拒绝或恢复原速后不反复抢改',f=>{const p=f.add({reject:true}),attempts=new WeakMap();assert.equal(f.api.courseApplyVideoSpeed(p.video,attempts).outcome,'not-retained');for(let i=0;i<5;i++)f.api.courseApplyVideoSpeed(p.video,attempts);assert.deepEqual(p.clicks,[2]);});
run('配置和原生菜单变化后重新检测，不沿用旧能力缓存',f=>{const p=f.add();assert.equal(f.api.courseVideoSpeedCapability(p.video).status,'allowed');p.options.playbackRates=false;p.holder.classList.add('vjs-hidden');assert.equal(f.api.courseVideoSpeedCapability(p.video).status,'disabled');});
run('仅查询已有实例，不调用videojs构造器或跨文档id查找',f=>{const p=f.add();delete p.root.player;let calls=0;f.w.videojs=()=>{throw Error('禁止初始化')};f.w.videojs.getPlayer=element=>{assert.equal(element,p.root);calls++;return p.player;};assert.equal(f.api.courseVideoSpeedCapability(p.video).status,'allowed');assert.equal(calls,1);});
run('DOM沙箱通过只读页面窗口查询实例，并沿真实iframe链绑定',f=>{f.w.unsafeWindow=f.w;const outer=f.w.document.createElement('iframe');f.w.document.body.append(outer);const inner=outer.contentDocument.createElement('iframe');outer.contentDocument.body.append(inner);const p=f.add({},inner.contentDocument);delete p.root.player;let calls=0;inner.contentWindow.videojs={getPlayer:node=>{assert(node.isSameNode(p.root));calls++;return p.player;}};assert.equal(f.api.courseVideoSpeedCapability(p.video).status,'allowed');assert.equal(calls,1);});
run('页面实例读取被沙箱拒绝时unknown且无修改',f=>{const p=f.add();f.w.unsafeWindow={get document(){throw Error('unavailable')}};assert.equal(f.api.courseApplyVideoSpeed(p.video,new WeakMap()).status,'unknown');assert.equal(p.clicks.length,0);});
run('开关关闭仍可记录能力但不操作原生菜单',f=>{const p=f.add();const result=f.api.courseApplyVideoSpeed(p.video,new WeakMap(),{enabled:false});assert.equal(result.status,'allowed');assert.equal(result.outcome,'switch-off');assert.equal(p.clicks.length,0);});
run('现场DOM：不依赖MenuItem私有rate字段，原生五档正确绑定并选择2x',f=>{const p=f.add({nativeMarkup:true,omitItemRate:true});const c=f.api.courseVideoSpeedCapability(p.video);assert.equal(c.status,'allowed');assert.equal(c.evidence,'native-configuration-and-dom-menu');assert.deepEqual(Array.from(c.items,item=>item.rate),[2,1.5,1.25,1,.75]);assert.equal(f.api.courseApplyVideoSpeed(p.video,new WeakMap()).outcome,'selected');assert.deepEqual(p.clicks,[2]);});
run('现场DOM：组件不暴露items时仍以所属原生菜单核验',f=>{const p=f.add({nativeMarkup:true});delete p.button.items;assert.equal(f.api.courseApplyVideoSpeed(p.video,new WeakMap()).outcome,'selected');assert.equal(p.video.playbackRate,2);});
run('现场DOM：关闭字幕等其他菜单不混入倍速档位',f=>{const p=f.add({nativeMarkup:true,omitItemRate:true});const other=f.w.document.createElement('div');other.innerHTML='<ul class="vjs-menu-content" role="menu"><li class="vjs-menu-item" role="menuitemradio"><span class="vjs-menu-item-text">关闭字幕</span></li></ul>';p.root.append(other);assert.equal(f.api.courseApplyVideoSpeed(p.video,new WeakMap()).outcome,'selected');assert.deepEqual(p.clicks,[2]);});
run('现场DOM：菜单存在不能推翻配置false、未就绪或配置冲突',f=>{for(const config of [{rates:false},{ready:0},{rates:[1,1.5]}]){const p=f.add({nativeMarkup:true,...config});assert.notEqual(f.api.courseApplyVideoSpeed(p.video,new WeakMap()).status,'allowed');assert.equal(p.clicks.length,0);}});
run('现场DOM：重复、缺失或非法档位标签不放行',f=>{for(const mode of ['duplicate','missing','invalid']){const p=f.add({nativeMarkup:true});const label=p.holder.querySelector('.vjs-menu-item-text');if(mode==='duplicate')label.textContent='1.5x';if(mode==='missing')label.remove();if(mode==='invalid')label.textContent='2x（推荐）';assert.equal(f.api.courseApplyVideoSpeed(p.video,new WeakMap()).status,'unknown');assert.equal(p.clicks.length,0);}});
run('现场DOM：禁用档位或隐藏倍速入口仍不能操作',f=>{for(const mode of ['disabled','hidden']){const p=f.add({nativeMarkup:true});if(mode==='disabled')p.items[0].el().setAttribute('aria-disabled','true');else p.holder.hidden=true;assert.equal(f.api.courseApplyVideoSpeed(p.video,new WeakMap()).status,'unknown');assert.equal(p.clicks.length,0);}});
run('现场DOM：菜单打开时节点被移走，不点击失效选项',f=>{const p=f.add({nativeMarkup:true});const show=p.button.menu.show;p.button.menu.show=()=>{show();p.root.append(p.items[0].el());};assert.equal(f.api.courseApplyVideoSpeed(p.video,new WeakMap()).status,'unknown');assert.equal(p.clicks.length,0);});
run('现场DOM：同页及嵌套iframe分别绑定，重复扫描不反复选择',f=>{const attempts=new WeakMap(),a=f.add({nativeMarkup:true}),frame=f.w.document.createElement('iframe');f.w.document.body.append(frame);const b=f.add({nativeMarkup:true},frame.contentDocument);for(const p of [a,b]){assert.equal(f.api.courseApplyVideoSpeed(p.video,attempts).outcome,'selected');f.api.courseApplyVideoSpeed(p.video,attempts);assert.deepEqual(p.clicks,[2]);}});
const result={total:logs.length+failures.length,failures,logs};console.log(JSON.stringify(result,null,2));fs.writeFileSync(path.join(__dirname,'video-speed-results.json'),JSON.stringify(result,null,2));process.exitCode=failures.length?1:0;
