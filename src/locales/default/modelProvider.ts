export default {
  anthropicCompatible: {
    authMode: {
      desc: 'Select authentication method. Use x-api-key for native Anthropic, or Bearer for providers like HaloCloud.',
      title: 'Auth Mode',
    },
  },
  azure: {
    azureApiVersion: {
      desc: 'Azure 的 API 版本，遵循 YYYY-MM-DD 格式，查阅[最新版本](https://learn.microsoft.com/zh-cn/azure/ai-services/openai/reference#chat-completions)',
      fetch: '获取列表',
      title: 'Azure API Version',
    },
    empty: '请输入模型 ID 添加第一个模型',
    endpoint: {
      desc: '从 Azure 门户检查资源时，可在“密钥和终结点”部分中找到此值',
      placeholder: 'https://docs-test-001.openai.azure.com',
      title: 'Azure API 地址',
    },
    modelListPlaceholder: '请选择或添加你部署的 OpenAI 模型',
    title: 'Azure OpenAI',
    token: {
      desc: '从 Azure 门户检查资源时，可在“密钥和终结点”部分中找到此值。 可以使用 KEY1 或 KEY2',
      placeholder: 'Azure API Key',
      title: 'API Key',
    },
  },
  azureai: {
    azureApiVersion: {
      desc: 'Azure 的 API 版本，遵循 YYYY-MM-DD 格式，查阅[最新版本](https://learn.microsoft.com/zh-cn/azure/ai-services/openai/reference#chat-completions)',
      fetch: '获取列表',
      title: 'Azure API Version',
    },
    endpoint: {
      desc: '从 Azure AI 项目概述找到 Azure AI 模型推理终结点',
      placeholder: 'https://ai-userxxxxxxxxxx.services.ai.azure.com/models',
      title: 'Azure AI 终结点',
    },
    title: 'Azure OpenAI',
    token: {
      desc: '从 Azure AI 项目概述找到 API 密钥',
      placeholder: 'Azure 密钥',
      title: '密钥',
    },
  },

  bedrock: {
    accessKeyId: {
      desc: '填入 AWS Access Key Id',
      placeholder: 'AWS Access Key Id',
      title: 'AWS Access Key Id',
    },
    checker: {
      desc: '测试 AccessKeyId / SecretAccessKey 是否填写正确',
    },
    region: {
      desc: '填入 AWS Region',
      placeholder: 'AWS Region',
      title: 'AWS Region',
    },
    secretAccessKey: {
      desc: '填入 AWS Secret Access Key',
      placeholder: 'AWS Secret Access Key',
      title: 'AWS Secret Access Key',
    },
    sessionToken: {
      desc: '如果你正在使用 AWS SSO/STS，请输入你的 AWS Session Token',
      placeholder: 'AWS Session Token',
      title: 'AWS Session Token (可选)',
    },
    title: 'Bedrock',
    unlock: {
      customRegion: '自定义服务区域',
      customSessionToken: '自定义 Session Token',
      description:
        '输入你的 AWS AccessKeyId / SecretAccessKey 即可开始会话。应用不会记录你的鉴权配置',
      imageGenerationDescription:
        '输入你的 AWS AccessKeyId / SecretAccessKey 即可开始生成。应用不会记录你的鉴权配置',
      title: '使用自定义 Bedrock 鉴权信息',
    },
  },
  cloudflare: {
    apiKey: {
      desc: '请填写 Cloudflare API Key',
      placeholder: 'Cloudflare API Key',
      title: 'Cloudflare API Key',
    },
    baseURLOrAccountID: {
      desc: '填入 Cloudflare 账户 ID 或 自定义 API 地址',
      placeholder: 'Cloudflare Account ID / custom API URL',
      title: 'Cloudflare 账户 ID / API 地址',
    },
  },
  comfyui: {
    apiKey: {
      desc: 'Bearer Token 认证所需的 API 密钥',
      placeholder: '请输入 API 密钥',
      required: '请输入 API 密钥',
      title: 'API 密钥',
    },
    authType: {
      desc: '选择与 ComfyUI 服务器的认证方式',
      options: {
        basic: '账号/密码',
        bearer: 'Bearer (API 密钥)',
        custom: '自定义请求头',
        none: '无需认证',
      },
      placeholder: '请选择认证类型',
      title: '认证类型',
    },
    baseURL: {
      desc: 'ComfyUI 网页访问地址',
      placeholder: 'http://127.0.0.1:8000',
      required: '请输入 ComfyUI 服务地址',
      title: 'ComfyUI 服务地址',
    },
    checker: {
      desc: '测试连接是否正确配置',
      title: '连通性检查',
    },
    customHeaders: {
      addButton: '添加请求头',
      deleteTooltip: '删除此请求头',
      desc: '自定义认证方式所需的请求头，格式为键值对',
      duplicateKeyError: '请求头键名不能重复',
      keyPlaceholder: '键名',
      required: '请输入自定义请求头',
      title: '自定义请求头',
      valuePlaceholder: '值',
    },
    password: {
      desc: '基本认证所需的密码',
      placeholder: '请输入密码',
      required: '请输入密码',
      title: '密码',
    },
    title: 'ComfyUI',
    username: {
      desc: '基本认证所需的用户名',
      placeholder: '请输入用户名',
      required: '请输入用户名',
      title: '用户名',
    },
  },
  createNewAiProvider: {
    apiKey: {
      placeholder: '请填写你的 API Key',
      title: 'API Key',
    },
    basicTitle: '基本信息',
    configTitle: '配置信息',
    confirm: '新建',
    createSuccess: '新建成功',
    description: {
      placeholder: '服务商简介（选填）',
      title: '服务商简介',
    },
    id: {
      desc: '作为服务商唯一标识，创建后将不可修改',
      format: '只能包含数字、小写字母、连字符（-）和下划线（_）',
      placeholder: '例如 openai、gemini 等',
      required: '请填写服务商 ID',
      title: '服务商 ID',
    },
    logo: {
      required: '请上传正确的服务商 Logo',
      title: '服务商 Logo',
    },
    name: {
      placeholder: '请输入服务商的展示名称',
      required: '请填写服务商名称',
      title: '服务商名称',
    },
    proxyUrl: {
      required: '请填写代理地址',
      title: '代理地址',
    },
    sdkType: {
      placeholder: 'openai/anthropic/azureai/ollama/...',
      required: '请选择 SDK 类型',
      title: '请求格式',
    },
    title: '创建自定义 AI 服务商',
  },
  github: {
    personalAccessToken: {
      desc: '填入你的 Github PAT，点击 [这里](https://github.com/settings/tokens) 创建',
      placeholder: 'ghp_xxxxxx',
      title: 'Github PAT',
    },
  },
  huggingface: {
    accessToken: {
      desc: '填入你的 HuggingFace Token，点击 [这里](https://huggingface.co/settings/tokens) 创建',
      placeholder: 'hf_xxxxxxxxx',
      title: 'HuggingFace Token',
    },
  },
  list: {
    title: {
      disabled: '未启用服务商',
      enabled: '已启用服务商',
    },
  },
  menu: {
    addCustomProvider: '添加自定义服务商',
    all: '全部',
    list: {
      disabled: '未启用',
      enabled: '已启用',
    },
    notFound: '未找到搜索结果',
    searchProviders: '搜索服务商...',
    sort: '自定义排序',
  },
  newapi: {
    apiKey: {
      desc: 'New API 平台提供的 API 密钥',
      placeholder: 'New API API 密钥',
      required: 'API 密钥是必需的',
      title: 'API 密钥',
    },
    apiUrl: {
      desc: 'New API 服务的 API 地址，大部分时候不要带 /v1',
      title: 'API 地址',
    },
    enabled: {
      title: '启用 New API',
    },
    models: {
      batchSelect: '批量选择模型 ({{count}} 个)',
      fetch: '获取模型列表',
      selected: '已选择的模型',
      title: '可用模型',
    },
    title: 'New API',
  },
  ollama: {
    checker: {
      desc: '测试代理地址是否正确填写',
      title: '连通性检查',
    },
    customModelName: {
      desc: '增加自定义模型，多个模型使用逗号（,）隔开',
      placeholder: 'vicuna,llava,codellama,llama2:13b-text',
      title: '自定义模型名称',
    },
    download: {
      desc: 'Ollama 正在下载该模型，请尽量不要关闭本页面。重新下载时将会中断处继续',
      failed: '模型下载失败，请检查网络或者 Ollama 设置后重试',
      remainingTime: '剩余时间',
      speed: '下载速度',
      title: '正在下载模型 {{model}} ',
    },
    endpoint: {
      desc: '必须包含http(s)://，本地未额外指定可留空',
      title: 'Ollama 服务地址',
    },
    title: 'Ollama',
    unlock: {
      cancel: '取消下载',
      confirm: '下载',
      description: '输入你的 Ollama 模型标签，完成即可继续会话',
      downloaded: '{{completed}} / {{total}}',
      starting: '开始下载...',
      title: '下载指定的 Ollama 模型',
    },
  },
  openaiCodex: {
    connected: '已连接：{{email}}',
    connectedAnonymous: '已连接 ChatGPT / Codex 订阅',
    connectedPlan: '{{plan}} 套餐',
    denied: '授权被拒绝或失败，请重新登录。',
    deviceLoginPrerequisite:
      'ChatGPT 需允许设备码登录：个人账号在安全设置中开启，或由工作区管理员允许。这是 ChatGPT 侧的权限，不是 ChatHub 开关。',
    expired: '设备码已过期，请重新登录。',
    expires: '会话将于 {{time}} 过期',
    fiveHourLeft: '5 小时额度剩余 {{percent}}%',
    fiveHourTitle: '5 小时额度',
    helpAria: '关于 ChatGPT / Codex 订阅',
    hint: '登录后，OpenAI 聊天将使用你的 ChatGPT Plus/Pro Codex 额度，而不是 Platform API 计费。图像、语音和嵌入仍使用上方的 API Key。',
    openChatGPT: '打开 ChatGPT',
    remainingPercent: '剩余 {{percent}}%',
    signIn: '使用 ChatGPT 登录',
    signOut: '退出登录',
    title: 'ChatGPT / Codex 订阅',
    unofficial: '这是非官方 Codex 客户端路径，OpenAI 变更端点或客户端后可能失效。',
    usageResets: '将于 {{time}} 重置',
    waiting: '在 ChatGPT 设备页输入此代码以完成授权。',
    weeklyLeft: '每周额度剩余 {{percent}}%',
    weeklyTitle: '每周额度',
  },
  providerModels: {
    batchSelect: {
      selected: '已选择 {{count}} 个模型',
      title: '批量选择',
    },
    config: {
      aesGcm: '您的秘钥与代理地址等将使用 <1>AES-GCM</1> 加密算法进行加密',
      apiKey: {
        desc: '请填写你的 {{name}} API Key',
        descWithUrl: '请填写你的 {{name}} API Key，<3>点此获取</3>',
        placeholder: '{{name}} API Key',
        title: 'API Key',
      },
      baseURL: {
        desc: '必须包含 http(s)://',
        invalid: '请输入合法的 URL',
        placeholder: 'https://your-proxy-url.com/v1',
        title: 'API 代理地址',
      },
      checker: {
        button: '检查',
        desc: '测试 Api Key 与代理地址是否正确填写',
        pass: '检查通过',
        title: '连通性检查',
      },
      fetchOnClient: {
        desc: '客户端请求模式将从浏览器直接发起会话请求，可提升响应速度',
        title: '使用客户端请求模式',
      },
      helpDoc: '官方网站',
      openAICompatCache: {
        chatPromptCacheKey: {
          desc: '为 /v1/chat/completions 请求生成并发送 prompt_cache_key',
          title: 'Chat 发送 prompt_cache_key',
        },
        chatSessionHeader: {
          desc: '为 /v1/chat/completions 请求发送 Session_id 请求头',
          title: 'Chat 发送 Session_id',
        },
        preset: {
          desc: '按已验证的内置模式写入整套缓存参数；手动修改后会切换为自定义',
          options: {
            custom: '自定义',
            promptKeyStore: 'Prompt key + store',
          },
          title: 'OpenAI 兼容缓存预设',
          tooltip:
            '已在 pptoken.org 与 apikl.ai 验证的内置模式。Chat Completions 发送 prompt_cache_key；Responses 发送自动生成的 prompt_cache_key 与 store:true；不发送 Session_id。其他网关组合请使用自定义。',
        },
        promptCacheKey: {
          options: {
            derived: '自动生成',
            off: '不发送',
          },
        },
        responsesPromptCacheKey: {
          desc: '为 /v1/responses 请求生成并发送 prompt_cache_key',
          title: 'Responses prompt_cache_key',
        },
        responsesSessionHeader: {
          desc: '为 /v1/responses 请求发送 Session_id 请求头',
          title: 'Responses Session_id',
        },
        responsesStore: {
          desc: '控制 /v1/responses 的 store 字段；默认表示由运行时或服务商决定',
          title: 'Responses store',
        },
        store: {
          options: {
            default: '默认',
            false: 'false',
            true: 'true',
          },
        },
      },
      openAICompatResponsesParams: {
        maxOutputTokens: {
          desc: '将模型最大输出设置作为 max_output_tokens 发送到 /v1/responses',
          title: 'Responses 发送 max_output_tokens',
        },
        maxTokens: {
          desc: '将模型最大输出设置作为 max_tokens 发送到 /v1/responses',
          title: 'Responses 发送 max_tokens',
        },
        truncation: {
          desc: '控制 /v1/responses 的 truncation 字段',
          options: {
            auto: 'auto',
            disabled: 'disabled',
            off: '不发送',
          },
          title: 'Responses truncation',
        },
        verbosity: {
          desc: '控制文本详细程度参数在 /v1/responses 中的发送方式',
          options: {
            both: 'text.verbosity + 顶层 verbosity',
            off: '不发送',
            text: 'text.verbosity',
            topLevel: '顶层 verbosity',
          },
          title: 'Responses verbosity',
        },
      },
      responsesApi: {
        desc: '选择 OpenAI 兼容请求路径；部分代理只支持其中一种路径或参数组合',
        options: {
          chatCompletions: 'Chat Completions',
          responses: 'Responses API',
        },
        title: 'OpenAI 兼容 API 路径',
      },
      responsesState: {
        desc: '允许上游保存 Responses 状态以复用 previous_response_id。仅在可信代理或服务商支持该能力时开启',
        title: '启用 Responses 状态缓存',
      },
      waitingForMore: '更多模型正在 <1>计划接入</1> 中，敬请期待',
    },
    createNew: {
      title: '创建自定义 AI 模型',
    },
    item: {
      config: '配置模型',
      customModelCards: {
        addNew: '创建并添加 {{id}} 模型',
        confirmDelete: '即将删除该自定义模型，删除后将不可恢复，请谨慎操作。',
      },
      delete: {
        confirm: '确认删除模型 {{displayName}}？',
        success: '删除成功',
        title: '删除模型',
      },
      modelConfig: {
        azureDeployName: {
          extra: '在 Azure OpenAI 中实际请求的字段',
          placeholder: '请输入 Azure 中的模型部署名称',
          title: '模型部署名称',
        },
        deployName: {
          extra: '发送请求时会将该字段作为模型 ID',
          placeholder: '请输入模型实际部署的名称或 id',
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
            '此配置将仅开启模型使用工具的能力，进而可以为模型添加工具类的插件。但是否支持真正使用工具完全取决于模型本身，请自行测试的可用性',
          title: '支持工具使用',
        },
        id: {
          extra: '创建后不可修改，调用 AI 时将作为模型 id 使用',
          placeholder: '请输入模型 id，例如 gpt-4o 或 claude-3.5-sonnet',
          title: '模型 ID',
        },
        imageOutput: {
          extra:
            '此配置将仅开启模型生成图片的能力，具体效果完全取决于模型本身，请自行测试该模型是否具备可用的图片生成能力',
          title: '支持图片生成',
        },
        modalTitle: '自定义模型配置',
        reasoning: {
          extra:
            '此配置将仅开启模型深度思考的能力，具体效果完全取决于模型本身，请自行测试该模型是否具备可用的深度思考能力',
          title: '支持深度思考',
        },
        search: {
          extra:
            '此配置将仅开启模型内置搜索引擎的联网搜索能力，是否支持内置搜索引擎取决于模型本身，请自行测试该模型的内置搜索引擎能力可用性',
          title: '支持联网搜索',
        },
        tokens: {
          extra: '设置模型支持的最大 Token 数',
          title: '最大上下文窗口',
          unlimited: '无限制',
        },
        type: {
          extra: '不同模型类型拥有差异化的使用场景与能力',
          options: {
            chat: '对话',
            embedding: '向量化',
            image: '图片生成',
            realtime: '实时对话',
            stt: '语音转文本',
            text2music: '文本转音乐',
            text2video: '文本转视频',
            tts: '语音合成',
          },
          placeholder: '请选择模型类型',
          title: '模型类型',
        },
        video: {
          extra:
            '此配置将仅开启应用中的视频识别配置，是否支持识别完全取决于模型本身，请自行测试该模型的视频识别能力可用性',
          title: '支持视频识别',
        },
        vision: {
          extra:
            '此配置将仅开启应用中的图片上传配置，是否支持识别完全取决于模型本身，请自行测试该模型的视觉识别能力可用性',
          title: '支持视觉识别',
        },
      },
      pricing: {
        image: '${{amount}}/图片',
        inputCharts: '${{amount}}/M 字符',
        inputMinutes: '${{amount}}/分钟',
        inputTokens: '输入 ${{amount}}/M',
        outputTokens: '输出 ${{amount}}/M',
      },
      releasedAt: '发布于{{releasedAt}}',
    },
    list: {
      addNew: '添加模型',
      disabled: '未启用',
      disabledActions: { showMore: '显示全部' },
      empty: {
        desc: '请创建自定义模型或拉取模型后开始使用吧',
        title: '暂无可用模型',
      },
      enabled: '已启用',
      enabledActions: {
        disableAll: '全部禁用',
        enableAll: '全部启用',
        sort: '自定义模型排序',
      },
      enabledEmpty: '暂无启用模型，请从下方列表中启用心仪的模型吧~',
      fetcher: {
        clear: '清除获取的模型',
        fetch: '获取模型列表',
        fetching: '正在获取模型列表...',
        latestTime: '上次更新时间：{{time}}',
        noLatestTime: '暂未获取列表',
      },
      noModelsInCategory: '该分类下暂无启用的模型',
      resetAll: {
        conform: '确认重置当前模型的所有修改？重置后当前模型列表将会回到默认状态',
        success: '重置成功',
        title: '重置所有修改',
      },
      search: '搜索模型...',
      searchResult: '搜索到 {{count}} 个模型',
      title: '模型列表',
      total: '共 {{count}} 个模型可用',
    },
    searchNotFound: '未找到搜索结果',
    tabs: {
      all: '全部',
      chat: '对话',
      embedding: '向量化',
      image: '图片',
      stt: 'ASR',
      tts: 'TTS',
    },
  },
  providerUsage: {
    admin: {
      desc: {
        anthropic:
          'Anthropic 计费需要 Admin API Key（sk-ant-admin…），聊天用的 API Key 无法读取。将显示本月花费和近 7 天 Token 用量。',
        openai:
          'OpenAI 计费需要 Admin API Key（sk-admin-…），项目 API Key 无法读取。将显示本月花费。',
        xai: 'xAI 计费需要 Management API Key 及其 Team ID，推理用的 API Key 无法读取。将显示预付费余额。',
      },
      keyLabel: {
        anthropic: 'Anthropic Admin API Key',
        openai: 'OpenAI Admin API Key',
        xai: 'xAI Management API Key',
      },
      remove: '移除',
      save: '保存',
      saveFailed: '无法保存或移除该密钥，请稍后重试。',
      stored: '管理密钥 {{hint}}',
      storedHint: '密钥加密保存在服务器，不会再发送回浏览器。',
      team: 'Team {{teamId}}',
      teamIdPlaceholder: 'Team ID（团队级密钥可留空）',
    },
    balance: '可用余额',
    balanceBreakdown: '赠送 {{granted}} · 充值 {{paid}}',
    cacheHitRate: '提示词缓存命中率 {{percent}}%',
    cacheSavings: '提示词缓存约节省 {{amount}}',
    insufficient: '余额不足，当前无法调用 API。',
    loading: '正在读取余额与用量…',
    plan: '{{plan}} 套餐',
    reason: {
      notOnPlan: '该密钥没有有效的套餐额度。',
      teamIdRequired: '请填写该管理密钥所属的 xAI Team ID。',
    },
    refresh: '刷新',
    remainingOf: '剩余 {{remaining}} / {{limit}}',
    remainingPercent: '剩余 {{percent}}%',
    resets: '将于 {{time}} 重置',
    sourceServer: '服务器密钥 {{hint}}',
    sourceUser: '你的密钥 {{hint}}',
    spendSince: '自 {{time}} 起',
    spendTitle: '本月花费',
    status: {
      authError: '服务商拒绝了该密钥，请检查密钥是否有效。',
      error: '暂时无法读取用量，请稍后重试。',
      noCredential: '在上方填写 API Key 后即可查看余额。',
      ok: '',
      unavailable: '该密钥没有可显示的余额或套餐额度。',
    },
    title: '余额与用量',
    tokensTitle: '近 7 天 Token 用量',
    tokensTotal: '{{total}} Token',
    unit: {
      calls: '次',
      credits: 'Credit',
      tokens: 'Token',
    },
    unofficial: '非官方',
    unofficialHint: '该接口不在服务商公开文档中，服务商调整后可能失效。',
    updatedAt: '更新于 {{time}}',
    window: {
      custom: '额度',
      daily: '每日额度',
      fiveHour: '5 小时额度',
      monthly: '每月额度',
      weekly: '每周额度',
    },
  },
  sortModal: {
    success: '排序更新成功',
    title: '自定义排序',
    update: '更新',
  },
  updateAiProvider: {
    confirmDelete: '即将删除该 AI 服务商，删除后将无法找回，确认是否删除？',
    deleteSuccess: '删除成功',
    tooltip: '更新服务商基础配置',
    updateSuccess: '更新成功',
  },
  updateCustomAiProvider: {
    title: '更新自定义 AI 服务商配置',
  },
  vertexai: {
    apiKey: {
      desc: '填入你的 Vertex Ai Keys',
      placeholder: `{ "type": "service_account", "project_id": "xxx", "private_key_id": ... }`,
      title: 'Vertex AI Keys',
    },
    region: {
      desc: '选择 Vertex AI 服务的区域。某些模型如 Gemini 2.5 仅在特定区域可用（如 global）',
      placeholder: '选择区域',
      title: 'Vertex AI 区域',
    },
  },
  xaiOAuth: {
    connected: '已连接：{{email}}',
    connectedAnonymous: '已连接 SuperGrok',
    connectedPlan: '{{plan}} 套餐',
    denied: '授权被拒绝或失败，请重新登录。',
    deviceLoginPrerequisite:
      'xAI 设备码登录可能显示为 Grok Build。这是共享的非官方 Grok CLI 客户端，不是 ChatHub 官方应用。',
    expired: '设备码已过期，请重新登录。',
    expires: '会话将于 {{time}} 过期',
    fiveHourLeft: '5 小时额度剩余 {{percent}}%',
    fiveHourTitle: '5 小时额度',
    helpAria: '关于 SuperGrok 登录',
    hint: '登录后，xAI 聊天将使用你的 SuperGrok 额度，而不是 Console API Key。图像与语音 API 不在此版本。',
    monthlyTitle: '每月额度',
    openGrok: '打开 Grok 授权页',
    remainingPercent: '剩余 {{percent}}%',
    signIn: '使用 SuperGrok 登录',
    signOut: '退出登录',
    title: 'SuperGrok',
    unofficial: '这是非官方共享 Grok CLI 客户端路径，xAI 变更端点或客户端后可能失效。',
    usageResets: '将于 {{time}} 重置',
    usageUnavailable: '当前会话未返回额度百分比。部分 SuperGrok 账单响应会省略该字段。',
    waiting: '在 xAI 设备页输入此代码以完成授权。',
    weeklyLeft: '每周额度剩余 {{percent}}%',
    weeklyTitle: '每周额度',
  },
  zeroone: {
    title: '01.AI 零一万物',
  },
  zhipu: {
    title: '智谱',
  },
};
