export default {
  about: {
    title: '关于',
  },
  agentTab: {
    chat: '聊天偏好',
    memory: '记忆',
    meta: '助手信息',
    modal: '模型设置',
    opening: '开场设置',
    plugin: '插件设置',
    prompt: '角色设定',
    tts: '语音服务',
  },
  analytics: {
    telemetry: {
      desc: '通过选择发送遥测数据，你可以帮助我们改善 {{appName}} 整体用户体验',
      title: '发送匿名使用数据',
    },
    title: '数据统计',
  },
  bootstrapFailure: {
    accountDescription: '当前登录账户尚未准备完成。为保护账户数据，请重新登录。',
    description: '加载当前账户设置失败，请检查网络连接后重试。',
    ownerMismatchDescription: '当前登录会话与返回的账户不一致。为保护账户数据，请重新登录。',
    retry: '重试',
    signInAgain: '重新登录',
    title: '无法加载设置',
  },
  chatInstruction: {
    desc: '此顶层指令会应用于所有面向用户的普通助手和群聊成员，以及每个默认话题、其他话题和子话题。不会应用于群聊主持人或内部自动化任务。',
    placeholder: '描述你希望 ChatHub 助手遵循的行为……',
    title: '聊天指令',
  },
  danger: {
    clear: {
      action: '清除话题',
      confirm: '清除所有话题和消息？',
      confirmDesc:
        '此操作将永久删除默认话题中的所有消息，以及普通助手和群聊中的所有命名话题及其消息。空的默认话题、助手、角色设定、会话、群组定义、文件、插件和其他配置将保留。',
      desc: '删除默认话题中的所有消息，以及普通助手和群聊中的所有命名话题及其消息。助手、角色设定、会话、群组、文件、插件和其他配置将保留。',
      success: '已清除所有话题和消息',
      title: '清除所有话题',
    },
    reset: {
      action: '立即重置',
      confirm: '确认重置所有设置？',
      currentVersion: '当前版本',
      desc: '重置所有设置，使用默认值',
      success: '已重置所有设置',
      title: '重置所有设置',
    },
  },
  groupTab: {
    chat: '聊天',
    members: '成员',
    meta: '基本信息',
  },
  header: {
    desc: '偏好与模型设置',
    global: '全局设置',
    group: '团队设置',
    groupDesc: '管理 Agent 团队与聊天偏好',
    session: '会话设置',
    sessionDesc: '角色设定与会话偏好',
    sessionWithName: '会话设置 · {{name}}',
    title: '设置',
  },
  hotkey: {
    conflicts: '与现有快捷键冲突',
    errors: {
      CONFLICT: '快捷键冲突：该快捷键已被其他功能占用',
      INVALID_FORMAT: '快捷键格式无效：请使用正确的格式（如 CommandOrControl+E）',
      INVALID_ID: '无效的快捷键ID',
      NO_MODIFIER: '快捷键必须包含修饰键（Ctrl、Alt、Shift等）',
      SYSTEM_OCCUPIED: '快捷键已被系统或其他应用程序占用',
      UNKNOWN: '更新失败：未知错误',
    },
    group: {
      conversation: '会话',
      desktop: '桌面端',
      essential: '基础',
    },
    invalidCombination: '快捷键需要至少包含一个修饰键 (Ctrl, Alt, Shift) 和一个常规键',
    record: '按下按键以录制快捷键',
    reset: '重置为默认快捷键',
    title: '快捷键',
    updateError: '快捷键更新失败：网络或系统错误',
    updateSuccess: '快捷键更新成功',
  },
  llm: {
    aesGcm: '您的秘钥与代理地址等将使用 <1>AES-GCM</1> 加密算法进行加密',
    apiKey: {
      desc: '请填写你的 {{name}} API Key',
      placeholder: '{{name}} API Key',
      title: 'API Key',
    },
    checker: {
      button: '检查',
      desc: '测试 Api Key 与代理地址是否正确填写',
      pass: '检查通过',
      title: '连通性检查',
    },
    customModelCards: {
      addNew: '创建并添加 {{id}} 模型',
      config: '配置模型',
      confirmDelete: '即将删除该自定义模型，删除后将不可恢复，请谨慎操作。',
      modelConfig: {
        azureDeployName: {
          extra: '在 Azure OpenAI 中实际请求的字段',
          placeholder: '请输入 Azure 中的模型部署名称',
          title: '模型部署名称',
        },
        displayName: {
          placeholder: '请输入模型的展示名称，例如 ChatGPT、GPT-4 等',
          title: '模型展示名称',
        },
        files: {
          extra: '当前文件上传实现仅为一种 Hack 方案，仅限自行尝试。完整文件上传能力请等待后续实现',
          title: '支持文件上传',
        },
        functionCall: {
          extra:
            '此配置将仅开启应用中的函数调用能力，是否支持函数调用完全取决于模型本身，请自行测试该模型的函数调用能力可用性',
          title: '支持函数调用',
        },
        id: {
          extra: '将作为模型标签进行展示',
          placeholder: '请输入模型id，例如 gpt-4-turbo-preview 或 claude-2.1',
          title: '模型 ID',
        },
        modalTitle: '自定义模型配置',
        tokens: {
          title: '最大 token 数',
        },
        vision: {
          extra:
            '此配置将仅开启应用中的图片上传配置，是否支持识别完全取决于模型本身，请自行测试该模型的视觉识别能力可用性',
          title: '支持视觉识别',
        },
      },
    },
    fetchOnClient: {
      desc: '客户端请求模式将从浏览器直接发起会话请求，可提升响应速度',
      title: '使用客户端请求模式',
    },
    fetcher: {
      clear: '清除获取的模型',
      fetch: '获取模型列表',
      fetching: '正在获取模型列表...',
      latestTime: '上次更新时间：{{time}}',
      noLatestTime: '暂未获取列表',
    },
    helpDoc: '配置教程',
    modelList: {
      desc: '选择在会话中展示的模型，选择的模型会在模型列表中展示',
      placeholder: '请从列表中选择模型',
      title: '模型列表',
      total: '共 {{count}} 个模型可用',
    },
    proxyUrl: {
      desc: '除默认地址外，必须包含 http(s)://',
      title: 'API 代理地址',
    },
    waitingForMore: '更多模型正在 <1>计划接入</1> 中，敬请期待',
  },
  mcpManagement: {
    add: '添加 MCP 插件',
    confirmUninstall: '确认卸载该 MCP 插件？',
    description: '管理和配置已安装的 MCP 插件，可以启用或禁用插件，查看其运行状态。',
    editBtn: '编辑',
    editPrompt: '请前往编辑页面查看详情。',
    empty: '暂无已安装的 MCP 插件',
    mcpRuntime: 'MCP 运行时',
    tools: {
      empty: '此 MCP 服务器未提供任何工具。',
      error: '获取工具列表失败。',
      inputSchema: '参数定义',
      loading: '正在发现工具...',
      noDescription: '暂无描述',
      retry: '重试',
      title: '已发现的工具',
    },
    uninstall: '卸载',
  },
  message: {
    success: '更新成功',
  },
  plugin: {
    addMCPPlugin: '添加 MCP 插件',
    addTooltip: '自定义插件',
    clearDeprecated: '移除无效插件',
    empty: '暂无已安装插件，欢迎前往 <1>插件商店</1> 探索',
    installStatus: {
      deprecated: '已卸载',
    },
    settings: {
      hint: '请根据描述填写以下配置',
      title: '{{id}} 插件配置',
      tooltip: '插件配置',
    },
    store: '插件商店',
  },
  ragProvider: {
    apiKey: 'API Key',
    apiKeyPlaceholder: '输入嵌入服务 API Key',
    apiKeySaved: '已安全保存；留空可继续使用',
    baseURL: 'API 地址',
    baseURLPlaceholder: '使用服务商默认地址',
    configured: '已配置',
    model: '嵌入模型',
    notConfigured: '未配置',
    overrideCleared: '已恢复环境变量配置',
    provider: '服务商',
    reindex: '重新索引所有笔记本',
    reindexDescription: '现有向量与当前嵌入配置不匹配。是否立即重新索引所有笔记本？',
    reindexStarted: '已为 {{count}} 个文档启动重新索引',
    reindexTitle: '重新索引知识库',
    retry: '重试',
    save: '保存',
    saved: 'RAG 服务商配置已保存',
    status: {
      environment: '正在使用服务器环境变量中的 RAG 配置。保存后将改用当前账户配置。',
      invalid: 'RAG 配置不完整。请修复服务器环境变量，或为当前账户保存完整配置。',
      none: 'RAG 检索不可用。请配置外部嵌入服务商。',
      user: '正在使用当前账户的加密 RAG 配置。',
    },
    test: '测试连接',
    testSuccess: '嵌入服务连接成功',
    title: 'RAG 服务商',
    useEnvironment: '使用环境配置',
  },

  settingAgent: {
    avatar: {
      title: '助手头像',
    },
    backgroundColor: {
      title: '头像背景色',
    },
    description: {
      desc: '简单介绍你的助手，不作为角色设定',
      placeholder: '请输入助手描述',
      title: '助手描述',
    },
    name: {
      placeholder: '请输入助手名称',
      title: '名称',
    },
    prompt: {
      placeholder: '请输入角色 Prompt 提示词',
      title: '角色设定',
    },
    submit: '更新助手信息',
    tag: {
      desc: '助手标签将在助手市场中展示',
      placeholder: '请输入标签',
      title: '标签',
    },
    title: '助手信息',
  },

  settingAppearance: {
    animationMode: {
      agile: '敏捷',
      desc: '选择应用程序的操作响应的动画速度',
      disabled: '关闭',
      elegant: '优雅',
      title: '响应动画',
    },
    neutralColor: {
      desc: '不同色彩倾向的灰阶自定义',
      title: '中性色',
    },
    noAnimation: {
      desc: '禁用应用程序中的所有动画效果',
      title: '无动画模式',
    },
    preview: {
      title: '调色盘',
    },
    primaryColor: {
      desc: '自定义主题色',
      title: '主题色',
    },
    title: '应用外观',
  },
  settingChat: {
    autoCreateTopicThreshold: {
      desc: '当前消息数超过设定该值后，将自动创建话题',
      title: '消息阈值',
    },
    chatStyleType: {
      title: '聊天窗口样式',
      type: {
        chat: '对话模式',
        docs: '文档模式',
      },
    },
    compressThreshold: {
      desc: '当未压缩的历史消息超过该值时，将进行压缩',
      title: '历史消息长度压缩阈值',
    },
    enableAutoCreateTopic: {
      desc: '会话过程中是否自动创建话题，仅在临时话题中生效',
      title: '自动创建话题',
      tooltip:
        '只影响何时从临时话题拆出新话题。不会触发记忆梦境，也不会压缩当前话题。',
    },
    enableCompressHistory: {
      title: '开启历史消息自动总结',
      tooltip:
        '开启后可手动压缩当前话题，也可按上下文用量自动压缩。只有按消息数压缩才需要限制历史消息数。',
    },
    enableHistoryCount: {
      alias: '不限制',
      limited: '只包含 {{number}} 条会话消息',
      setlimited: '使用历史消息数',
      title: '限制历史消息数',
      tooltip:
        '限制每次请求附带的消息数。超过后可触发话题压缩。与记忆梦境无关：梦境读取的是已压缩的话题摘要。',
      unlimited: '不限历史消息数',
    },
    enableStreaming: {
      desc: '启用流式输出以实时显示响应。禁用后仅显示完整响应。',
      title: '启用流式输出',
    },
    historyCount: {
      desc: '每次请求携带的消息数（包括最新编写的提问。每个提问和回答都计算1）',
      title: '附带消息数',
    },
    inputTemplate: {
      desc: '用户最新的一条消息会填充到此模板',
      placeholder: '预处理模版 {{text}} 将替换为实时输入信息',
      title: '用户输入预处理',
    },
    submit: '更新聊天偏好',
    title: '聊天设置',
  },
  settingChatAppearance: {
    fontSize: {
      desc: '聊天内容的字体大小',
      marks: {
        normal: '标准',
      },
      title: '字体大小',
    },
    highlighterTheme: {
      title: '代码高亮主题',
    },
    inputMarkdown: {
      desc: '在输入消息时实时渲染 Markdown 格式。',
      title: '输入框 Markdown 渲染',
    },
    mermaidTheme: {
      title: 'Mermaid 主题',
    },
    title: '聊天外观',
    transitionMode: {
      desc: '聊天消息的过渡动画',
      options: {
        fadeIn: '淡入',
        none: {
          desc: '这取决于模型的响应输出方式，请自行测试。',
          value: '无',
        },
        smooth: '平滑',
      },
      title: '过渡动画',
    },
  },
  settingChatMemory: {
    assistanceLevel: {
      balanced: '均衡',
      hint: '一键调整附带消息数与压缩相关默认值；仍可逐项修改',
      minimal: '轻量',
      rich: '丰富',
      title: '协助预设',
      tooltip:
        '一键设置附带消息数、历史总结和自动压缩的默认值。不会开启记忆梦境。',
    },
    clear: '清空',
    clearConfirm: '将清空该助手的动态记忆（固定记忆不受影响）。是否继续？',
    clearSuccess: '已清空动态记忆',
    compactionGroupTitle: '压缩',
    contextCompactThreshold: {
      desc: '达到该比例时自动压缩，目标水位固定低 20 个百分点（默认 80% → 60%）',
      title: '超过比例时压缩',
      tooltip:
        '仅压缩当前话题的历史消息。与记忆梦境无关；梦境不会改写话题摘要。',
    },
    copy: '复制',
    copySuccess: '已复制',
    dreamingMemory: {
      sectionTooltip:
        '话题记忆片段与「对话偏好」中的历史总结共同形成话题压缩摘要；记忆梦境按 UTC 计划在服务器运行，每个成功周期追加一张带 UTC 日期标签的梦境卡片（#1、#2…）。固定记忆永远不会被修改。',
    },
    dynamicMemory: {
      deleteConfirm: '删除这条梦境记忆？其余条目将重新编号。',
      empty: '暂无动态记忆；开启记忆梦境后，将在设定时间自动追加卡片',
      hint: '每次成功的记忆梦境会追加一张带 UTC 日期标签的卡片（#1、#2…），内容来自该 UTC 日活跃话题的压缩摘要；尚无摘要的话题会回退为当天最近消息的摘录。可逐条编辑、删除；单日卡片可针对该 UTC 日重新生成。超出保留条数的较早卡片会在梦境运行时被重新汇总进一条最多 6400 字的范围卡片。',
      lastUpdated: '更新于 {{time}}',
      save: '保存修改',
      title: '动态记忆',
    },
    enableAssistantMemory: {
      desc: '关闭后该助手不注入固定/动态记忆、不进行汇总，也不提供记忆保存工具（适合无状态助手）',
      title: '启用助手记忆',
    },
    enableDailyMemorySummary: {
      desc: '每个自然日最多一次（本浏览器记录）',
      title: '每日话题备忘',
    },
    enablePeriodicAssistantMemoryRollup: {
      desc: '每个自然日最多一次（本浏览器按账号记录），仅增量汇总有变化的话题摘要；无变化时不消耗模型调用',
      title: '定时更新动态记忆',
    },
    enableTokenThresholdAutoCompact: {
      desc: '需开启「历史消息自动总结」，无需限制历史消息数。',
      title: '上下文将满时自动压缩',
      tooltip:
        '当前话题上下文达到阈值时压缩该话题。独立于记忆梦境；不会在日历时间点压缩话题。',
    },
    enableUserMemoryArchive: {
      desc: '在话题元数据中保留摘要片段供模型参考',
      title: '话题记忆片段',
      tooltip:
        '在各话题元数据中保存简短摘要片段供模型复用。记忆梦境优先读取话题压缩摘要（需在「对话偏好」中开启历史消息自动总结）；没有摘要的话题会以当天最近消息摘录参与。',
    },
    fixedMemory: {
      addEntry: '添加记忆',
      addPlaceholder: '输入希望助手长期记住的内容…',
      deleteConfirm: '删除这条记忆？其余条目将重新编号。',
      freeformHint: '文档中还有编号条目之外的自由内容，点击「编辑」可查看和修改完整文档。',
      hint: '仅由你与助手的记忆工具维护的持久内容（Markdown），注入与该助手的每次对话；自动汇总永远不会修改或覆盖它。',
      placeholder: '记录希望助手永远记住的信息：偏好、规则、项目背景…',
      title: '固定记忆（用户维护）',
      tooltip:
        '「固定记忆」由你维护；助手也可通过内置记忆工具在对话中追加条目（#1、#2…）。自动汇总与记忆梦境永远不会改写它。',
    },
    memoryDreamMaxEntries: {
      desc: '保留最新的 N 张单日梦境卡片；更早的单日卡片在梦境运行时重新汇总进一条最多 6400 字的范围卡片（默认 14）',
      title: '保留梦境卡片数',
      tooltip: '仅统计带单日 UTC 日期标签的卡片。范围卡片不计入 N，最多 6400 字，并随时间并入新的过期单日内容。',
    },
    memoryDreamSchedule: {
      frequency: {
        daily: '每天',
        desc: '服务器按 UTC 时间运行；无需打开浏览器',
        off: '关闭',
        weekly: '每周',
      },
      lastRun: '上次运行：{{time}}',
      lastRunError: '上次运行失败，将在下个周期重试',
      lastRunLabel: '上次梦境运行',
      lastRunNever: '尚未运行',
      time: {
        desc: '到达该 UTC 时刻后才会运行（默认 02:00 UTC）',
        title: '运行时刻（UTC）',
      },
      title: '每日记忆梦境',
      weekday: {
        '0': '星期日',
        '1': '星期一',
        '2': '星期二',
        '3': '星期三',
        '4': '星期四',
        '5': '星期五',
        '6': '星期六',
        desc: '每周在该 UTC 星期几运行',
        title: '星期（UTC）',
      },
    },
    memoryGroupTitle: '梦境记忆',
    notActiveAgentTooltip: '仅当该助手为当前会话时可用',
    reconcileFailedRetry: '无法确认是否已保存（{{reason}}）。编辑仍保留，请点击保存重试。',
    regenerate: '重新生成',
    regenerateStaleConflict: '记忆在你操作期间已更新，已刷新为最新内容',
    restorePrevious: '恢复上一版',
    restoreSuccess: '已恢复上一版动态记忆（再次点击可撤销恢复）',
    restoreUnavailable: '没有可恢复的历史版本',
    rollupConfirmDesc:
      '将读取全部话题压缩摘要并重写动态记忆；原内容会保留为上一版，可随时通过「恢复上一版」找回。是否继续？',
    rollupConfirmOk: '重新生成',
    rollupConfirmTitle: '重新生成动态记忆',
    rollupFailed: '生成失败，请稍后重试',
    rollupFailedWithReason: '生成失败：{{reason}}',
    rollupHorizonHint: '话题数已达上限（{{count}}），较早的话题未参与本次汇总',
    rollupNoChanges: '话题摘要没有新的持久信息，动态记忆保持不变',
    rollupSkipped: '没有可用的「话题压缩摘要」，请先在各话题中触发压缩/总结',
    rollupSuccess: '动态记忆已更新',
    saveFailedWithReason: '保存失败：{{reason}}',
    saveSuccess: '已保存',
    submit: '保存',
  },
  settingCommon: {
    lang: {
      autoMode: '跟随系统',
      title: '语言',
    },
    themeMode: {
      auto: '自动',
      dark: '深色',
      light: '浅色',
      title: '主题',
    },
    title: '通用设置',
  },
  settingGroup: {
    description: {
      placeholder: '请输入团队描述',
      title: '团队描述',
    },
    name: {
      placeholder: '请输入团队名称',
      title: '团队名称',
    },
    scene: {
      desc: '选择团队场景',
      options: {
        casual: '休闲',
        productive: '生产力',
      },
      title: '团队场景',
    },
    submit: '更新团队',
    systemPrompt: {
      placeholder: '请输入主持人系统提示词',
      title: '主持人系统提示词',
    },
    title: 'Agent 团队信息',
  },
  settingGroupChat: {
    allowDM: {
      desc: '关闭后，你仍然可以主动向助手发送私信',
      title: '允许助手发送私信',
    },
    enableSupervisor: {
      desc: '启用 Agent 团队主持人功能，主持人将管理团队对话流程',
      title: '启用主持人',
    },
    maxResponseInRow: {
      desc: '选择成员可以连续回复多少条消息。设置为 0 则禁用此限制。',
      title: '连续回复消息数',
    },
    model: {
      desc: '群成员发言不受影响。部分模型无法作为主持人模型使用。',
      title: '主持人模型',
    },
    orchestratorTitle: '主持人设置',
    responseOrder: {
      desc: '代理将按照在聊天中设置的顺序进行回复',
      options: {
        natural: '自然',
        sequential: '顺序',
      },
      placeholder: '选择回复顺序',
      title: '回复顺序',
    },
    responseSpeed: {
      desc: '控制聊天的整体进行速度',
      options: {
        fast: '快速',
        medium: '中等',
        slow: '慢速',
      },
      placeholder: '选择回复速度',
      title: '回复速度',
    },
    revealDM: {
      desc: '使发送给其他成员的私信内容对你可见。',
      title: '显示私信内容',
    },
    submit: '更新设置',
    systemPrompt: {
      desc: '群聊对话主持人的自定义系统提示词。这可能影响默认的主持人行为。',
      placeholder: '请输入自定义主持人系统提示词...',
      title: '主持人系统提示词',
    },
    title: '聊天设置',
  },
  settingGroupMembers: {
    addToGroup: '加入群组',
    availableAgents: '可用助手',
    createMember: '创建成员',
    defaultAgent: '自定义助手',
    disableHost: '关闭主持助手',
    edit: '编辑成员',
    empty: '该团队中暂无成员。点击 + 按钮添加成员。',
    enableHost: '启用主持助手',
    groupHost: '群主持',
    groupMembers: '群组成员',
    host: {
      description: '主持人在群组中时，群聊将自动化运行，适合发散性任务。',
      title: '主持人',
    },
    noAvailableAgents: '暂无可用助手',
    noDescription: '暂无描述',
    noMembersInGroup: '群组暂无成员',
    owner: '你（所有者）',
    remove: '移除成员',
    removeFromGroup: '移出群组',
    you: '你',
  },
  settingModel: {
    enableMaxTokens: {
      title: '开启单次回复限制',
    },
    enableReasoningEffort: {
      title: '开启推理强度调整',
    },
    frequencyPenalty: {
      desc: '值越大，用词越丰富多样；值越低，用词更朴实简单',
      title: '词汇丰富度',
    },
    maxTokens: {
      desc: '单次交互所用的最大 Token 数',
      title: '单次回复限制',
    },
    model: {
      desc: '{{provider}} 模型',
      title: '模型',
    },
    params: {
      title: '高级参数',
    },
    presencePenalty: {
      desc: '值越大，越倾向不同的表达方式，避免概念重复；值越小，越倾向使用重复的概念或叙述，表达更具一致性',
      title: '表述发散度',
    },
    reasoningEffort: {
      desc: '值越大，推理能力越强，但可能会增加响应时间和 Token 消耗',
      options: {
        high: '高',
        low: '低',
        medium: '中',
      },
      title: '推理强度',
    },
    submit: '更新模型设置',
    temperature: {
      desc: '数值越大，回答越有创意和想象力；数值越小，回答越严谨',
      title: '创意活跃度',
      warning: '创意活跃度数值过大，输出可能会产生乱码',
    },
    title: '模型设置',
    topP: {
      desc: '考虑多少种可能性，值越大，接受更多可能的回答；值越小，倾向选择最可能的回答。不推荐和创意活跃度一起更改',
      title: '思维开放度',
    },
  },
  settingOpening: {
    openingMessage: {
      desc: '打开会话时的开场消息，用来介绍助手的功能',
      placeholder: '你好，我是自定义助手。你可以立即与我开始对话，也可以前往助手设置完善我的信息。',
      title: '开场消息',
    },
    openingQuestions: {
      desc: '会话开始时展示的引导性问题',
      empty: '暂无问题',
      placeholder: '请输入问题',
      repeat: '问题已存在',
      title: '开场问题',
    },
    title: '开场设置',
  },
  settingPlugin: {
    title: '插件列表',
  },
  settingSystem: {
    accessCode: {
      desc: '管理员已开启加密访问',
      placeholder: '请输入访问密码',
      title: '访问密码',
    },
    oauth: {
      info: {
        desc: '已登录',
        title: '账户信息',
      },
      signin: {
        action: '登录',
        desc: '使用 SSO 登录以解锁应用',
        title: '登录账号',
      },
      signout: {
        action: '退出登录',
        confirm: '确认退出？',
        success: '退出登录成功',
      },
    },
    title: '系统设置',
  },
  settingTTS: {
    openai: {
      sttModel: 'OpenAI 语音识别模型',
      title: 'OpenAI',
      ttsModel: 'OpenAI 语音合成模型',
    },
    showAllLocaleVoice: {
      desc: '关闭则只显示当前语种的声源',
      title: '显示所有语种声源',
    },
    stt: '语音识别设置',
    sttAutoStop: {
      desc: '关闭后，语音识别将不会自动结束，需要手动点击结束按钮',
      title: '自动结束语音识别',
    },
    sttLocale: {
      desc: '语音输入的语种，此选项可提高语音识别准确率',
      title: '语音识别语种',
    },
    sttService: {
      desc: '其中 browser 为浏览器原生的语音识别服务',
      title: '语音识别服务',
    },
    submit: '更新语音服务',
    title: '语音服务',
    tts: '语音合成设置',
    ttsService: {
      desc: '如使用 OpenAI 语音合成服务，需要保证 OpenAI 模型服务已开启',
      title: '语音合成服务',
    },
    voice: {
      desc: '为当前助手挑选一个声音，不同 TTS 服务支持的声源不同',
      preview: '试听声源',
      title: '语音合成声源',
    },
  },
  skills: {
    confirmUninstall: '确认卸载该技能？',
    description: '描述',
    details: '技能详情',
    edit: '编辑技能',
    emptySelect: '请选择一个技能查看详情',
    groupName: '技能',
    identifier: '标识符',
    install: '安装技能',
    installModes: {
      file: '本地文件',
      url: '链接',
    },
    installSuccess: '技能已安装',
    instructions: 'Markdown 指令',
    lazyLoading: '每轮对话仅提供已启用技能的名称和描述，模型按需加载指令。',
    linkError: '无法保存工具关联，请检查可用工具后重试。',
    linkHint:
      '启用任一所选工具时，自动启用 {{name}}。取消所有关联后，可在话题中手动选择该技能。',
    linkTools: '关联工具',
    linkedTools: '已关联 {{count}} 个工具',
    localSource: '自定义来源',
    noLinkedTools: '尚未关联工具',
    notFound: '找不到该技能',
    previewError: '无法加载技能指令。',
    registry: '技能注册表',
    resourcesSkipped: '已安装 {{name}}，其中 {{skipped}} 个附带文件未导入。',
    save: '保存',
    search: '搜索已安装技能',
    selectTools: '选择工具',
    selectionError: '无法保存技能选择。',
    selectionLoadError: '无法加载此话题的技能选择。',
    source: 'SKILL.md 地址',
    sourceTypes: {
      chat: '对话创建',
      file: '本地文件',
      github: 'GitHub',
      registry: '注册表',
      url: '链接',
    },
    title: '技能',
    unavailableTools: '不可用的工具',
    uninstall: '卸载技能',
    unlink: '取消关联',
    unlinkAll: '全部取消关联',
    unlinkTool: '取消关联 {{name}}',
    updateSuccess: '技能已更新',
    uploadSkill: '选择 .skill 文件',
  },
  storage: {
    actions: {
      export: {
        button: '导出',
        exportType: {
          agent: '导出助手设定',
          agentWithMessage: '导出助手和消息',
          all: '导出全局设置和所有助手数据',
          allAgent: '导出所有助手设定',
          allAgentWithMessage: '导出所有助手和消息',
          globalSetting: '导出全局设置',
        },
        title: '导出数据',
      },
      import: {
        button: '导入',
        title: '导入数据',
      },
      title: '高级操作',
    },
    desc: '当前浏览器中的存储用量',
    embeddings: {
      used: '向量存储',
    },
    title: '数据存储',
    used: '存储用量',
  },
  submitAgentModal: {
    button: '提交助手',
    identifier: 'identifier 助手标识符',
    metaMiss: '请补全助手信息后提交，需要包含名称、描述和标签',
    placeholder: '请输入助手的标识符，需要是唯一的，比如 web-development',
    tooltips: '分享到助手市场',
  },
  submitFooter: {
    reset: '重置',
    submit: '保存',
    unSaved: '未保存更改',
    unSavedWarning: '当前有未保存的更改',
  },
  sync: {
    device: {
      deviceName: {
        hint: '添加名称以便于识别',
        placeholder: '请输入设备名称',
        title: '设备名称',
      },
      title: '设备信息',
      unknownBrowser: '未知浏览器',
      unknownOS: '未知系统',
    },
    warning: {
      tip: '经过较长一段时间社区公测，WebRTC 同步可能无法稳定满足通用的数据同步诉求。请自行 <1>部署信令服务器</1> 后使用。',
    },
    webrtc: {
      channelName: {
        desc: 'WebRTC 将使用此名创建同步频道，确保频道名称唯一',
        placeholder: '请输入同步频道名称',
        shuffle: '随机生成',
        title: '同步频道名称',
      },
      channelPassword: {
        desc: '添加密码确保频道私密性，只有密码正确时，设备才可加入频道',
        placeholder: '请输入同步频道密码',
        title: '同步频道密码',
      },
      desc: '实时、点对点的数据通信，需设备同时在线才可同步',
      enabled: {
        invalid: '请填写信令服务器和同步频道名称后再开启',
        title: '开启同步',
      },
      signaling: {
        desc: 'WebRTC 将使用该地址进行同步',
        placeholder: '请输入信令服务器地址',
        title: '信令服务器',
      },
      title: 'WebRTC 同步',
    },
  },
  systemAgent: {
    agentMeta: {
      label: '助理元数据生成模型',
      modelDesc: '指定用于生成助理名称、描述、头像、标签的模型',
      title: '自动生成助理信息',
    },
    customPrompt: {
      addPrompt: '添加自定义提示',
      desc: '填写后，系统助理将在生成内容时使用自定义提示',
      placeholder: '请输入自定义提示词',
      title: '自定义提示词',
    },
    generationTopic: {
      label: '图像主题命名模型',
      modelDesc: '指定用于自动命名图像主题的模型',
      title: '自动命名图像主题',
    },
    helpInfo: '当创建新助手时，将以默认助手设置作为预设值。',
    historyCompress: {
      label: '会话历史模型',
      modelDesc: '指定用于压缩会话历史的模型',
      title: '自动总结会话历史',
    },
    queryRewrite: {
      label: '提问重写模型',
      modelDesc: '指定用于优化用户提问的模型',
      title: '知识库提问重写',
    },
    thread: {
      label: '子话题命名模型',
      modelDesc: '指定用于子话题自动重命名的模型',
      title: '子话题自动命名',
    },
    title: '系统助手',
    topic: {
      label: '话题命名模型',
      modelDesc: '指定用于话题自动重命名的模型',
      title: '话题自动命名',
    },
    translation: {
      label: '翻译模型',
      modelDesc: '指定用于翻译的模型',
      title: '消息内容翻译',
    },
  },
  tab: {
    'about': '关于',
    'agent': '默认助手',
    'chat-instruction': '聊天指令',
    'common': '通用设置',
    'experiment': '实验',
    'hotkey': '快捷键',
    'llm': '语言模型',
    'mcp-management': 'MCP 管理',
    'provider': 'AI 服务商',
    'proxy': '网络代理',
    'rag-provider': 'RAG 服务商',
    'skills': '技能管理',
    'storage': '数据存储',
    'sync': '云端同步',
    'system-agent': '系统助手',
    'tts': '语音服务',
  },
  tools: {
    builtins: {
      groupName: '内置插件',
    },
    disabled: '当前模型不支持函数调用，无法使用插件',
    plugins: {
      enabled: '已启用 {{num}}',
      groupName: '已安装 MCP',
      noEnabled: '暂无启用插件',
      store: '插件商店',
    },
    title: '扩展插件',
  },
};
