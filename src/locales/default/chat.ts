export default {
  ModelSwitch: {
    title: '模型',
  },
  active: '活跃',
  agentDefaultMessage:
    '你好，我是 **{{name}}**，你可以立即与我开始对话，也可以前往 [助手设置]({{url}}) 完善我的信息。',
  agentDefaultMessageWithSystemRole: '你好，我是 **{{name}}**，有什么我可以帮忙的吗？',
  agentDefaultMessageWithoutEdit: '你好，我是 **{{name}}**，有什么我可以帮忙的吗？',
  agents: '助手',
  artifact: {
    drawing: '绘制中',
    generating: '生成中',
    inThread: '子话题中无法查看，请切换到主对话区打开',
    thinking: '思考中',
    thought: '思考过程',
    unknownTitle: '未命名作品',
    viewInPortal: '在工作区打开',
  },
  availableAgents: '可用助手',
  backToBottom: '跳转至当前',
  chatList: {
    longMessageDetail: '查看详情',
    pasted: '已粘贴',
    pastedAria: '查看粘贴的全文',
  },
  clearCurrentMessages: '清空当前会话消息',
  confirmClearCurrentMessages: '即将清空当前会话消息，清空后将无法找回，请确认你的操作',
  confirmRemoveChatGroupItemAlert: '即将删除该 Agent 团队，团队成员不受影响，请确认你的操作',
  confirmRemoveGroupItemAlert: '即将删除该分组，删除后该分组的助手将移动到默认列表，请确认你的操作',
  confirmRemoveGroupSuccess: 'Agent 团队删除成功',
  confirmRemoveSessionItemAlert: '即将删除该助手，删除后该将无法找回，请确认你的操作',
  confirmRemoveSessionSuccess: '助手删除成功',
  contextExport: {
    allocation: '预估上下文分配',
    cancelCapture: '取消捕获',
    captureNext: '捕获下一次请求',
    capturing: '正在捕获',
    continuation: {
      initial: '初始',
      tool: '工具续接',
    },
    copyLayer: '复制当前层',
    copySuccess: '已复制当前上下文层',
    downloadBatch: '下载完整 JSON',
    engineeredContext: '工程化上下文',
    exportNext: '导出下一次请求',
    knowledgeBaseSummary: '知识库检索摘要',
    noRequests: '本次捕获没有记录到模型请求',
    partialWarning: '部分请求未到达提供商调度边界，导出内容可能不完整。',
    providerBoundary: '此处展示发送给 SDK 的语义请求对象；认证与 SDK 序列化在此之后进行。',
    providerRequest: '提供商请求',
    purpose: {
      assistant: '助手',
      member: '群组成员',
      supervisor: '群组主持',
    },
    request: '模型请求',
    requestOption: '#{{index}} · {{purpose}} · {{continuation}} · {{model}}',
    status: {
      capturing: '捕获中',
      complete: '完整',
      error: '错误',
      partial: '部分',
    },
    title: '上下文导出',
    unknownModel: '未知模型',
    viewCaptured: '查看已捕获上下文',
  },
  defaultAgent: '自定义助手',
  defaultGroupChat: 'Agent 团队',
  defaultList: '默认列表',
  defaultSession: '自定义助手',
  dm: {
    placeholder: '你与 {{agentTitle}} 的私信将显示在这里。',
    tooltip: '发私信',
    visibleTo: '仅 {{target}} 可见',
    you: '你',
  },
  duplicateSession: {
    loading: '复制中...',
    success: '复制成功',
    title: '{{title}} 副本',
  },
  duplicateTitle: '{{title}} 副本',
  emptyAgent: '暂无助手',
  extendParams: {
    deepSeekReasoning: {
      desc: '开启后 DeepSeek V4 会先进行内部链式思考再输出；关闭可更快、更省 Token。',
      title: '开启深度思考（DeepSeek）',
    },
    deepSeekReasoningEffort: {
      desc: '使用最大推理强度（max effort）处理复杂问题；会增加响应延迟与 Token 消耗。',
      title: '最大推理强度',
    },
    disableContextCaching: {
      desc: '单条对话生成成本最高可降低 90%，响应速度提升 4 倍（<1>了解更多</1>）。开启后将自动禁用历史消息数限制',
      title: '开启上下文缓存',
    },
    enableReasoning: {
      desc: '基于 Claude Thinking 机制限制（<1>了解更多</1>），开启后将自动禁用历史消息数限制',
      title: '开启深度思考',
    },
    kimiReasoning: {
      desc: '开启后 Kimi K2.5 / K2.6 会先进行内部链式思考再输出；关闭可更快、更省 Token。需使用对应模型 ID。',
      title: '开启深度思考（Kimi）',
    },
    mimoReasoning: {
      desc: '开启后 MiMo V2.6 与 V2.5 会先进行内部链式思考再输出；关闭可更快、更省 Token。官方接口默认开启思考，ChatHub 关闭时会显式发送 thinking.type=disabled。',
      title: '开启深度思考（MiMo）',
    },
    minimaxReasoningSplit: {
      desc: '开启时（默认）：思考过程通过 reasoning_details 与正文分离（MiniMax OpenAI 兼容 API 的 reasoning_split）。关闭后行为以 MiniMax 服务端为准；多轮工具调用时仍建议保留完整 assistant 消息。',
      title: '分离思考与回复（reasoning_split）',
    },
    moonshotPreservedReasoning: {
      desc: '仅 kimi-k2.6：在多轮对话中保留历史轮的 reasoning_content（Preserved Thinking），需与深度思考同时开启；会增加上下文长度与费用。',
      title: '保留历史思考（K2.6）',
    },
    reasoningBudgetToken: {
      adaptive: '自适应深度思考',
      adaptiveHint: '思考预算随任务难度由模型自动调节。',
      adaptiveOnlyHint: '该模型仅支持自适应思考模式。',
      fixedBudgetHint: '设置 1k–64k 的固定思考 Token 上限。',
      title: '思考消耗 Token',
    },
    reasoningEffort: {
      descAnthropic:
        '在自适应思考开启且使用 adaptive 模式时，对应 Claude API 的 output_config.effort（低 / 中 / 高）。',
      title: '推理强度',
    },
    stepfunReasoningEffort: {
      title: '推理强度（Step）',
    },
    textVerbosity: {
      title: '输出文本详细程度',
    },
    thinking: {
      title: '深度思考开关',
    },
    title: '模型扩展功能',
    urlContext: {
      desc: '开启后将自动解析网页链接，以获取实际网页上下文内容',
      title: '提取网页链接内容',
    },
    xaiReasoningEffort: {
      desc: 'Grok 4.6：low / medium / high / xhigh（无法关闭思考）。Grok 4.5：low / medium / high。Grok 4.3：none / low / medium / high。',
      title: '推理强度（Grok）',
    },
    zhipuPreservedThinking: {
      desc: '保留历史轮的 reasoning_content（Preserved Thinking，clear_thinking=false）以提升多轮推理质量。需与深度思考同时开启；会增加上下文长度与费用。',
      title: '保留历史思考（GLM）',
    },
    zhipuReasoning: {
      desc: '开启后 GLM-5.x / 4.5+ 会先进行内部链式思考再输出；关闭可更快、更省 Token。',
      title: '开启深度思考（GLM）',
    },
    zhipuReasoningEffort: {
      desc: '仅 GLM-5.2 支持 Skip。max=深度思考（默认），high=增强思考，skip=跳过思考（映射到 API 的 none）。仅在思考开启时生效。',
      desc53:
        'GLM-5.3 / GLM-5.3-Flash 无法关闭思考。low=轻度，high=增强，max=深度（默认）。其他值会被接口拒绝。',
      high: 'High',
      low: 'Low',
      max: 'Max',
      skip: 'Skip',
      title: '推理强度（reasoning_effort）',
    },
  },
  group: {
    desc: '与多个 AI 助手在共享的对话空间中协作。',
    memberTooltip: '群内有 {{count}} 个成员',
    orchestratorThinking: '主持人正在思考中...',
    removeMember: '移除成员',
    title: '群组',
  },
  groupDescription: '团队描述',

  groupSidebar: {
    members: {
      addMember: '添加成员',
      memberSettings: '成员设置',
      orchestrator: '主持人',
      orchestratorThinking: '主持人正在思考中...',
      removeMember: '移除成员',
      stopOrchestrator: '停止思考',
      triggerOrchestrator: '开始群聊',
    },
    tabs: {
      host: '主持人',
      members: '成员',
      role: '设定',
    },
  },

  groupWizard: {
    chooseMembers: '选择现有助手...',
    createGroup: '创建团队',
    existingMembers: '已有 Agent',
    groupMembers: '这些助手也将被添加到您的列表中',
    host: {
      description: '使团队自主运行',
      title: '启用主持人',
      tooltip: '如果禁用团队主持人，您需要手动@提及成员才能让他们回复',
    },
    memberCount: '{{count}} 个成员',
    noMatchingTemplates: '没有匹配的模板',
    noSelectedTemplates: '没有选择模板',
    noTemplateMembers: '模板中没有成员',
    noTemplates: '没有可用的模板',
    searchTemplates: '搜索模板...',
    title: '创建 Agent 团队',
    useTemplate: '使用模板',
  },

  hideForYou: '私信内容已经隐藏，请在设置中开启【显示私信内容】以查看',

  history: {
    title: '助手将只记住最后{{count}}条消息',
  },

  historyRange: '历史范围',

  historySummary: '历史消息总结',

  inactive: '不活跃',

  inbox: {
    desc: '开启大脑集群，激发思维火花。你的智能助理，在这里与你交流一切',
    title: '随便聊聊',
  },

  input: {
    addAi: '添加一条 AI 消息',
    addUser: '添加一条用户消息',
    disclaimer: 'AI 也可能会犯错，请检查重要信息',
    errorMsg: '消息发送失败，请检查网络后重试: {{errorMsg}}',
    more: '更多',
    queue: {
      add: '排队',
      addHint: '当前回复结束后发送',
      attachments: '附件 {{count}} 个',
      changed: '队列已更改，请确认最新内容后重试。',
      editHint: '编辑期间暂停发送这条消息',
      failed: '无法更新队列，请检查队列后重试。',
      interrupt: '停止当前回复并立即发送这条消息',
      paused: '队列已暂停（{{count}}）',
      sendNow: '立即发送',
      title: '待发送（{{count}}）',
      unavailable: '当前模型或工具需要在浏览器中运行，暂时无法排队。',
    },
    send: '发送',
    sendWithCmdEnter: '按 <key/> 键发送',
    sendWithEnter: '按 <key/> 键发送',
    stop: '停止',
    warp: '换行',
    warpWithKey: '按 <key/> 键换行',
  },

  intentUnderstanding: {
    title: '正在理解并分析您的意图...',
  },
  planningNextStep: {
    slow: '仍在处理',
    title: '正在规划下一步',
    toolCap: '已达工具轮次上限',
  },
  // Group chat related translations
  inviteMembers: '邀请成员',
  knowledgeBase: {
    all: '所有内容',
    allFiles: '所有文件',
    allKnowledgeBases: '所有知识库',
    disabled:
      '当前部署模式不支持知识库对话，如需使用，请切换到服务端数据库部署或使用 {{cloud}} 服务',
    library: {
      action: {
        add: '添加',
        detail: '详情',
        remove: '移除',
      },
      title: '文件/知识库',
    },
    relativeFilesOrKnowledgeBases: '关联文件/知识库',
    title: '知识库',
    uploadGuide: '选择本话题可访问的笔记本，并设置是否自动检索。',
    viewMore: '查看更多',
  },

  memberSelection: {
    addMember: '添加成员',
    allMembers: '全体成员',
    createGroup: '创建 Agent 团队',
    noAvailableAgents: '没有可邀请的 Agent',
    noSelectedAgents: '还未选择 Agent',
    searchAgents: '搜索 Agent...',
    setInitialMembers: '选择团队成员',
  },

  members: 'Members',

  memoryCompaction: {
    compactNow: '立即压缩上下文',
    compacting: '正在压缩…',
    debug: {
      approxTokensAfter: '估算 Token（压缩后）',
      approxTokensBefore: '估算 Token（压缩前）',
      cursor: '已压缩至消息',
      messageCount: '参与总结的消息条数',
      model: '模型',
      off: '隐藏调试',
      on: '显示调试',
      rawResponse: '压缩结果文本',
      reason: '结果原因',
      status: '结果',
      title: '上下文压缩调试',
      trigger: '触发方式',
      watermarks: '触发 / 目标水位',
    },
    result: {
      compacted: '上下文已压缩',
      enqueued: '正在后台压缩上下文',
      failed: '上下文压缩失败，原摘要未更改',
      ineligible: '当前对话不支持上下文压缩',
      not_needed: '当前没有可压缩的已完成对话',
      target_unreachable: '已压缩可用历史，但受保护的最新内容仍高于目标水位',
    },
    trigger: {
      manual: '手动',
      message_count: '消息条数阈值',
      scheduled: '定时',
      token_threshold: '预估上下文占用',
    },
    viewer: {
      copy: '复制',
      copySuccess: '已复制',
      empty: '该话题暂无压缩摘要',
      export: '导出 Markdown',
      open: '查看话题摘要',
      title: '话题压缩摘要',
    },
    waitForReply: '请等待回复结束后再压缩上下文。',
  },

  mention: {
    title: '提及成员',
  },
  messageAction: {
    delAndRegenerate: '删除并重新生成',
    deleteDisabledByThreads: '存在子话题，不能删除',
    regenerate: '重新生成',
  },

  messages: {
    dm: {
      sentTo: '仅对{{name}}可见',
      title: '私信',
    },
    modelCard: {
      credit: '积分',
      creditPricing: '定价',
      creditTooltip:
        '为便于计数，我们将 1$ 折算为 1M 积分，例如 $3/M tokens 即可折算为 3积分/token',
      pricing: {
        inputCachedTokens: '缓存输入 {{amount}}/积分 · ${{amount}}/M',
        inputCharts: '${{amount}}/M 字符',
        inputMinutes: '${{amount}}/分钟',
        inputTokens: '输入 {{amount}}/积分 · ${{amount}}/M',
        outputTokens: '输出 {{amount}}/积分 · ${{amount}}/M',
        writeCacheInputTokens: '缓存输入写入 {{amount}}/积分 · ${{amount}}/M',
      },
    },
    tokenDetails: {
      average: '平均单价',
      input: '输入',
      inputAudio: '音频输入',
      inputCached: '输入缓存',
      inputCitation: '引用输入',
      inputText: '文本输入',
      inputTitle: '输入明细',
      inputUncached: '输入未缓存',
      inputWriteCached: '输入缓存写入',
      output: '输出',
      outputAudio: '音频输出',
      outputImage: '图像输出',
      outputText: '文本输出',
      outputTitle: '输出明细',
      reasoning: '深度思考',
      speed: {
        duration: {
          title: '生成耗时',
          tooltip: '从首个 Token 到最后一个 Token 的模型生成时间。',
        },
        latency: {
          title: '总耗时',
          tooltip: '从发送/开始到最后一个 Token 的端到端时间。',
        },
        tps: {
          title: 'TPS',
          tooltip:
            'Tokens Per Second，TPS。指AI生成内容的平均速度（Token/秒），在接收到首个 Token 后开始计算。',
        },
        ttft: {
          title: 'TTFT',
          tooltip: 'Time To First Token，TTFT。指从您发送消息到客户端接收到首个 Token 的时间间隔。',
        },
      },
      title: '生成明细',
      total: '总计消耗',
    },
  },

  minimap: {
    jumpToMessage: '跳转至第 {{index}} 个问题',
    nextMessage: '下一个问题',
    previousMessage: '上一个问题',
    questions: '我的问题',
  },

  newAgent: '新建助手',

  newGroupChat: '新建 Agent 团队',

  noAgentsYet: '此 Agent 团队还没有成员。点击 + 按钮邀请助手。',

  noAvailableAgents: '没有可邀请的成员',

  noMatchingAgents: '没有匹配的成员',

  noMembersYet: '此群组还没有成员。点击 + 按钮邀请助手。',

  noSelectedAgents: '还未选择成员',

  owner: '群主',

  pin: '置顶',

  pinOff: '取消置顶',
  rag: {
    referenceChunks: '引用源',
    userQuery: {
      actions: {
        delete: '删除 Query 重写',
        regenerate: '重新生成 Query',
      },
    },
  },
  regenerate: '重新生成',
  roleAndArchive: '角色与记录',
  search: {
    grounding: {
      searchQueries: '搜索关键词',
      title: '已搜索到 {{count}} 个结果',
    },
    mode: {
      auto: {
        desc: '根据对话内容智能判断是否需要搜索',
        title: '智能联网',
      },
      off: {
        desc: '仅使用模型的基础知识，不进行网络搜索',
        title: '关闭联网',
      },
      on: {
        desc: '持续进行网络搜索，获取最新信息',
        title: '始终联网',
      },
      useModelBuiltin: '使用模型内置搜索引擎',
    },
    searchModel: {
      desc: '当前模型不支持函数调用，因此需要搭配支持函数调用的模型才能联网搜索',
      title: '搜索辅助模型',
    },
    title: '联网搜索',
  },
  searchAgentPlaceholder: '搜索助手...',
  searchAgents: '搜索助手...',
  selectedAgents: '已选助手',
  sendPlaceholder: '输入聊天内容...',
  sessionBootstrapFailure: {
    accountDescription: '当前登录账户尚未准备完成。为保护账户数据，请重新登录。',
    description: '加载当前账户的助手失败，请检查网络连接后重试。你仍可使用 Just Chat。',
    ownerMismatchDescription:
      '当前登录会话与返回的账户不一致。为保护账户数据，请重新登录。你仍可使用 Just Chat。',
    retry: '重试',
    signInAgain: '重新登录',
    title: '无法加载助手',
  },
  sessionGroup: {
    config: '分组管理',
    confirmRemoveGroupAlert: '即将删除该分组，删除后该分组的助手将移动到默认列表，请确认你的操作',
    createAgentSuccess: '助手创建成功',
    createGroup: '添加新分组',
    createGroupFailed: '群聊创建失败',
    createGroupSuccess: '群聊创建成功',
    createSuccess: '分组创建成功',
    creatingAgent: '助手创建中...',
    inputPlaceholder: '请输入分组名称...',
    moveGroup: '移动到分组',
    newGroup: '新分组',
    rename: '重命名分组',
    renameSuccess: '重命名成功',
    sortSuccess: '重新排序成功',
    sorting: '分组排序更新中...',
    tooLong: '分组名称长度需在 1-20 之内',
  },
  shareModal: {
    copy: '复制',
    download: '下载截图',
    downloadError: '下载失败',
    downloadFile: '下载文件',
    downloadPdf: '下载 PDF',
    downloadSuccess: '下载成功',
    exportPdf: '导出为 PDF',
    exportTitle: '默认标题',
    generatePdf: '生成 PDF',
    generatingPdf: '正在生成 PDF...',
    imageType: '图片格式',
    includeTool: '包含插件消息',
    includeUser: '包含用户消息',
    loadingPdf: '加载 PDF...',
    noPdfData: '暂无 PDF 数据',
    pdf: 'PDF',
    pdfErrorDescription: '生成 PDF 时出现错误，请重试',
    pdfGenerationError: 'PDF 生成失败',
    pdfReady: 'PDF 已准备就绪',
    regeneratePdf: '重新生成 PDF',
    screenshot: '截图',
    settings: '导出设置',
    text: '文本',
    withBackground: '包含背景图片',
    withFooter: '包含页脚',
    withPluginInfo: '包含插件信息',
    withRole: '包含消息角色',
    withSystemRole: '包含助手角色设定',
  },
  stt: {
    action: '语音输入',
    loading: '识别中...',
    prettifying: '润色中...',
  },
  supervisor: {
    todoList: {
      allComplete: '所有任务已完成',
      title: '任务已完成',
    },
  },
  thread: {
    divider: '子话题',
    threadMessageCount: '{{messageCount}} 条消息',
    title: '子话题',
  },
  toggleWideScreen: {
    off: '关闭宽屏模式',
    on: '开启宽屏模式',
  },
  tokenDetails: {
    assistantMemory: '助手记忆',
    cacheCached: '已缓存',
    cacheCaption:
      '来自本话题最近一次上报了缓存字段的回复。之后若有回复没有缓存数据，不会替换这里的数字。不是上方的下次请求估算。',
    cacheEmpty: '尚无提供方缓存数据',
    cacheHitRate: '{{percent}}% 命中',
    cacheRatio: '{{cached}} / {{input}}',
    cacheSource: '来自 {{model}}',
    cacheStatusNoHit: '尚未命中',
    cacheStatusReported: '提供方已上报',
    cacheStatusWorking: '已命中',
    cacheTitle: '最近上报的缓存',
    cacheUncached: '未缓存',
    chatInstruction: '聊天指令',
    chats: '会话消息',
    groupOrchestration: '群组编排',
    historySummary: '历史总结',
    historyWindow: {
      compactionStatus: '最近压缩',
      excludedByCursor: '已由总结覆盖',
      excludedByHistoryCount: '超出历史窗口',
      expandedLimit: '大上下文已扩至 {{count}}',
      includedOfTopic: '下次请求消息 {{included}} / {{topic}}',
      limit: '历史条数上限 {{count}}',
      title: '历史窗口',
      topicChats: '话题会话估算',
      warnUncovered: '有较早轮次不会进入下次请求，且当前总结尚未覆盖这些轮次。',
    },
    knowledgeBase: '知识库',
    rest: '剩余可用',
    roleSettings: '角色设定',
    supervisor: '群组主持',
    title: '下次请求估算',
    tools: '插件设定',
    total: '总共可用',
    used: '总计使用',
  },
  tokenTag: {
    overload: '超过限制',
    popoverTitle: '上下文使用与压缩',
    remained: '剩余',
    used: '使用',
  },
  topic: {
    checkOpenNewTopic: '是否开启新话题?',
    checkSaveCurrentMessages: '是否保存当前会话为话题?',
    openNewTopic: '开启新话题',
    saveCurrentMessages: '将当前会话保存为话题',
  },
  translate: {
    action: '翻译',
    clear: '删除翻译',
  },
  tts: {
    action: '语音朗读',
    clear: '删除语音',
  },
  untitledAgent: '未命名助手',
  updateAgent: '更新助理信息',
  upload: {
    action: {
      clipboardImage: '粘贴剪贴板图片',
      fileUpload: '上传文件',
      folderUpload: '上传文件夹',
      imageDisabled: '当前模型不支持视觉识别，请切换模型后使用',
      imageUpload: '上传图片',
      tooltip: '上传',
    },
    clipboardEmpty: '剪贴板中没有图片',
    preview: {
      prepareTasks: '准备分块...',
      status: {
        pending: '准备上传...',
        processing: '文件处理中...',
      },
    },
    validation: {
      videoSizeExceeded: '视频文件大小不能超过 20MB，当前文件大小为 {{actualSize}}',
    },
    visionNotSupported: '当前模型不支持视觉识别，请切换模型后使用',
  },
  you: '你',
  zenMode: '专注模式',
};
