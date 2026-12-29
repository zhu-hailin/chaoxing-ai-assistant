    async function solveCourseQuiz({run,context,stepGuard,owner,now,limits,race,emit,wait,report,until,settings,verification,diagnosticTaskId,ctl,submissionReadbacks}, doc, task, chapter) {
        const step=run.step,signal=step?.abort.signal||context.abort.signal,guard=stepGuard(step);
        const review=courseQuizReviewError;
        const manualAnswer=(message,deferQuiz=false)=>Object.assign(new Error(message),{code:'COURSE_MANUAL_ANSWER_REQUIRED',deferQuiz});
        const verificationPasses=verification.passes;
        const homeworkRoot=doc.querySelector('.fanyaMarking_left');
        const isHomework=Boolean(homeworkRoot);
        const taskLabel=isHomework?'作业':'章节测验';
        const complete=isHomework?courseHomeworkComplete(doc):courseQuizComplete(doc);
        if (complete || courseTaskComplete(homeworkRoot||doc.querySelector('.CeYan,.singleQuesId,.TiMu,[data-quiz-status]')||doc.body)===true) {task.status='already';emit(`${taskLabel}已完成，跳过作答…`,'course-running');return;}
        if(isHomework&&!run.homeworkAuto) {
            task.status='manual-pending';task.reason='自动做作业已关闭，已跳过且未提交，需人工处理';
            chapter.issues.push({number:null,reason:task.reason});
            emit('自动做作业已关闭，跳过作业并继续…','course-running');return;
        }
        if(!isHomework&&!run.submit) {
            task.status='manual-pending';task.reason='自动提交章节测验已关闭，已跳过且未提交，需人工处理';
            chapter.issues.push({number:null,reason:task.reason});
            emit('自动提交已关闭，跳过章节测验并继续…','course-running');
            return;
        }
        context.stage='quiz-analysis';
        emit('正在读取章节测验…','generating');await race(ensureFontDecoded(doc));guard();
        const body=doc.body;
        const checkQuiz=()=>{
            guard();
            if(verification.passes!==verificationPasses)throw courseVerificationWaitError();
            if(!courseFrameTree(owner).documents.includes(doc)||doc.body!==body)throw new Error('测验页面已切换，已停止');
        };
        const runtime={taskId:diagnosticTaskId,checkCurrent:checkQuiz,signal};
        const editorPending=graph=>[...graph.bindings.values()].some(binding=>binding.ueditor?.initializing);
        let graph=parseQuestionGraph(doc);
        if(editorPending(graph)) {
            context.stage='quiz-editor';
            emit('正在等待章节测验的答题编辑器就绪…','course-running');
            const questions=graph.questions.map(question=>[question.id,question.type,question.question,question.options,graph.bindings.get(question.id).node]);
            const pendingIds=[...graph.bindings].filter(([,binding])=>binding.ueditor?.initializing).map(([id])=>id);
            let candidate;
            try {
                graph=await until(()=>{
                    checkQuiz();
                    const live=parseQuestionGraph(doc);
                    if(live.questions.length!==questions.length||live.questions.some((q,index)=>{
                        const [id,type,text,options,node]=questions[index];
                        return q.id!==id||q.type!==type||q.question!==text||JSON.stringify(q.options)!==JSON.stringify(options)||live.bindings.get(q.id).node!==node;
                    }))throw review('等待编辑器时测验题目已变化，请重新开始');
                    if(editorPending(live)){candidate=null;return false;}
                    if(pendingIds.some(id=>!live.bindings.get(id)?.ueditor?.valid))throw review('章节测验答题编辑器的绑定未能确认，请在当前页检查');
                    if(candidate) {
                        try {checkSnapshot(candidate);return live;}
                        catch(error){if(!['CX-PAR-008','CX-CTL-006'].includes(error.cxCode||error.code))throw error;}
                    }
                    candidate=createQuestionSnapshot(live,{...runtime,doc});
                    return false;
                },limits.loadMs,'章节测验答题编辑器尚未就绪，请在当前页检查');
            } catch(error) {
                if(error.code==='COURSE_TIMEOUT')throw review(error.message,error);
                throw error;
            }
        }
        context.stage='quiz-analysis';
        emit('正在分析章节测验…','generating');
        const snapshot=extractQuestionSnapshot(doc,{},runtime,graph);
        const checkPreparedQuiz=()=>{
            guard();if(verification.passes!==verificationPasses)throw courseVerificationWaitError();
            try {checkSnapshot(snapshot);}
            catch(error){guard();throw review(`测验页面或作答控件已变化：${error.message}`,error);}
        };
        snapshot.courseContext=settings.videoInfoEnabled?captureCurrentCourseContext(owner):[];
        const data={version:ASSISTANT_VERSION,schemaVersion:3,questions:snapshot.questions,media:snapshot.media,total:snapshot.questions.length};
        ctl.output(data);
        if(!data.questions.length) throw new Error(`${taskLabel}没有可提取的题目`);
        const missingStems=data.questions.filter(q=>q.diagnostics.includes('缺少可读取题干'));
        const missingStemReason=missingStems.length?`第 ${missingStems.map(q=>q.number).join('、')} 题缺少可读取题干` : '';
        const known=data.questions.filter(q=>q.capabilities.analyze);
        if(!known.length) {
            chapter.issues.push(...data.questions.map(q=>({number:q.number,reason:q.diagnostics.join('；')||'题型未适配'})));
            throw manualAnswer(missingStemReason?`${missingStemReason}，测验未提交`:'测验题型尚未适配，无法自动填写',Boolean(missingStemReason));
        }
        if(!settings.key || !settings.model) {
            chapter.issues.push(...data.questions.map(q=>({number:q.number,reason:`${taskLabel}需要先配置模型和 API Key`})));
            throw new Error(`${taskLabel}需要先配置模型和 API Key`);
        }
        let answers;
        try { answers=await race(solveQuestionBatches(snapshot,{...settings,diagnosticTaskId,courseContext:snapshot.courseContext,signal},message=>emit(message,'generating'),
            {retryTransient:true,onProgress:result=>{guard();ctl.output({...data,...result,model:settings.model});}})); }
        catch(error) {guard();chapter.issues.push(...data.questions.map(q=>({number:q.number,reason:`未完成分析：${error.message}`,code:normalizeCxError(error).code})));throw error;}
        checkPreparedQuiz();
        const payload={...data,...answers,model:settings.model};ctl.output(payload);
        const byId=new Map(answers.answers.map(a=>[a.id,a])),units=questionAnswerSnapshot(snapshot).questions;
        if(!units.length)throw review(`${taskLabel}缺少可核对的作答位置，未提交`);
        const rememberPrefillDetails=summary=>{
            for(const reason of summary.details) {
                const number=/^第(\d+)题/.exec(reason)?.[1];
                chapter.issues.push({number:number?Number(number):null,reason});
            }
        };
        context.stage='quiz-prefill';
        let summary;
        try {
            if(answers.answers.some(a=>a.answer.length)) {
                emit('正在填写章节测验并核对原生答案…','generating');
                summary=await race(prefillChecked(snapshot,answers.answers,{signal,recheckWrites:true,submitSyncedEditors:true}));
            } else summary={filled:0,already:0,skipped:units.length,unverified:0,
                details:answers.answers.map(a=>`第${a.number}题：${a.answerPolicy?.reason || a.reason || '需人工处理'}`)};
        } catch(error) {
            guard();if(verification.passes!==verificationPasses||error.code==='COURSE_VERIFICATION_WAIT')throw courseVerificationWaitError();
            if(error.prefillSummary){ctl.output({...payload,prefill:error.prefillSummary});rememberPrefillDetails(error.prefillSummary);}
            throw review(`章节测验填写中断：${error.message}，请在当前页核对`,error);
        }
        checkPreparedQuiz();ctl.output({...payload,prefill:summary});
        const confirmedAnswers=summary.filled+summary.already;
        const invalid=units.filter(q=>!questionCanAutoAnswer(q,byId.get(q.id)?.answerPolicy) || !questionPrefillAllowed(q) || !byId.get(q.id)?.answer?.length);
        const writesNeedReview=summary.unverified||summary.requiresManualSave||!confirmedAnswers&&invalid.length<units.length;
        if(!answers.analysisComplete) {
            chapter.issues.push(...missingStems.map(q=>({number:q.number,reason:'缺少可读取题干'})));
            chapter.issues.push(...answers.analysisFailures.map(item=>({number:units.find(q=>q.id===item.id)?.number || null,reason:`${item.reason}（${item.code}）`,code:item.code})));
            rememberPrefillDetails(summary);
            const message=`${missingStemReason||taskLabel+'有题目未完成分析'}，已核对 ${confirmedAnswers}/${units.length} 个作答位置，未提交`;
            const questionFailures=answers.analysisFailures.length>0&&answers.analysisFailures.every(item=>
                ['CX-PAR-004','CX-RES-001','CX-RES-002','CX-RES-003','CX-RES-004','CX-RES-005','CX-RES-006'].includes(item.code));
            if(questionFailures)throw manualAnswer(message,true);
            if(!confirmedAnswers&&!writesNeedReview&&answers.analysisFailures.length===units.length
                && answers.analysisFailures.every(item=>item.code==='CX-NET-002')) {
                context.stage='quiz-analysis';
                throw courseTimeoutError(`${taskLabel}模型请求超时，未填写或提交`);
            }
            if(writesNeedReview)throw review(message);
            const analysisFailure=answers.analysisFailures.find(item=>item.code!=='CX-RES-003');
            if(analysisFailure||!answers.analysisFailures.length) {
                context.stage='quiz-analysis';
                throw review(message,analysisFailure?{cxCode:analysisFailure.code}:undefined);
            }
            throw manualAnswer(message);
        }
        if(invalid.length || summary.skipped || summary.unverified || confirmedAnswers!==units.length) {
            chapter.issues.push(...invalid.map(q=>({number:q.number,reason:(byId.get(q.id)?.answerPolicy?.status!=='auto'?byId.get(q.id)?.answerPolicy?.reason:null) || byId.get(q.id)?.reason || q.diagnostics.join('；') || '无可靠答案或控件不可自动填写'})));
            rememberPrefillDetails(summary);
            if(missingStemReason)throw manualAnswer(`${missingStemReason}，已核对 ${confirmedAnswers}/${units.length} 个作答位置，未提交`,true);
            const message=confirmedAnswers?`${taskLabel}已确认 ${confirmedAnswers}/${units.length} 个作答位置，仍需人工核对，未提交`:`${taskLabel}未确认写入答案，请在当前页核对`;
            if(writesNeedReview)throw review(summary.unverified&&summary.details.length?`${message}。${summary.details[0]}`:message);
            throw manualAnswer(message);
        }
        if(summary.requiresManualSave) {
            chapter.issues.push({number:null,reason:'UEditor 答案已预填并同步到表单，请人工保存或提交'});
            throw review(`富文本答案已预填，请在当前${taskLabel}手动保存或提交`);
        }
        const uncertain=units.filter(question=>questionSubmissionNeedsReview(question,byId.get(question.id)));
        if(uncertain.length)throw review(`第 ${uncertain.map(question=>question.number).join('、')} 题使用了不完整选项或近似答案，已预填，请人工核对后提交`);
        if(isHomework&&!run.homeworkSubmit) {
            task.status='manual-pending';task.reason='作业已填写，请人工核对并提交';
            chapter.issues.push({number:null,reason:task.reason});
            throw review(task.reason);
        }
        if(!isHomework&&!run.submit) throw review('预填完成，请在当前测验手动提交');
        context.stage='quiz-submit';
        checkPreparedQuiz();
        const buttons=courseSubmitButton(doc);
        if(buttons.length!==1) throw review(`无法唯一确认${taskLabel}提交按钮，请在当前页核对已填答案`);
        if(courseSubmitConfirmation(doc,owner).length) throw Object.assign(new Error('已有提交确认窗口，请人工核对后再开始'),{code:'COURSE_SUBMISSION_UNCONFIRMED'});
        // 必须在第一次点击前保存原 frame/测验标识，点击可能同步触发文档导航。
        const frame=doc.defaultView.frameElement;
        const taskIdFor=target=>{
            const parameters=pageURL(target)?.searchParams;
            return parameters?.get('workId')||(isHomework?parameters?.get('workid'):null);
        };
        const submissionId=taskIdFor(doc);
        const attachment=courseTaskContainer(buttons[0]);
        const attachmentPending=attachment?.matches('.ans-attach-ct')&&courseTaskComplete(buttons[0])===false;
        context.submissionFrames=new Set();
        for(let current=frame,depth=0;current&&depth<12;depth++) {
            context.submissionFrames.add(current);
            if(current.ownerDocument===owner)break;
            current=current.ownerDocument.defaultView?.frameElement;
        }
        context.submitting=true;task.submissionStarted=true;
        let confirmationClicked=false;
        const readSubmission=async()=>{await until(()=>{
            const tree=courseFrameTree(owner);
            // 不读取导航期间的旧完成页，也不把跨域/空文档当提交成功。
            if(tree.inaccessible.length)return false;
            let resultDoc;
            try { resultDoc=frame?.isConnected?frame.contentDocument:doc; }
            catch { return false; }
            const resultInTree=resultDoc?.body&&tree.documents.includes(resultDoc);
            const resultId=resultInTree?taskIdFor(resultDoc):null;
            if(submissionId&&resultId&&resultId!==submissionId)throw new Error(`提交后跳到了其他${taskLabel}，无法确认结果`);
            // 平台也会在原测验的外层附件上更新完成状态，答卷内页可能没有状态标签。
            if(attachmentPending && tree.documents.includes(attachment.ownerDocument)
                && attachment.matches('.ans-attach-ct.ans-job-finished') && courseElementVisible(attachment)) return true;
            if(!resultInTree||submissionId&&resultId!==submissionId||isHomework&&!submissionId&&resultDoc!==doc)return false;
            if(isHomework?courseHomeworkComplete(resultDoc):courseQuizComplete(resultDoc))return true;
            const dialogs=courseSubmitConfirmation(resultDoc,owner);
            if(dialogs.length>1) throw new Error('出现多个提交确认入口，请人工确认');
            if(dialogs.length===1 && !confirmationClicked){guard();confirmationClicked=true;dialogs[0].click();}
            return false;
        },limits.submitMs,`${taskLabel}提交后未收到成功状态，请人工核对；不会重试提交`);
        context.submitting=false;context.submissionFrames=null;
        if(task.status!=='done'){task.status='done';task.questionCount=data.total;if(isHomework)report.homework=(report.homework||0)+1;else report.quizzes++;}};
        submissionReadbacks.set(task,readSubmission);
        emit('正在提交并等待平台确认…','course-submitting');buttons[0].click();
        await readSubmission();submissionReadbacks.delete(task);
    }

    async function processCourseQuiz(env,doc,task,chapter) {
        const issueStart=chapter.issues.length;
        try {
            await solveCourseQuiz(env,doc,task,chapter);
            return task.status;
        } catch(error) {
            env.guard();
            if(error.code!=='COURSE_MANUAL_ANSWER_REQUIRED' || !(error.deferQuiz||env.run.skipUnanswerable)
                || env.context.submitting || courseChapterSubmissionPending(chapter))throw error;
            task.status='manual-pending';task.reason=error.message;
            if(error.deferQuiz)task.deferredQuiz=true;
            task.manualQuestions=chapter.issues.slice(issueStart).map(issue=>({number:issue.number,reason:clean(issue.reason).slice(0,200)}));
            env.emit(task.reason+'，继续后续任务…','course-running');
            return 'deferred';
        }
    }
