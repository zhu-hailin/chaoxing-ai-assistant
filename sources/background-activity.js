    // 后台保持活跃：仅在课程学习页及其课程 iframe 内伪装页面可见、聚焦，
    // 并持有 Web Lock 降低浏览器后台冻结概率；不改动其他网站的行为。
    function backgroundActivityEnabled() {
        try {return get('cx_course_background_alive',true)!==false;} catch {return false;}
    }
    function courseActivityFrameScope() {
        try {
            if(isCourseStudyURL(location))return true;
            if(window.top===window.self)return false;
            // 跨域 iframe 无法读取父页，只接受由课程页面嵌入的 ananas 模块。
            const referrer=document.referrer||'';
            if(/^https?:\/\/(?:[^/]*\.)?(?:chaoxing|xuexitong)\.com\//i.test(referrer)&&/\/ananas\//i.test(referrer))return true;
            let view=window;
            for(let depth=0;depth<5;depth++) {
                if(view.parent===view)return false;
                view=view.parent;
                try {if(isCourseStudyURL(view.location))return true;} catch {return true;}
            }
        } catch {}
        return false;
    }
    function installActivityPatch(doc) {
        const view=doc?.defaultView;
        if(!view||doc.__cxActivityPatch)return;
        doc.__cxActivityPatch=true;
        try {
            Object.defineProperty(doc,'hidden',{configurable:true,get:()=>false});
            Object.defineProperty(doc,'visibilityState',{configurable:true,get:()=>'visible'});
            // 兼容旧 WebKit 前缀，避免播放器读取到隐藏状态。
            Object.defineProperty(doc,'webkitHidden',{configurable:true,get:()=>false});
            Object.defineProperty(doc,'webkitVisibilityState',{configurable:true,get:()=>'visible'});
            doc.hasFocus=()=>true;
        } catch {}
        // 页面脚本通过可见性、失焦或冻结事件暂停播放时，事件不再传递到页面监听器。
        const block=event=>{if(event.isTrusted===false)return;try {event.stopImmediatePropagation();} catch {}};
        for(const type of ['visibilitychange','webkitvisibilitychange','blur','freeze']) {
            doc.addEventListener(type,block,true);
            view.addEventListener(type,block,true);
        }
    }
    function holdActivityLock() {
        try {
            const locks=navigator.locks;
            if(!locks?.request)return;
            // 持有互斥锁可让浏览器把页面视为仍在使用，减少后台冻结与定时器限流。
            locks.request(`cx-ai-course-${Math.random().toString(36).slice(2)}`,()=>new Promise(()=>{}));
        } catch {}
    }
    function initBackgroundActivityPatch() {
        if(initBackgroundActivityPatch.started)return;
        initBackgroundActivityPatch.started=true;
        if(!backgroundActivityEnabled()||!courseActivityFrameScope())return;
        installActivityPatch(document);
        holdActivityLock();
    }
    initBackgroundActivityPatch();
