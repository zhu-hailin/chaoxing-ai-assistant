    // 模型配置读取、能力展示与设置值回显。
    const THINKING_PROTOCOL_LABELS={auto:'自动识别',openai:'OpenAI reasoning_effort',deepseek:'DeepSeek thinking',qwen:'通义 enable_thinking',kimi:'Kimi reasoning_effort',glm:'GLM thinking',openrouter:'OpenRouter reasoning',volcengine:'火山方舟 thinking',tokenhub:'腾讯 TokenHub thinking',none:'不发送'};
    const SEARCH_PROTOCOL_LABELS={none:'不发送',deepseek:'DeepSeek 原生检索',qwen:'通义 enable_search',glm:'GLM web_search','openrouter':'OpenRouter web 插件',xai:'xAI search_parameters','custom-json':'自定义 JSON',external:'外部搜索 API'};
    const AUDIO_FORMAT_LABELS={chat:'Chat Completions（input_audio）',transcriptions:'音频转写（/audio/transcriptions）'};
    const AUDIO_AUTH_LABELS={bearer:'Bearer', 'api-key':'api-key 请求头'};
    const AUDIO_LANGUAGE_LABELS={auto:'自动识别',en:'英文',zh:'中文'};
    function renderProtocolOptions(select,options,labels,doc) {
        select.replaceChildren();
        for(const value of options) {
            const option=doc.createElement('option');
            option.value=value;option.textContent=labels[value] || value;select.append(option);
        }
    }
    function audioDirectTarget(cfg) {
        return JSON.stringify([cfg.provider,cfg.baseURL,cfg.model]);
    }
    function readModelConfiguration() {
        const cfg=readProviderConfiguration();
        return {...cfg,videoInfoEnabled:get(KEY_AUTO_CONTEXT,true)!==false,analysisConcurrency:analysisConcurrency(get(KEY_ANALYSIS_CONCURRENCY,3)),
            streamOutput:get(KEY_STREAM_OUTPUT,false)===true,allowIncompleteOptions:get(KEY_ALLOW_INCOMPLETE_OPTIONS,false)===true,
            forceBestOption:get(KEY_FORCE_BEST_OPTION,false)===true,requestTimeout:Math.round(configuredRequestTimeout(180000)/1000),
            externalSearch:readExternalSearchConfiguration(),audioTranscription:readAudioTranscriptionConfiguration(),
            audioDirect:cfg.configured && get(KEY_AUDIO_DIRECT_TARGET,'')===audioDirectTarget(cfg)};
    }
    function refreshModelCapabilities(shadow, busy = false) {
        const cfg = readModelConfiguration();
        const caps = providerModelCapabilities(cfg.provider, cfg.model);
        const busyReason = '任务运行中，请结束后再修改模型设置';
        shadow.getElementById('thinking').checked = cfg.thinking;
        setAssistantControlDisabled(shadow.getElementById('thinking'),busy || !caps.thinking || caps.thinkingRequired,busy ? busyReason : caps.thinkingRequired ? '当前模型始终开启深度思考' : '当前平台未配置思考参数，请选择参数格式');
        setAssistantControlDisabled(shadow.getElementById('effort'),busy || !caps.effort || !cfg.thinking,busy ? busyReason : !caps.effort ? '当前协议不支持调整推理强度' : '请先开启深度思考');
        shadow.getElementById('search').checked = cfg.search;
        const externalSelected=caps.searchProtocol==='external';
        // 检索参数为“不发送”但外部搜索已就绪时也允许勾选，勾选后自动切换到外部搜索。
        const externalFallback=cfg.externalSearch.ready && caps.searchProtocol==='none';
        const searchAvailable=caps.search || externalFallback;
        setAssistantControlDisabled(shadow.getElementById('search'),busy || !searchAvailable,busy ? busyReason
            : externalSelected ? '请先在“外部搜索”中完成搜索配置' : '当前平台未配置内置网络检索参数');
        const externalStatus=shadow.getElementById('external-search-status');
        if(externalStatus) {
            const external=cfg.externalSearch;
            const externalState=external.credentialNeedsApproval?'请为当前 HTTPS 地址重新输入并保存 Key'
                :!external.ready?'配置不完整：请填写地址和所需的 Key 后保存'
                :externalFallback?'已配置：勾选“网络检索”即可使用'
                :!externalSelected?'已配置：检索参数未选“外部搜索 API”'
                :!cfg.search?'已配置：未勾选“网络检索”':'已启用';
            externalStatus.textContent=`${external.providerName} · ${externalState}`;
        }
        const tested=caps.imageEvidence==='image-test';
        const direct=panelView?.audioSettings.getElementById('audio-direct');
        if(direct) {
            direct.checked=cfg.audioDirect;
            setAssistantControlDisabled(direct,busy || !cfg.configured,busy?busyReason:'请先保存当前聊天模型配置');
        }
        const label = tested ? '视觉（已通过图片识别测试）' : editableModelEndpoint(cfg.provider) ? (cfg.images ? '视觉（自定义声明）' : '文本（自定义声明）')
            : caps.known ? (cfg.images ? '视觉：可分析题干和选项中的图片' : '文本：图片题将保留待核对') : '图片能力未确认：图片题将保留待核对';
        shadow.getElementById('auto-context').checked = cfg.videoInfoEnabled;
        setAssistantControlDisabled(shadow.getElementById('info-model'),busy || !cfg.videoInfoEnabled || editableModelEndpoint(cfg.provider),busy ? busyReason : !cfg.videoInfoEnabled ? '请先开启自动识别信息' : '自定义接口沿用当前模型');
        setAssistantControlDisabled(shadow.getElementById('info-interval'),busy || !cfg.videoInfoEnabled,busy ? busyReason : '请先开启自动识别信息');
        const notes=[];
        if(caps.thinkingProtocol && caps.thinkingProtocol!=='none')notes.push(`思考：${THINKING_PROTOCOL_LABELS[caps.thinkingProtocol] || caps.thinkingProtocol}`);
        if(externalSelected||externalFallback)notes.push('外部搜索会向所选服务发送题干和选项文字');
        else if(caps.searchProtocol && caps.searchProtocol!=='none')notes.push(`检索：${SEARCH_PROTOCOL_LABELS[caps.searchProtocol] || caps.searchProtocol}`);
        shadow.getElementById('model-capability').textContent = label + (caps.thinkingRequired ? '；此模型始终开启深度思考' : '') + (notes.length ? '。'+notes.join('；') : '') + '。';
        refreshBrandedModelPickers(shadow);
    }
    function renderModelSettings(ctl, fetchedModels) {
        if (!panelView) return;
        const shadow = panelView.shadow;let cfg = readModelConfiguration();
        refreshCredentialEditor(cfg);
        if(fetchedModels){rememberProviderModelList(cfg,fetchedModels);cfg=readModelConfiguration();}
        const provider = getModelProvider(cfg.provider);
        const el = id => shadow.getElementById(id) || panelView.audioSettings.getElementById(id), doc = panelView.host.ownerDocument;
        el('provider').value = cfg.provider;
        el('api-key-status').textContent = cfg.credentialNeedsApproval ? '自定义接口地址尚未授权，请重新输入并保存 API Key' : cfg.key ? `${provider.name} Key 已保存` : `${provider.name} 尚未配置 API Key`;
        const editable=editableModelEndpoint(cfg.provider),local=cfg.provider==='local';
        el('preset-model-block').hidden = editable;
        el('custom-model-block').hidden = !editable;
        el('custom-endpoint-note').hidden=local;
        el('local-endpoint-note').hidden=!local;
        el('custom-base').placeholder=local?'http://127.0.0.1:15722/v1':'https://example.com/v1';
        el('custom-base').value = editable ? readProviderSetting(cfg.provider,'baseURL','') : '';
        el('custom-model').value = editable ? cfg.model : '';
        el('custom-images').checked = editable && Boolean(readProviderSetting(cfg.provider,'images',false));
        const modelRow=local?el('custom-model').parentElement:el('preset-model-block').firstElementChild;
        if(el('models').parentElement!==modelRow)modelRow.append(el('models'));
        const available=currentProviderModelList(cfg),models=available || [];
        el('local-model-options').replaceChildren();
        if(local)el('custom-model').setAttribute('list','local-model-options');
        else el('custom-model').removeAttribute('list');
        el('model').replaceChildren();
        const placeholder=doc.createElement('option');placeholder.value=available?'':cfg.model;placeholder.disabled=true;
        placeholder.dataset.disabledReason=available?'请选择列表中的模型':'请先点击“获取模型”加载可选列表';
        placeholder.textContent=available?'请选择模型':cfg.model?modelOptionLabel(cfg.provider,cfg.model)+'（已保存，待获取列表校验）':'请先获取模型列表';
        el('model').append(placeholder);
        for (const model of models) {
            const option = doc.createElement('option'); option.value = model.id;
            if(local){option.label=model.name;el('local-model-options').append(option);continue;}
            option.textContent = modelOptionLabel(cfg.provider, model.id, model.name); el('model').append(option);
        }
        el('model').value = cfg.model;
        const visionModels = editable || !available ? (cfg.images && cfg.model ? [{id:cfg.model,name:cfg.model}] : []) : models.filter(item=>providerModelCapabilities(cfg.provider,item.id).images);
        el('info-model').replaceChildren();
        for (const model of visionModels) { const option=doc.createElement('option');option.value=model.id;option.textContent=model.name;el('info-model').append(option); }
        if (!visionModels.length) { const option=doc.createElement('option');option.value='';option.textContent='当前接口未确认图片能力';el('info-model').append(option); }
        el('info-model').value=cfg.infoModel;
        el('info-interval').value=cfg.videoInfoIntervalSeconds;
        el('effort').value = cfg.effort;
        el('stream-output').checked = cfg.streamOutput;
        el('allow-incomplete-options').checked = cfg.allowIncompleteOptions;
        el('force-best-option').checked = cfg.forceBestOption;
        el('request-timeout').value = cfg.requestTimeout;
        const thinkingOptions=providerProtocolOptions(cfg.provider,'thinking');
        const savedThinking=readProviderSetting(cfg.provider,'thinkingProtocol',defaultThinkingProtocol(cfg.provider));
        renderProtocolOptions(el('thinking-protocol'),thinkingOptions,THINKING_PROTOCOL_LABELS,doc);
        el('thinking-protocol').value=thinkingOptions.includes(savedThinking)?savedThinking:defaultThinkingProtocol(cfg.provider);
        const searchOptions=providerProtocolOptions(cfg.provider,'search');
        const savedSearch=readProviderSetting(cfg.provider,'searchProtocol',defaultSearchProtocol(cfg.provider));
        renderProtocolOptions(el('search-protocol'),searchOptions,SEARCH_PROTOCOL_LABELS,doc);
        el('search-protocol').value=searchOptions.length&&searchOptions.includes(savedSearch)?savedSearch:searchOptions[0]||'none';
        el('search-protocol-row').hidden=!searchOptions.length;
        el('search-params-row').hidden=el('search-protocol').value!=='custom-json';
        el('search-params').value=readProviderSetting(cfg.provider,'searchParams','');
        const external=cfg.externalSearch;
        renderProtocolOptions(el('external-search-provider'),EXTERNAL_SEARCH_PROVIDERS.map(item=>item.id),Object.fromEntries(EXTERNAL_SEARCH_PROVIDERS.map(item=>[item.id,item.name])),doc);
        el('external-search-provider').value=external.provider;
        el('external-search-url').value=external.url;
        el('external-search-url').placeholder=(EXTERNAL_SEARCH_PROVIDERS.find(item=>item.id===external.provider)||{}).baseURL || 'https://your-searxng.example.com';
        el('external-search-key').value='';
        el('external-search-key').placeholder=external.credentialNeedsApproval?'请为当前地址重新输入 Key'
            :external.keySaved?'Key 已保存，输入新 Key 可替换':'输入 API Key（SearXNG 可留空）';
        el('external-search-count').value=external.count;
        el('external-search-continue').checked=external.failure==='continue';
        const audio=cfg.audioTranscription;
        renderProtocolOptions(el('asr-format'),['chat','transcriptions'],AUDIO_FORMAT_LABELS,doc);
        el('asr-format').value=audio.format;
        el('asr-base').value=audio.baseURL;
        el('asr-model').value=audio.model;
        el('asr-key').value='';
        el('asr-key').placeholder=audio.key?'Key 已保存，输入新 Key 可替换':'输入识别服务 API Key（无需鉴权可留空）';
        renderProtocolOptions(el('asr-auth'),['bearer','api-key'],AUDIO_AUTH_LABELS,doc);
        el('asr-auth').value=audio.auth;
        renderProtocolOptions(el('asr-language'),['auto','en','zh'],AUDIO_LANGUAGE_LABELS,doc);
        el('asr-language').value=audio.language;
        const asrStatus=el('asr-status');
        if(asrStatus)asrStatus.textContent=audio.ready?`已配置：${AUDIO_FORMAT_LABELS[audio.format]}${audio.key?'':'（未设置 Key）'}`
            :audio.baseURL||audio.model?'请核对接口地址和模型，重新输入所需的 Key 后保存':'未配置：听力题将跳过或尝试音频直传';
        el('analysis-concurrency').value = cfg.analysisConcurrency;
        refreshModelCapabilities(shadow, ctl.state.busy || courseRunActive());
    }
