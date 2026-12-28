    async function playCourseVideo({run,context,stepGuard,owner,now,limits,race,emit,wait,report,until,settings,verification,scope,entry,diagnosticTaskId,save,ctl,pausePacing,resumePacing,taskNow,verificationReady,queue,taskDone,isCurrent}, video, task) {
        const step=run.step,signal=step?.abort.signal||context.abort.signal,guard=stepGuard(step);
        // 音频复用媒体播放流程；仅跳过视频画面识别、弹题和倍速菜单。
        const isAudio=video.tagName==='AUDIO',mediaLabel=isAudio?'音频':'视频';
        let contextCapturedAt=-Infinity;
        run.activeVideo=video;
        if ((run.skipLearned||run.retrying) && courseTaskComplete(video) === true) {task.status='already';return;}
        video.muted=run.muteVideo;
        task.startSeconds=Number(video.currentTime);task.resumes=0;task.unstableResumes=0;task.pauseCount=0;task.playbackEvents=[];task.startedAt=now();task.seekCount=0;task.rollbackCount=0;
        let wakeMedia=null,pendingSeek=null,fatalError=null,replay=null,requiredReplay=null;
        let excludedWaitMs=0,waitingStartedAt=null,foregroundWaitingStartedAt=null,manualWaitingStartedAt=null,quizWaitingStartedAt=null;
        let verificationOverlapMs=0,verificationOverlapStart=0;
        let foregroundPausePending=false,policyPauseExpected=false,playingEventCount=0;
        const pauseControl={manualIntentUntil:0,manualPaused:false,scriptPaused:false,resumeRequested:false,pausedAt:null,lastAttemptAt:-Infinity,recoveryBlocked:false};
        let playRequestPending=false;
        const speedAttempts=new WeakMap();
        let speedGeneration=0;
        const suspendSpeed=()=>{
            courseReleaseVideoSpeed(video,speedAttempts,true);
            const state=speedAttempts.get(video)?.state;if(state)task.speedState={...state};
        };
        const syncVideoWaitBudget=()=>{
            const waiting=foregroundWaitingStartedAt!==null||manualWaitingStartedAt!==null||quizWaitingStartedAt!==null;
            if(waiting&&waitingStartedAt===null){waitingStartedAt=now();verificationOverlapStart=verification.excludedMs;}
            else if(!waiting&&waitingStartedAt!==null){excludedWaitMs+=Math.max(0,now()-waitingStartedAt);verificationOverlapMs+=Math.max(0,verification.excludedMs-verificationOverlapStart);waitingStartedAt=null;}
        };
        const verificationBudgetStart=verification.excludedMs;
        const videoBudgetNow=()=>{const at=now();return at-excludedWaitMs-(verification.excludedMs-verificationBudgetStart)+verificationOverlapMs
            -(waitingStartedAt===null?0:Math.max(0,at-waitingStartedAt)-Math.max(0,verification.excludedMs-verificationOverlapStart));};
        task.pauseState={waiting:false,waitCount:0,waitMs:0,reason:null};
        task.backgroundState={installed:Boolean(backgroundPlaybackGuard),installedAt:backgroundPlaybackGuard?.installedAt??null,
            installedReadyState:backgroundPlaybackGuard?.installedReadyState??null,interceptedMouseouts:0,recoveryAttempts:0,category:'playing',reason:null};
        task.foregroundState={required:false,evidence:null,waitCount:0,waitMs:0,waiting:false};
        const playbackRate=()=>{const rate=Number(video.playbackRate);return Number.isFinite(rate)&&rate>0?rate:1;};
        // 被动记录公开媒体事件；不修改播放器回调、页面可见性或平台上报。
        const snapshot=event=>({event,at:now(),budgetAt:videoBudgetNow(),seconds:Number(video.currentTime),duration:Number(video.duration),paused:video.paused,
            readyState:video.readyState,networkState:video.networkState,seeking:Boolean(video.seeking),rate:playbackRate(),
            visibility:owner.visibilityState || 'unknown',focused:typeof owner.hasFocus==='function'?owner.hasFocus():null,errorCode:video.error?.code ?? null});
        let trustedSample=snapshot('initial'),lastMotionAt=videoBudgetNow(),resumeProgress=0,frontierSeconds=task.startSeconds;
        const replayDeadline=at=>replay.deadline+(replay.requiredPauseAt===undefined?0:Math.max(0,at-replay.requiredPauseAt));
        const finishRequiredReplay=at=>{
            if(replay?.requiredPauseAt!==undefined){
                const excluded=Math.max(0,at-replay.requiredPauseAt);replay.startedBudgetAt+=excluded;replay.deadline+=excluded;delete replay.requiredPauseAt;
            }
            requiredReplay=null;
        };
        const startRequiredReplay=(grant,current)=>{
            finishRequiredReplay(current.budgetAt);
            const distance=Math.max(0,grant.from-current.seconds),rate=Math.min(pendingSeek?.anchor.rate||current.rate,current.rate);
            requiredReplay={record:grant.record,attempt:grant.attempt,from:grant.from,startedBudgetAt:current.budgetAt,distance,lowestRate:rate,
                deadline:current.budgetAt+(distance+limits.resumeProgressSeconds)/rate*1000+limits.videoReplayGraceMs};
            if(replay)replay.requiredPauseAt=current.budgetAt;
            grant.record.rewatch={attempt:grant.attempt,from:grant.from,to:current.seconds,distance,deadline:requiredReplay.deadline};
        };
        const recordReplay=(current,outcome='replaying')=>{
            if(!replay)return;
            task.replayState={startedAt:replay.startedAt,startSeconds:replay.startSeconds,frontierAtStart:replay.frontierAtStart,
                frontierSeconds,deadline:current.at+Math.max(0,replayDeadline(current.budgetAt)-current.budgetAt),elapsed:Math.max(0,(current.at-replay.startedAt)/1000),remaining:Math.max(0,(replayDeadline(current.budgetAt)-current.budgetAt)/1000),outcome};
        };
        const recordSeek=(current,outcome,decision)=>{
            const anchor=pendingSeek.anchor;
            task.seekState={from:anchor.seconds,to:current.seconds,elapsed:Math.max(0,(current.at-anchor.at)/1000),
                allowedForward:decision.allowedForward,delta:decision.delta,rollbackSeconds:Math.max(0,-decision.delta),
                direction:decision.delta < -limits.videoProgressEpsilonSeconds?'backward':decision.delta>limits.videoProgressEpsilonSeconds?'forward':'same',
                evidence:decision.evidence,outcome,seeking:current.seeking,readyState:current.readyState};
        };
        const seekTimeout=current=>{
            recordSeek(current,'timeout',courseVideoPositionDecision(pendingSeek.anchor,current,courseVideoPlayedRanges(video),limits));
            fatalError ||= courseTimeoutError('视频定位长时间未恢复，请检查播放器或网络');
        };
        const beginSeek=current=>{
            if(!pendingSeek){pendingSeek={startedAt:current.at,startedBudgetAt:current.budgetAt,anchor:{...trustedSample},stableSince:null,finalSettleDeadline:null};task.seekCount++;}
            else if(pendingSeek.finalSettleDeadline!==null)seekTimeout(current);
            // 重复定位只重置稳定窗口，不延长起点或截止时间。
            pendingSeek.stableSince=null;
        };
        const commitSample=(current,natural)=>{
            const delta=current.seconds-trustedSample.seconds;
            if(replay&&!current.paused){
                replay.lowestRate=Math.min(replay.lowestRate,current.rate);
                replay.deadline=replay.startedBudgetAt+(replay.initialDistance+limits.resumeProgressSeconds)/replay.lowestRate*1000+limits.videoReplayGraceMs;
            }
            if(requiredReplay&&!current.paused){
                requiredReplay.lowestRate=Math.min(requiredReplay.lowestRate,current.rate);
                requiredReplay.deadline=requiredReplay.startedBudgetAt+(requiredReplay.distance+limits.resumeProgressSeconds)/requiredReplay.lowestRate*1000+limits.videoReplayGraceMs;
                requiredReplay.record.rewatch.deadline=requiredReplay.deadline;
            }
            if(natural&&delta>limits.videoProgressEpsilonSeconds&&!(trustedSample.paused&&current.paused)){
                lastMotionAt=current.budgetAt;resumeProgress+=delta;
                if(resumeProgress>=limits.resumeProgressSeconds){task.unstableResumes=0;resumeProgress=0;pauseControl.recoveryBlocked=false;}
                frontierSeconds=Math.max(frontierSeconds,current.seconds);
                if(replay){
                    if(frontierSeconds>=replay.frontierAtStart+limits.resumeProgressSeconds){recordReplay(current,'advanced');replay=null;}
                }
            }
            trustedSample=current;
            task.progressState={lastMotionAt,resumeProgressSeconds:resumeProgress,frontierSeconds};
            recordReplay(current);
        };
        // 所有媒体事件和轮询先校验位置再提交采样。回调仅登记，主循环统一判定/抛错。
        const observe=(current,canFinalize=false)=>{
            if(fatalError || foregroundWaitingStartedAt!==null)return;
            const played=courseVideoPlayedRanges(video);
            const decision=courseVideoPositionDecision(pendingSeek?.anchor||trustedSample,current,played,limits);
            if(current.event==='seeking'||current.seeking)beginSeek(current);
            else if(!pendingSeek&&(current.event==='seeked'||decision.kind==='rollback'||decision.kind==='replay-seek'||decision.kind==='forward-jump'||
                decision.kind==='unready'&&(!Number.isFinite(current.seconds)||Math.abs(decision.delta)>limits.videoProgressEpsilonSeconds||current.event==='ended')))beginSeek(current);
            if(fatalError)return;
            // 普通缓冲且位置未变不属于定位，沿用原停滞等待。
            if(!pendingSeek&&decision.kind==='unready')return;
            if(!pendingSeek){commitSample(current,true);return;}
            const check=courseVideoPositionDecision(pendingSeek.anchor,current,played,limits);
            recordSeek(current,'pending',check);
            const expired=current.budgetAt-pendingSeek.startedBudgetAt>=limits.videoSeekTimeoutMs;
            if(check.kind==='unready'){
                pendingSeek.stableSince=null;
                if(expired||pendingSeek.finalSettleDeadline!==null)seekTimeout(current);
                return;
            }
            if(pendingSeek.stableSince===null)pendingSeek.stableSince=current.budgetAt;
            // 已恢复的状态先复查；晚唤醒最多获得一次最终稳定窗口。
            if(expired&&pendingSeek.finalSettleDeadline===null)pendingSeek.finalSettleDeadline=current.budgetAt+limits.videoSeekStableMs;
            if(!canFinalize)return;
            if(current.budgetAt-pendingSeek.stableSince<limits.videoSeekStableMs){
                if(pendingSeek.finalSettleDeadline!==null&&current.budgetAt>=pendingSeek.finalSettleDeadline)seekTimeout(current);
                return;
            }
            if(check.kind==='forward-jump'){
                recordSeek(current,'forward-jump',check);
                fatalError=new Error(`检测到视频进度跳转（${Number.isFinite(pendingSeek.anchor.seconds)?pendingSeek.anchor.seconds.toFixed(2):'未知'} → ${current.seconds.toFixed(2)} 秒），${check.evidence==='played-gap'?'存在未播区间，':''}无法确认完整播放`);
                return;
            }
            if(check.kind==='rollback'){
                task.rollbackCount++;
                if(rewatchGrant){
                    startRequiredReplay(rewatchGrant,current);
                    rewatchGrant=null;
                }
                if(!replay&&!requiredReplay){
                    const lowestRate=Math.min(pendingSeek.anchor.rate,current.rate),initialDistance=Math.max(0,frontierSeconds-current.seconds);
                    replay={startedAt:current.at,startedBudgetAt:current.budgetAt,startSeconds:current.seconds,frontierAtStart:frontierSeconds,initialDistance,lowestRate,
                        deadline:current.budgetAt+(initialDistance+limits.resumeProgressSeconds)/lowestRate*1000+limits.videoReplayGraceMs};
                }
            }
            recordSeek(current,check.kind,check);pendingSeek=null;
            // 定位位移不计播放进展，不清零失败计时或恢复预算。
            commitSample(current,false);
        };
        const materialRecord=settings.videoInfoEnabled&&!isAudio?chapterContextStore(owner):null;
        const videoInfo=isAudio?{observe(){},flush:async()=>{},close(){}}:createCourseVideoInfo(settings,{signal,now,guard:()=>{
            guard();
            if(!video.isConnected || !courseFrameTree(owner).documents.includes(video.ownerDocument))throw new Error('视频页面已切换');
        },
            onItems:items=>{guard();if(materialRecord)mergeCourseContext(materialRecord.store,materialRecord.identity.id,items);},
            onStatus:message=>{task.infoStatus=String(message).slice(0,240);}});
        const sampling=videoInfo.state?.enabled===true;
        task.speedState={status:'unknown',rates:[],evidence:'not-checked',selectedRate:null,outcome:!run.speedEnabled?'switch-off':sampling?'recognition-enabled':'unchanged'};
        const collectVideoInfo=(forceText=false)=>{
            if(isAudio)return;
            if(verification.pending||!settings.videoInfoEnabled||quizWaitingStartedAt!==null||courseVideoQuizCandidate(video))return;
            try {
                videoInfo.observe(video);
                if(forceText || now()-contextCapturedAt>=5000){captureCurrentCourseContext(owner,{video,expectedIdentity:materialRecord?.identity.id});contextCapturedAt=now();}
            } catch {task.infoStatus='当前课程资料无法读取，正常播放继续';}
        };
        const onMediaEvent=event=>{
            if(context.skipped || run.cancelled || event.type==='pause' && video.ended)return;
            if(['pause','seeking','loadstart','emptied'].includes(event.type))suspendSpeed();
            if(['loadstart','emptied'].includes(event.type))speedGeneration++;
            const state=snapshot(event.type);observe(state);
            if(state.paused&&!policyPauseExpected&&courseManualPausePending(pauseControl,state.at))pauseControl.manualPaused=true;
            if(event.type==='playing'&&pauseControl.scriptPaused&&!video.paused){policyPauseExpected=true;video.pause();}
            if(event.type==='playing'&&foregroundWaitingStartedAt!==null&&!video.paused){foregroundPausePending=true;policyPauseExpected=true;video.pause();}
            collectVideoInfo();
            // timeupdate 只维护可信采样，不占用最近 12 条关键事件日志。
            if(event.type==='timeupdate'){wakeMedia?.();return;}
            task.playbackState=state;
            if(event.type==='pause'){
                task.pauseCount++;task.lastPause=state;
                if(!policyPauseExpected&&courseManualPausePending(pauseControl,state.at))pauseControl.manualPaused=true;
                if(!policyPauseExpected&&!pauseControl.scriptPaused)pauseControl.pausedAt??=now();
                policyPauseExpected=false;
            }
            if(event.type==='playing'&&!video.paused){foregroundPausePending=false;playingEventCount++;pauseControl.manualPaused=false;pauseControl.manualIntentUntil=0;pauseControl.pausedAt=null;}
            task.playbackEvents.push(state);if(task.playbackEvents.length>12)task.playbackEvents.shift();
            wakeMedia?.();
        };
        // 媒体事件唤醒当前轮询；避免暂停后只能等后台定时器恢复调度。
        const waitForMedia=async(ms=limits.pollMs)=>{
            let wake;const mediaEvent=new Promise(resolve=>{wake=resolve;wakeMedia=resolve;});
            try {await race(Promise.race([wait(ms),mediaEvent]));}
            finally {if(wakeMedia===wake)wakeMedia=null;}
        };
        const popupKey=`cx_video_quiz:${scope}:${entry.id}:${run.expectedTab || 'current'}:${task.number || 1}`;
        task.videoQuizzes=get(popupKey,[]);
        if(!Array.isArray(task.videoQuizzes))task.videoQuizzes=[];
        let rewatchGrant=null;
        const quizHandler=isAudio?{handle:async()=>false,close(){}}:createCourseVideoQuizHandler(video,task.videoQuizzes,{
            settings:{...settings,diagnosticTaskId,videoQuizAttempts:run.videoQuizAttempts,videoQuizRandom:run.videoQuizRandom},signal,now,confirmMs:limits.videoQuizConfirmMs,
            guard:()=>{guard();if(!video.isConnected||!courseFrameTree(owner).documents.includes(video.ownerDocument))throw new Error('视频节点或页面已替换，已停止');},
            wake:()=>wakeMedia?.(),wait:waitForMedia,playingCount:()=>playingEventCount,
            status:message=>emit(message,'course-video-quiz'),
            save:()=>{set(popupKey,task.videoQuizzes);save();},
            font:ensureFontDecoded,solve:(snapshot,config,status)=>solveQuestionBatches(snapshot,config,status,{retryTransient:true,
                onProgress:result=>{guard();ctl.output({version:ASSISTANT_VERSION,schemaVersion:snapshot.schemaVersion,questions:snapshot.questions,media:snapshot.media,total:snapshot.questions.length,...result,model:config.model});}}),
            prefill:prefillChecked,submitting:value=>{context.submitting=value;task.videoQuizUnconfirmed=value;},
            waiting:value=>{
                if(value)suspendSpeed();
                if(value&&quizWaitingStartedAt===null){quizWaitingStartedAt=now();syncVideoWaitBudget();pausePacing();}
                if(!value&&quizWaitingStartedAt!==null){quizWaitingStartedAt=null;syncVideoWaitBudget();if(foregroundWaitingStartedAt===null&&manualWaitingStartedAt===null)resumePacing();}
            },
            rewatch:record=>{
                const history=record.history.at(-1);if(!history?.wrong||history.rewatchGranted)return;
                const from=Number.isFinite(history.beforeSeconds)?history.beforeSeconds:pendingSeek?.anchor.seconds??trustedSample.seconds;
                history.rewatchGranted=true;rewatchGrant={record,attempt:record.attempts,from,issuedAt:videoBudgetNow()};
                // 原生回退事件可能先于结果 DOM 到达；确认判错后只给该轮一次额度。
                if(!pendingSeek&&Number.isFinite(video.currentTime)&&video.currentTime<=from&&!video.seeking&&video.readyState>=2){
                    startRequiredReplay(rewatchGrant,snapshot('rewatch'));rewatchGrant=null;
                }
            }
        });
        const handleVideoQuiz=async()=>{
            if(!run.videoQuizAuto)return false;
            const handled=await quizHandler.handle();
            if(requiredReplay?.record.phase==='passed')finishRequiredReplay(videoBudgetNow());
            return handled;
        };
        const enterForegroundWait=()=>{
            const policy=courseVideoForegroundPolicy(video);
            if(policy.required){task.foregroundState.required=true;task.foregroundState.evidence=policy.evidence;}
            const state=courseOwnerForegroundState(owner);
            if(courseForcePlaybackEnabled()||!task.foregroundState.required || state.visible&&state.focused)return false;
            if(foregroundWaitingStartedAt===null){
                suspendSpeed();foregroundWaitingStartedAt=now();task.foregroundState.waitCount++;task.foregroundState.waiting=true;
                syncVideoWaitBudget();pausePacing();
            }
            if(!video.paused&&!video.ended){foregroundPausePending=true;policyPauseExpected=true;video.pause();}
            return true;
        };
        const onForegroundChange=()=>{if(!run.cancelled&&!context.skipped){enterForegroundWait();wakeMedia?.();}};
        const finishForegroundWait=()=>{
            if(foregroundWaitingStartedAt===null)return;
            const elapsed=Math.max(0,now()-foregroundWaitingStartedAt);
            task.foregroundState.waitMs+=elapsed;task.foregroundState.waiting=false;foregroundWaitingStartedAt=null;syncVideoWaitBudget();
            if(pendingSeek)pendingSeek.stableSince=null;
            if(manualWaitingStartedAt===null&&quizWaitingStartedAt===null)resumePacing();
        };
        const waitForVideoForeground=async()=>{
            await handleVideoQuiz();
            try {
                while(enterForegroundWait()){
                    await handleVideoQuiz();guard();
                    if(!video.isConnected || !courseFrameTree(owner).documents.includes(video.ownerDocument))throw new Error('视频节点或页面已替换，已停止');
                    emit('本任务要求前台观看，等待返回课程页','course-foreground');
                    await waitForMedia();
                }
            } finally {finishForegroundWait();}
        };
        const waitForManualPlayback=async()=>{
            suspendSpeed();
            if(manualWaitingStartedAt===null){
                manualWaitingStartedAt=now();task.pauseState.waitCount++;task.pauseState.waiting=true;
                task.pauseState.reason=pauseControl.scriptPaused?'已通过脚本暂停，点击继续':pauseControl.recoveryBlocked?'连续恢复无效，请返回课程页手动播放':'已手动暂停，请手动播放后继续';
                task.backgroundState.category=pauseControl.recoveryBlocked?'recovery-blocked':'manual';task.backgroundState.reason=task.pauseState.reason;
                syncVideoWaitBudget();pausePacing();
            }
            try {
                while((video.paused||pauseControl.scriptPaused)&&!video.ended){
                    if(!pauseControl.scriptPaused&&(pauseControl.resumeRequested||courseForcePlaybackEnabled()&&!pauseControl.manualPaused&&!pauseControl.recoveryBlocked))break;
                    await handleVideoQuiz();guard();await waitForVideoForeground();
                    if(!video.isConnected || !courseFrameTree(owner).documents.includes(video.ownerDocument))throw new Error('视频节点或页面已替换，已停止');
                    if(video.error)throw new Error(`视频加载/播放失败（错误 ${video.error.code}）`);
                    emit(pauseControl.scriptPaused?`${mediaLabel}已暂停，点击脚本“继续”`:`${mediaLabel}已暂停，等待你手动播放后继续`,'course-paused');await waitForMedia();
                }
                foregroundPausePending=false;pauseControl.manualPaused=false;pauseControl.manualIntentUntil=0;
                task.backgroundState.category='playing';task.backgroundState.reason=null;
            } finally {
                if(manualWaitingStartedAt!==null)task.pauseState.waitMs+=Math.max(0,now()-manualWaitingStartedAt);
                manualWaitingStartedAt=null;task.pauseState.waiting=false;syncVideoWaitBudget();
                if(foregroundWaitingStartedAt===null&&quizWaitingStartedAt===null)resumePacing();
            }
        };
        const onPlayerInput=event=>{
            if(!context.skipped&&!run.cancelled)courseTrackPauseInput(event,video,pauseControl,now(),limits.videoManualPauseIntentMs);
        };
        const pauseDocuments=[...new Set([owner,video.ownerDocument])];
        for(const doc of pauseDocuments)for(const type of ['pointerdown','click','keydown'])doc.addEventListener(type,onPlayerInput,true);
        const releaseProtection=backgroundPlaybackGuard?.activate({video,
            isPaused:()=>pauseControl.scriptPaused||video.paused,
            canToggle:()=>!context.submitting&&quizWaitingStartedAt===null&&!courseVideoQuizCandidate(video),
            wake:()=>wakeMedia?.(),
            settingsChanged:()=>{
                if(courseForcePlaybackEnabled()&&!pauseControl.scriptPaused){pauseControl.manualPaused=false;pauseControl.recoveryBlocked=false;pauseControl.manualIntentUntil=0;}
                if(courseForcePlaybackEnabled())finishForegroundWait();
                wakeMedia?.();
            },
            togglePause:()=>{
                guard();
                if(pauseControl.scriptPaused||video.paused){
                    pauseControl.scriptPaused=false;pauseControl.manualPaused=false;pauseControl.recoveryBlocked=false;
                    pauseControl.resumeRequested=true;pauseControl.manualIntentUntil=0;pauseControl.pausedAt=now()-500;
                    task.unstableResumes=0;
                } else {pauseControl.scriptPaused=true;policyPauseExpected=true;video.pause();}
                wakeMedia?.();
            },
            canProtect:()=>{
                if(!isCurrent()||run.cancelled||context!==run.chapter||context.skipped||context.submitting||run.resting
                    ||fatalError||pendingSeek||video.seeking||video.error||video.readyState<2||pauseControl.scriptPaused||pauseControl.manualPaused||pauseControl.recoveryBlocked||courseManualPausePending(pauseControl,now())
                    ||manualWaitingStartedAt!==null||foregroundWaitingStartedAt!==null||quizWaitingStartedAt!==null
                    ||!courseForcePlaybackEnabled()||courseVideoQuizCandidate(video))return false;
                guard();return courseFrameTree(owner).documents.includes(video.ownerDocument);
            },onSuppressed:()=>{task.backgroundState.interceptedMouseouts++;}})||(()=>{});
        run.releaseVideoProtection=releaseProtection;
        const eventTypes=['pause','playing','waiting','stalled','error','ended','timeupdate','seeking','seeked','canplay','loadeddata','ratechange','loadstart','emptied'];
        for(const type of eventTypes)video.addEventListener(type,onMediaEvent);
        owner.addEventListener('visibilitychange',onForegroundChange);
        owner.defaultView.addEventListener('blur',onForegroundChange);
        owner.defaultView.addEventListener('focus',onForegroundChange);
        try {
            const videoUntil=async(test,message)=>{
                const end=videoBudgetNow()+limits.videoLoadMs;
                while(true){
                    guard();await waitForVideoForeground();
                    const value=test();if(value)return value;
                    if(videoBudgetNow()>=end)throw courseTimeoutError(message);
                    await waitForMedia();
                }
            };
            const startPlayback=async(recovery=false)=>{
                guard();
                await waitForVideoForeground();
                try {
                    video.muted=run.muteVideo;
                    const startDeadline=videoBudgetNow()+limits.videoLoadMs,playingAtStart=playingEventCount;
                    let lastAttemptAt=-Infinity,playError=null,foregroundWaitCount=task.foregroundState.waitCount;
                    while(true){
                        guard();await waitForVideoForeground();
                        if(!video.isConnected||!courseFrameTree(owner).documents.includes(video.ownerDocument))throw new Error('视频节点或页面已替换，已停止');
                        if(video.error)throw new Error(`视频加载/播放失败（错误 ${video.error.code}）`);
                        if(recovery){
                            observe(snapshot('recovery-review'),true);if(fatalError)throw fatalError;
                            if(pendingSeek){await waitForMedia();continue;}
                        }
                        // 明确手动暂停交给人工等待；未知中断可有限重试，浏览器拒绝不能绕过。
                        if(pauseControl.scriptPaused||pauseControl.manualPaused){await waitForManualPlayback();continue;}
                        if(pauseControl.manualPaused&&video.paused&&(!playError||playError.name==='AbortError'))break;
                        if(playError?.name==='AbortError'&&(task.foregroundState.waitCount>foregroundWaitCount
                            ||!pauseControl.manualPaused))playError=null;
                        if(playError)throw playError;
                        // 已收到真正开始播放的事件，随后暂停交给人工暂停流程，不能抢播。
                        if(playingEventCount>playingAtStart||video.ended||!video.paused&&video.readyState>=2)break;
                        if(recovery&&task.unstableResumes>=limits.maxResumes){
                            if(courseForcePlaybackEnabled())throw courseTimeoutError('视频连续恢复无效，已结束本次恢复');
                            pauseControl.recoveryBlocked=true;return;
                        }
                        if(videoBudgetNow()>=startDeadline)throw courseTimeoutError('视频启动超时，播放入口重试后仍未开始播放');
                        const retryButton=playRequestPending&&video.paused?courseVideoStartButton(video):null;
                        if(video.paused&&(!playRequestPending||retryButton)&&videoBudgetNow()-lastAttemptAt>=(recovery?(courseForcePlaybackEnabled()?500:limits.resumeMs):limits.videoStartRetryMs)
                            &&(!recovery||now()-pauseControl.lastAttemptAt>=(courseForcePlaybackEnabled()?500:limits.resumeMs))) {
                            lastAttemptAt=videoBudgetNow();pauseControl.lastAttemptAt=now();foregroundWaitCount=task.foregroundState.waitCount;
                            task.startAttempts=(task.startAttempts||0)+1;
                            if(recovery){
                                if(task.unstableResumes===0)resumeProgress=0;
                                task.resumes++;task.unstableResumes++;task.backgroundState.recoveryAttempts++;task.backgroundState.category='recovering';
                            }
                            // 原生入口尚未响应时重试点击，复用正在等待的播放请求及取消监听。
                            if(retryButton)retryButton.click();
                            else {
                                playRequestPending=true;
                                requestCourseVideoPlayback(video,signal,limits.videoLoadMs,taskNow).then(()=>{
                                    if(signal.aborted||run.cancelled||pauseControl.scriptPaused)video.pause();
                                },error=>{playError=error;}).finally(()=>{playRequestPending=false;wakeMedia?.();});
                            }
                            if(playingEventCount>playingAtStart||video.ended||!video.paused&&video.readyState>=2)continue;
                        }
                        await verificationReady();
                        emit(video.paused?`${mediaLabel}尚未开始播放，等待启动重试…`:`已请求播放，正在等待${mediaLabel}加载…`,'course-video-start');
                        await waitForMedia();
                    }
                    guard();
                } catch(error) {
                    if(context.skipped || run.cancelled)throw error;
                    throw Object.assign(new Error(error.name==='NotAllowedError'?'浏览器阻止自动播放，请手动启用播放后重新开始':`${mediaLabel}无法启动：${error.message}`),{code:error.code});
                }
            };
            if(releaseProtection.settled)await race(releaseProtection.settled);
            if(run.videoDelay.enabled&&run.videoDelayUntil!==null){
                const deadline=run.videoDelayUntil;
                const manualStart=event=>{if(courseVideoPauseInput(event,video))pauseControl.resumeRequested=true;};
                step.skipWait=()=>{pauseControl.resumeRequested=true;wakeMedia?.();};
                video.ownerDocument.addEventListener('pointerdown',manualStart,true);video.ownerDocument.addEventListener('keydown',manualStart,true);
                pausePacing();
                try {
                    while(now()<deadline&&!pauseControl.resumeRequested){
                        guard();await waitForVideoForeground();
                        if(!video.isConnected||!courseFrameTree(owner).documents.includes(video.ownerDocument))throw new Error('视频节点或页面已替换，已停止');
                        if(!video.paused){policyPauseExpected=true;video.pause();}
                        emit(`下一段${mediaLabel}将在 ${Math.ceil(Math.max(0,deadline-now())/1000)} 秒后播放`,'course-video-delay');
                        await waitForMedia(Math.min(limits.pollMs,Math.max(1,deadline-now())));
                    }
                    run.videoDelayUntil=null;save();
                } finally {
                    step.skipWait=null;
                    video.ownerDocument.removeEventListener('pointerdown',manualStart,true);video.ownerDocument.removeEventListener('keydown',manualStart,true);resumePacing();
                }
            }
            if(pauseControl.scriptPaused)await waitForManualPlayback();
            pauseControl.resumeRequested=false;
            if(video.paused)await startPlayback();
            if(video.paused&&!video.ended&&pauseControl.manualPaused)await waitForManualPlayback();
            emit(`已启动${mediaLabel}，正在读取时长…`,'course-video');
            await videoUntil(()=>Number.isFinite(video.duration)&&video.duration>0,`${mediaLabel}时长无法读取或仍在加载`);
            task.durationSeconds=Number(video.duration);lastMotionAt=videoBudgetNow();
            while(true) {
                guard();
                if (!video.isConnected) throw new Error('视频节点已替换，已停止');
                await waitForVideoForeground();
                await handleVideoQuiz();
                if(pauseControl.scriptPaused||pauseControl.manualPaused){await waitForManualPlayback();continue;}
                collectVideoInfo();
                if(!courseFrameTree(owner).documents.includes(video.ownerDocument)) throw new Error('视频页面已切换，已停止');
                video.muted=run.muteVideo;
                if (video.error) throw new Error(`视频加载/播放失败（错误 ${video.error.code}）`);
                if(video.paused&&!foregroundPausePending&&courseManualPausePending(pauseControl,now()))pauseControl.manualPaused=true;
                const wasPending=Boolean(pendingSeek),currentSample=snapshot('poll');observe(currentSample,true);
                if(fatalError)throw fatalError;
                // 先完成位置判定，再处理当前结束状态；后台晚唤醒不能把已正常结束的重播判为超时。
                if(pendingSeek){
                    if(video.paused){pauseControl.recoveryBlocked ||= task.unstableResumes>=limits.maxResumes;}
                    if(video.paused&&(pauseControl.manualPaused||!courseForcePlaybackEnabled()&&pauseControl.recoveryBlocked))await waitForManualPlayback();
                    else await waitForMedia();
                    continue;
                }
                for(const quiz of task.videoQuizzes){
                    if(quiz.phase==='replay-wait'&&quiz.rewatch&&video.currentTime>quiz.rewatch.from+limits.videoProgressEpsilonSeconds
                        &&!video.paused&&!courseVideoQuizCandidate(video)){
                        quiz.phase='passed';quiz.gateResult='回看后平台允许继续';
                        if(requiredReplay?.record===quiz)finishRequiredReplay(currentSample.budgetAt);
                        set(popupKey,task.videoQuizzes);save();
                    }
                }
                if(video.ended){await handleVideoQuiz();guard();recordReplay(currentSample,'ended');break;}
                if(requiredReplay&&currentSample.budgetAt>=requiredReplay.deadline)throw courseTimeoutError('视频弹题要求回看，长时间未恢复正常播放');
                if(replay&&currentSample.budgetAt>=replayDeadline(currentSample.budgetAt)){recordReplay(currentSample,'timeout');throw courseTimeoutError('视频反复回退，长时间没有新增播放进展');}
                if(!video.ended&&video.paused){
                    // 未收到 pause 事件时也回读可信输入意图；不能因后台事件排队而抢播。
                    if(courseManualPausePending(pauseControl,now())&&!foregroundPausePending)pauseControl.manualPaused=true;
                    pauseControl.recoveryBlocked ||= task.unstableResumes>=limits.maxResumes;
                    if(pauseControl.manualPaused){await waitForManualPlayback();continue;}
                    if(courseForcePlaybackEnabled()){
                        if(pauseControl.recoveryBlocked)throw courseTimeoutError('视频连续恢复无效，已结束本次恢复');
                    } else if(pauseControl.manualPaused||pauseControl.recoveryBlocked){await waitForManualPlayback();continue;}
                    if(videoBudgetNow()-lastMotionAt>=limits.stallMs)throw courseTimeoutError(`${mediaLabel}进度长时间没有变化，可能正在缓冲或暂停`);
                    task.backgroundState.category='unknown';task.backgroundState.reason=courseForcePlaybackEnabled()?'强制连续播放：暂停后有限恢复':'暂停来源未确认，按旧版规则有限恢复';
                    pauseControl.pausedAt??=now();
                    const retryDelay=courseForcePlaybackEnabled()?500:limits.resumeMs;
                    if(video.readyState>=2&&now()-pauseControl.pausedAt>=(courseForcePlaybackEnabled()?500:0)&&now()-pauseControl.lastAttemptAt>=retryDelay){
                        pauseControl.resumeRequested=false;
                        emit(`${mediaLabel}暂停，正在尝试恢复播放`,'course-video');await startPlayback(true);
                    }else await waitForMedia();
                    continue;
                }
                foregroundPausePending=false;task.backgroundState.category='playing';task.backgroundState.reason=null;
                // 复用已通过弹题、前台、定位和媒体检查的播放入口；不在人工等待期间操作菜单。
                if(video.readyState>=2&&!isAudio&&!courseVideoQuizCandidate(video))task.speedState=courseApplyVideoSpeed(video,speedAttempts,
                    {enabled:run.speedEnabled&&!sampling,disabledReason:sampling&&run.speedEnabled?'recognition-enabled':'switch-off',now,readyMs:limits.speedReadyMs,confirmMs:limits.speedConfirmMs,generation:speedGeneration});
                // 定位位移不刷新停滞时间。先给一次普通媒体采样机会，随后必检原停滞计时；
                // 连续定位也不能反复续期，只有等待期间的真实普通播放进展能避免超时。
                if(wasPending&&!video.ended){
                    await waitForMedia();
                    if(fatalError)throw fatalError;
                    // 等待期间可能已结束；回到统一入口复查位置，再处理完成，不能先报停滞。
                    if(video.ended)continue;
                    if(videoBudgetNow()-lastMotionAt>=limits.stallMs)throw courseTimeoutError('视频进度长时间没有变化，可能正在缓冲或暂停');
                    continue;
                }
                if (videoBudgetNow()-lastMotionAt>=limits.stallMs) throw courseTimeoutError(`${mediaLabel}进度长时间没有变化，可能正在缓冲或暂停`);
                const remaining=Math.max(0,video.duration-video.currentTime);
                emit(`第 ${run.chapterIndex+1}/${queue.length} 章：${mediaLabel} ${Math.floor(video.currentTime)}/${Math.floor(video.duration)} 秒，剩余约 ${Math.ceil(remaining)} 秒`,'course-video');
                await waitForMedia();
            }
            if(isAudio)await until(()=>courseTaskComplete(video)===true,limits.completionMs,'音频已播放结束，平台尚未确认任务完成');
            else await taskDone(video);
            if(settings.videoInfoEnabled&&!isAudio){
                collectVideoInfo(true);videoInfo.observe(video,{force:true});
                emit('视频已结束，正在整理已采样的画面信息…','course-video');await race(videoInfo.flush());guard();
            }
            task.status='done';task.endedAt=now();report.videos++;
            if(run.videoDelay.enabled){
                const cfg=run.videoDelay,seconds=cfg.mode==='random'?cfg.minSeconds+Math.floor(Math.random()*(cfg.maxSeconds-cfg.minSeconds+1)):cfg.fixedSeconds;
                run.videoDelayUntil=now()+seconds*1000;save();
            }
        } finally {
            suspendSpeed();
            releaseProtection();if(run.releaseVideoProtection===releaseProtection)run.releaseVideoProtection=null;
            for(const doc of pauseDocuments)for(const type of ['pointerdown','click','keydown'])doc.removeEventListener(type,onPlayerInput,true);
            quizHandler.close();videoInfo.close();
            task.playbackState=snapshot('snapshot');
            for(const type of eventTypes)video.removeEventListener(type,onMediaEvent);
            owner.removeEventListener('visibilitychange',onForegroundChange);
            owner.defaultView.removeEventListener('blur',onForegroundChange);
            owner.defaultView.removeEventListener('focus',onForegroundChange);
            finishForegroundWait();if(task.status==='done'||task.status==='already')run.activeVideo=null;
        }
    }

    // 速课 / 微课按页处理音频。
    async function playCourseAudioSlides({run,context,stepGuard,owner,now,limits,race,emit,wait,report,until,settings,verificationReady,taskNow,queue,save}, container, task, scopeDoc, audios) {
        const step=run.step,signal=step?.abort.signal||context.abort.signal,guard=stepGuard(step);
        if((run.skipLearned||run.retrying)&&courseTaskComplete(container)===true){task.status='already';return;}
        const wrappers=new Set(audios.map(audio=>audio.closest('.swiper-slide')?.parentElement||null));
        if(wrappers.size!==1)throw new Error('音频任务包含多个无法唯一确认的播放区域，请手动处理');
        const [wrapper]=wrappers;
        const carousel=wrapper?.closest('.swiper,.swiper-container');
        const viewport=carousel||wrapper?.parentElement;
        const scopeURL=pageURL(scopeDoc);
        const nativeMicroCourse=isCourseStudyOrigin(scopeURL?.origin)&&/^\/ananas\/modules\/zt\/microCourse(?:\/|$)/i.test(scopeURL.pathname);
        const attachmentScope=container.ownerDocument===scopeDoc?container:nativeMicroCourse?scopeDoc.body:null;
        const selector='.swiper-slide:not(.swiper-slide-duplicate)';
        const slides=()=>wrapper?[...wrapper.children].filter(node=>node.matches(selector)):[];
        const total=slides().length;
        const ensureCurrent=()=>{
            guard();
            if(!container.isConnected||!courseFrameTree(owner).documents.includes(scopeDoc)
                ||wrapper&&(!wrapper.isConnected||slides().length!==total))throw new Error('音频任务页面或页数已变化，请人工确认');
        };
        const activeIndex=()=>{
            const list=slides();
            const marked=list.filter(node=>node.classList.contains('swiper-slide-active')&&courseElementVisible(node));
            if(marked.length)return marked.length===1?list.indexOf(marked[0]):-1;
            const visible=list.filter(courseElementVisible);
            if(visible.length===1)return list.indexOf(visible[0]);
            if(!viewport)return -1;
            // 幻灯片和视口始终同属音频文档。
            const box=viewport.getBoundingClientRect();
            if(box.width<=0||box.height<=0)return -1;
            const x=box.left+box.width/2,y=box.top+box.height/2;
            const centered=visible.filter(node=>{
                const rect=node.getBoundingClientRect();
                return rect.left<=x&&rect.right>x&&rect.top<=y&&rect.bottom>y;
            });
            return centered.length===1?list.indexOf(centered[0]):-1;
        };
        const findControls=scope=>[...(scope?.querySelectorAll('.swiper-button-next,a.next,button.next,[role="button"].next')||[])]
            .filter(node=>courseElementVisible(node)&&!node.closest('.swiper-slide')
                && (!node.closest('.swiper,.swiper-container')||node.closest('.swiper,.swiper-container')===carousel));
        const advance=async(index)=>{
            ensureCurrent();
            if(activeIndex()!==index)throw new Error('音频所在页已变化，请人工确认');
            const local=findControls(viewport!==scopeDoc.body?viewport:null);
            const uniqueAttachment=attachmentScope&&[...attachmentScope.querySelectorAll(selector)].every(slide=>slide.parentElement===wrapper);
            const candidates=local.length?local:uniqueAttachment?findControls(attachmentScope):[];
            const [control]=candidates;
            if(candidates.length!==1||control.matches(':disabled,[disabled],[aria-disabled="true"],.disabled,.swiper-button-disabled'))
                throw new Error('无法唯一确认当前音频幻灯片的下一页控件');
            control.click();
            await until(()=>{
                ensureCurrent();
                const active=activeIndex();
                if(active>index+1)throw new Error('音频幻灯片跳到了其他页，请人工确认');
                return active===index+1;
            },limits.loadMs,'音频任务无法确认已切换到下一页');
            await race(wait(limits.slideMs));
        };
        task.startSeconds=0;task.resumes=0;task.pauseCount=0;task.progress=0;
        const playOne=async(audio,label,index)=>{
            const check=()=>{
                ensureCurrent();
                if(!audio.isConnected||courseTaskContainer(audio)!==container||wrapper&&activeIndex()!==index)
                    throw new Error('当前播放的音频或幻灯片已变化，请人工确认');
                if(audio.error)throw new Error(`${label}加载或播放失败（错误 ${audio.error.code}）`);
            };
            await verificationReady();check();
            if(audio.ended)return;
            run.activeVideo=audio;
            try {
                audio.muted=run.muteVideo;
                if(audio.paused&&courseVideoForegroundPolicy(audio).required) {
                    emit('该音频要求在前台播放，请返回课程页面','course-paused');
                    await until(()=>{
                        check();
                        const {visible,focused}=courseOwnerForegroundState(owner);
                        return visible&&focused;
                    },limits.loadMs,'未返回前台，音频未开始播放');
                }
                if(audio.paused)await race(requestCourseVideoPlayback(audio,signal,limits.videoLoadMs,now));
                let lastTime=Number(audio.currentTime),lastMotion=taskNow();
                const duration=Number.isFinite(audio.duration)?audio.duration:0;
                const deadline=taskNow()+duration*1000+120000;
                while(!audio.ended) {
                    check();
                    const seconds=Number(audio.currentTime),time=taskNow();
                    if(seconds>lastTime)lastMotion=time;
                    lastTime=seconds;
                    if(time-lastMotion>=limits.stallMs)throw courseTimeoutError(`${label}进度长时间没有变化`);
                    if(time>=deadline)throw courseTimeoutError(`${label}播放超时`);
                    emit(audio.paused?`${label}已暂停，等待继续播放`:`第 ${run.chapterIndex+1}/${queue.length} 章：${label} ${Math.floor(seconds)}/${Math.floor(duration)} 秒`,'course-video');
                    await race(wait(limits.pollMs));
                }
                check();
            } finally {
                if(run.activeVideo===audio){
                    if(!audio.ended&&!audio.paused)audio.pause();
                    run.activeVideo=null;
                }
            }
        };
        if(!wrapper) {
            for(let index=0;index<audios.length;index++) {
                await playOne(audios[index],`音频 ${index+1}/${audios.length}`);
                task.progress=index+1;
            }
        } else {
            let firstIndex;
            await until(()=>{ensureCurrent();firstIndex=activeIndex();return firstIndex>=0;},limits.loadMs,'无法确认音频幻灯片的当前页');
            for(let index=firstIndex;index<total;index++) {
                ensureCurrent();
                if(activeIndex()!==index)throw new Error('音频所在页已变化，请人工确认');
                const slide=slides()[index];
                const pageAudios=[...slide.querySelectorAll('audio')].filter(audio=>courseAudioTaskContainer(audio)===container);
                for(const audio of pageAudios)await playOne(audio,`音频 ${index+1}/${total} 页`,index);
                task.progress=index+1;
                if(index+1<total)await advance(index);
            }
        }
        await until(()=>{ensureCurrent();return courseTaskComplete(container)===true;},limits.completionMs,'音频已播放结束，平台尚未确认任务完成');
        task.status='done';task.endedAt=now();report.videos++;
        if(run.videoDelay.enabled){
            const cfg=run.videoDelay,seconds=cfg.mode==='random'?cfg.minSeconds+Math.floor(Math.random()*(cfg.maxSeconds-cfg.minSeconds+1)):cfg.fixedSeconds;
            run.videoDelayUntil=now()+seconds*1000;save();
        }
    }
