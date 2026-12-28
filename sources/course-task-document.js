    async function readCourseDocument({run,context,stepGuard,owner,now,limits,race,emit,wait,report,until,settings}, reader, task) {
        const step=run.step,signal=step?.abort.signal||context.abort.signal,guard=stepGuard(step);
        if((run.skipLearned||run.retrying) && courseTaskComplete(reader.node)===true){task.status='already';return;}
        const materialIdentity=chapterContextIdentity(owner)?.id;
        const collectDocumentInfo=()=>{
            if(!settings.videoInfoEnabled)return;
            try {captureCurrentCourseContext(owner,{reader,expectedIdentity:materialIdentity});}
            catch {task.infoStatus='当前课件文字无法读取，正常阅读继续';}
        };
        collectDocumentInfo();
        const readingDeadline=now()+limits.documentMs;
        if(reader.kind==='remote-scroll' || reader.kind==='scroll') {
            const remote=reader.kind==='remote-scroll',contentRoot=reader.contentRoot||reader.node;
            let previousTargets=[],signature='',stable=0,stableSince=null,confirmationSince=null;
            let unavailableSince=null,lastProgress=now(),lastPosition='',fallbackPasses=0;
            task.bottomCorrections=0;task.fallbackPasses=0;
            const ensureCurrent=()=>{
                guard();
                if(!reader.node.isConnected || !courseFrameTree(owner).documents.includes(reader.doc))throw new Error('资料页面已切换，已停止');
            };
            const inspect=async op=>{
                ensureCurrent();
                collectDocumentInfo();
                if(now()>=readingDeadline)throw courseTimeoutError('PPT 滚动阅读超时，请人工检查');
                let states,targetsChanged=false;
                if(remote) {
                    const state=await race(reader.request(op,signal,Math.min(limits.loadMs,Math.max(1,readingDeadline-now()))));
                    ensureCurrent();
                    if(state.canBottom!==true)throw new Error('阅读器版本未同步，请更新脚本并刷新整个课程页');
                    states=[state];
                } else {
                    const targets=reader.targets();
                    targetsChanged=targets.length!==previousTargets.length || targets.some((node,i)=>node!==previousTargets[i]);
                    previousTargets=targets;
                    states=targets.map(target=>{
                        if(op==='bottom')courseScrollToBottom(target);
                        else if(op==='top')courseDocumentScrollTo(target,0);
                        else if(op==='scan')courseDocumentScrollTo(target,Math.min(Math.max(0,target.scrollHeight-target.clientHeight),target.scrollTop+Math.max(1,Math.floor(target.clientHeight*0.9))));
                        return courseDocumentScrollState(target,contentRoot);
                    });
                }
                if(states.some(state=>!['top','height','total'].every(k=>Number.isFinite(state[k])&&state[k]>=0)))throw new Error('资料滚动尺寸无法读取');
                const loaded=states.length>0 && states.every(state=>state.loaded&&state.height>0);
                const bottom=loaded && states.every(state=>Math.abs(Math.max(0,state.total-state.height)-state.top)<=1);
                const nextSignature=JSON.stringify(states.map(state=>[state.targetId||'',state.height,state.total,state.imageCount]));
                const changed=targetsChanged||nextSignature!==signature;
                if(changed)signature=nextSignature;
                const position=JSON.stringify(states.map(state=>state.top));
                if(changed || position!==lastPosition){lastProgress=now();lastPosition=position;}
                const first=states[0];
                task.documentState=first?{top:first.top,height:first.height,total:first.total,
                    distance:Math.max(...states.map(state=>Math.abs(Math.max(0,state.total-state.height)-state.top))),
                    imageCount:first.imageCount,pendingImages:first.pendingImages}:null;
                return {loaded,bottom,changed,pending:states.some(state=>state.pendingImages>0)};
            };
            const reset=()=>{stable=0;stableSince=null;confirmationSince=null;};
            let state=await inspect('read');
            while(true) {
                ensureCurrent();
                if(!state.loaded) {
                    reset();unavailableSince??=now();
                    if(now()-unavailableSince>=limits.loadMs)throw courseTimeoutError('PPT 图片或阅读区域仍在加载，无法确认阅读区域');
                } else {
                    unavailableSince=null;
                    task.bottomCorrections++;state=await inspect('bottom');
                    if(state.changed || !state.bottom || !state.loaded)reset();
                    if(state.bottom) {
                        stableSince??=now();stable++;
                        if(stable>=limits.documentBottomSamples && now()-stableSince>=limits.documentStableMs) {
                            if(state.pending) {
                                if(fallbackPasses>=limits.documentFallbackPasses)throw courseTimeoutError('PPT 快速遍历后仍有图片未加载，无法确认阅读完成');
                                task.fallbackPasses=++fallbackPasses;reset();
                                emit(`正在补载第 ${task.number||1} 份 PPT…`,'course-document');
                                state=await inspect('top');
                                while(!state.bottom || !state.loaded) {
                                    await wait(limits.documentFallbackStepMs);state=await inspect('scan');
                                    if(now()-lastProgress>=limits.loadMs)throw courseTimeoutError('资料滚动没有响应或图片仍未加载');
                                }
                                // 最后一页的懒加载也需要一个真实等待间隔。
                                await wait(limits.documentCheckMs);state=await inspect('read');continue;
                            }
                            if(courseTaskComplete(reader.node)===true) {
                                task.status='done';task.reader=reader.kind;report.documents++;return;
                            }
                            confirmationSince??=now();
                            if(now()-confirmationSince>=limits.completionMs)throw courseTimeoutError('PPT 已确认到最底部，但平台尚未确认任务完成');
                        }
                    } else if(now()-lastProgress>=limits.loadMs)throw courseTimeoutError('资料滚动没有响应，无法确认到达底部');
                }
                emit(`正在确认第 ${task.number||1} 份 PPT 的底部与完成状态…`,'course-document');
                await wait(limits.documentCheckMs);state=await inspect('read');
                // read 捕捉等待期间的布局变化，不能让紧随其后的 bottom 覆盖该变化。
                if(state.changed || !state.bottom || !state.loaded)reset();
            }
        }
        const last=reader.last();
        if (reader.current()<reader.total && last && courseElementVisible(last) && !last.disabled) {guard();last.click();}
        else {
            while(reader.current()<reader.total) {
                guard();
                if(now()>readingDeadline)throw courseTimeoutError('资料分页阅读超时，请人工检查');
                const page=reader.current(),next=reader.next();
                if(!Number.isInteger(page)||page<1||!next||!courseElementVisible(next)||next.disabled) throw new Error('资料缺少可确认的末页或下一页控件');
                guard();next.click();
                await until(()=>reader.current()>page,limits.loadMs,'资料翻页没有响应');await wait(limits.slideMs);
            }
        }
        await until(()=>reader.current()===reader.total,limits.loadMs,'无法确认资料已到末页');
        reader.node.scrollIntoView?.({block:'end'});await wait(limits.slideMs);
        // 到末页只证明翻页，必须另外收到平台任务完成状态。
        await until(()=>courseTaskComplete(reader.node)===true,limits.completionMs,'资料已到末页，但平台未确认任务完成');
        task.status='done';task.totalPages=reader.total;report.documents++;
    }
