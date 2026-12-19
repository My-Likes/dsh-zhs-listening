# 工具参考

插件把 zhs 后端的命令包装成 DSH 工具，加上听力作业专用的扩展能力，一共 **12 个工具**。

## 工具清单

| 工具 | 对应后端 | 写平台数据 | 需要审批 | 说明 |
| --- | --- | --- | --- | --- |
| `zhs_listening_status` | — | 否 | 否 | 环境与登录自检 |
| `zhs_login` | `login` | 否 | 否 | 扫码、密码登录、复用本地会话 |
| `zhs_play` | `play` | 上报进度 | 是 | 刷视频 |
| `zhs_homework` | `homework` | 提交或重做 | 是 | 自动做作业 |
| `zhs_exam` | `exam` | 开考、保存或交卷 | 是 | 课程考试 |
| `zhs_fetch` | `fetch` | 否 | 否 | 拉课程 / 作业列表 |
| `zhs_cache` | `cache` | 否 | 否 | 题库缓存导入导出 |
| `zhs_captcha` | — | 否 | 否 | 验证码自动过码配置 |
| `zhs_paper` | — | save | save | 作业流水线 dump / save / reuse |
| `zhs_listening_run` | `listen` | 仅 draft | 仅 draft | 听力作业读题 / 预览 / 暂存 |
| `zhs_listening_check` | — | 否 | 否 | 读逐题判分 |
| `zhs_listening_transcribe` | — | 否 | 否 | 本地 Whisper 兜底转写 |

## 权限边界

以下操作一律需要审批。

| 工具 | 影响 |
| --- | --- |
| `zhs_homework` | 仅允许 `allowSubmit: true`，可能重置已有成绩并多次提交 |
| `zhs_exam` | 可能开考并保存答案，开启 `allowSubmit` 还会直接交卷 |
| `zhs_play` | 上报学习进度 |
| `zhs_paper` 的 `save` | 写入草稿，按参数重置或提交 |
| `zhs_listening_run` 的 `draft` | 写入草稿 |

审批被拒时统一返回 `{ status: "not-approved" }`，不会启动任务。

## 参数参考

### zhs_login

只接受 `method` 和 `timeoutSeconds`。请勿在工具参数或对话中提供账号、密码、Cookie。

| method | 行为 |
| --- | --- |
| `qr`（默认） | 生成二维码后立即返回 `status: "qr"` 和 `qrImagePath`。在手机上扫码确认后查看 `zhs_listening_status().login` |
| `session` | 读取运行目录下的 `.zhs/cookies.json` 并在线验证，仅检查，不写入 |
| `auto` | 会话有效时返回 `status: "ok", method: "session"`。本地会话缺失或失效时使用新的扫码会话。遇到网络故障时停止 |
| `password` | 用本机凭据登录一次。失败后不自动重试，不切换账号 |

`timeoutSeconds` 可设为 30 至 600 秒，默认 180 秒。扫码模式在首张二维码生成时重新开始计时。
`zhs_listening_status` 显示最近一次登录操作的状态和本地文件是否存在。需要实时验证时请调用 `zhs_login({ method: "session" })`。

密码来源按以下顺序选择。

1. DSH 服务环境变量 `ZHS_LOGIN_ACCOUNT` 和 `ZHS_LOGIN_PASSWORD`，必须成对设置。插件通过标准输入将它们送到登录脚本，启动子进程时移除这两个环境变量。
2. 两个变量都未设置时，读取本机 `.zhs/config.toml` 的 `[login]` 段中的 `account` 和 `password`。文件为明文，请妥善保管。

密码模式仍需满足后端的验证码验证要求，遇到限制可改用扫码。保存登录态需要后端启用 `save_cookies`（默认已启用）。

| login.status | 含义 |
| --- | --- |
| `starting` | 正在准备登录 |
| `qr` | 当前二维码已就绪 |
| `scanned` | 已扫码，待确认 |
| `ok` | 已验证旧会话，或新登录的 Cookie 已保存 |
| `missing` | 未找到可用的本地登录文件 |
| `unavailable` | 会话验证服务暂不可用，请稍后重试 |
| `expired` | 会话或二维码过期，请重新登录 |
| `timeout` | 等待超时，或已扫码但未确认 |
| `error` | 登录失败，`detail` 里有原因 |

### zhs_play

刷课程视频。

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `courses` | `integer[]` | 课程 ID 列表 |
| `url` | `string` | 课程页链接，自动解析课程 ID |
| `type` | `zhidao` \| `hike` \| `ai` \| `auto` | 课程类型，默认 auto |
| `aiCourse` | `integer` | AI 课程 courseId |
| `aiClass` | `integer` | AI 课程 classId |
| `speed` | `number` | 播放倍速，1 到 2 |
| `limit` | `integer` | 每门课程时间限制（分钟，0 不限） |
| `learnOptional` | `boolean` | AI 课程是否学选学资源 |
| `proxy` | `string` | 代理地址 |

三种指定课程的方式任选其一：`courses`、`url`、或 `aiCourse` + `aiClass`。

`limit` 按**视频时长**累计，不是墙上时间。1.5 倍速跑 30 分钟只算 30 分钟视频。

```
zhs_play({ url: "https://studyh5.zhihuishu.com/videoStudy.html#/studyVideo?recruitAndCourseId=..." })
zhs_play({ courses: [1000009084], speed: 1.5 })
```

### zhs_homework

自动做作业。

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `courses` | `integer[]` | 课程 ID 列表 |
| `url` | `string` | 作业链接，自动解析 |
| `type` | `zhidao` \| `ai` \| `auto` | 课程类型 |
| `aiCourse` / `aiClass` | `integer` | AI 课程标识 |
| `noAi` | `boolean` | 不用 AI 模型（随机作答） |
| `noQuestionBank` | `boolean` | 不查题库 |
| `threshold` | `integer` | 满分阈值百分比 0-100 |
| `maxSubmit` | `integer` | 后端重做上限，0 不额外限制重做次数 |
| `allowSubmit` | `boolean` | 允许提交与重做（**需审批**） |
| `proxy` | `string` | 代理地址 |

```
zhs_homework({ allowSubmit: true, url: "https://onlineexamh5new.zhihuishu.com/stuExamWeb.html#/webExamList/dohomework/..." })
```

不提供 `allowSubmit: true` 时会在启动前报错。仅预览听力请使用 `zhs_listening_run`。

### zhs_exam

课程考试。

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `courses` | `integer[]` | 课程 ID 列表 |
| `url` | `string` | 考试链接，自动解析 |
| `type` | `zhidao` \| `ai` \| `auto` | 课程类型 |
| `aiCourse` / `aiClass` | `integer` | AI 课程标识 |
| `noQuestionBank` | `boolean` | 不查题库 |
| `allowSubmit` | `boolean` | 答题后交卷（**需审批，不可撤销**） |
| `proxy` | `string` | 代理地址 |

**默认不交卷。** 仍可能开考、计时和保存答案。`courses` 指定知到课程，AI 考试须同时指定 `aiCourse` 和 `aiClass`，也可以单独使用考试链接。

### zhs_fetch

拉课程和作业列表，用于先摸清账号里有什么。

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `type` | `all` \| `course` \| `homework` | 数据类型，默认 all |
| `proxy` | `string` | 代理地址 |

输出示例：

```
[知到] 1 门课程
  英语交流视听说 (courseId=1000009084)
[Hike] 0 门课程
[AI] 0 门课程
```

### zhs_cache

题库缓存管理。

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `action` | `export` \| `import` | 操作类型 |
| `course` | `integer` | export 时的课程 ID |
| `type` | `zhidao` \| `ai` \| `auto` | export 时的课程类型 |
| `output` | `string` | export 的输出目录 |
| `files` | `string[]` | import 的 JSON 文件路径 |

```
zhs_cache({ action: "export", course: 1000009084, output: "D:/cache" })
zhs_cache({ action: "import", files: ["D:/cache/1000009084.json"] })
```

做过的题导出后换设备导入，可以省掉重复的模型请求。

### zhs_listening_run

听力作业读题、预览、暂存。

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `url` | `string` | 知到作业答题页链接（必填） |
| `mode` | `inspect` \| `preview` \| `draft` | 默认 preview |
| `export` | `boolean` | 导出 questions.json 和音频 |

- `inspect` 只读题目和附件，不调模型
- `preview` 转写并给出答案依据，不写平台
- `draft` 把有依据的答案写入草稿（**需审批**）

### zhs_listening_check

读平台逐题判分。

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `url` | `string` | 作业答题页链接 |
| `tried` | `object` | `{ 题号: ["已试过的选项内容"] }` |
| `verbose` | `boolean` | 返回完整 questions 明细和 plan 文本 |

默认只返回摘要：`total`、`got`、`perfect`、`remainingRedos`、`wrong`（错题号）、
`wrongDetails`（仅错题的选项与已选项）和 `candidates`。满分作业不会把每题选项送进模型上下文。

```
zhs_listening_check({
  url: "...",
  tried: { "2.1": ["About 70 percent", "About 79 percent", "About 57 percent"] }
})
```

### zhs_listening_transcribe

本地 Whisper 转写。

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `files` | `string[]` | 本机音频绝对路径 |
| `model` | `string` | whisper 模型，默认用配置里的 asrModel |

会自动先把音频转成 16kHz 单声道 WAV 再识别。

### zhs_paper

作业流水线。`dump` 导出题目与音频（材料音频在父题 `listenData`）；
`save` 按选项文本保存并可选提交；`reuse` 把旧答案按文本映射到新题目。

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `action` | `dump` \| `save` \| `reuse` | 操作类型 |
| `name` | `string` | dump/save 时精确匹配的作业名，save 省略时处理整个文件 |
| `course` | `integer` | dump/save 限定课程 ID |
| `examId` | `string` | dump/save 限定作业 ID，需同时提供 name |
| `answers` | `string` | save/reuse 的答案 JSON 路径 |
| `papers` | `string` | reuse 的题目 JSON 路径 |
| `out` | `string` | 输出目录或文件；reuse 未指定时默认写到运行目录 `exports/reuse-<UUID>.json` |
| `download` | `boolean` | dump 时是否下载音频 |
| `submit` | `boolean` | save 时是否提交（需审批） |
| `redo` | `boolean` | save 前是否先重置（需审批） |

同名作业无法唯一定位时停止。提交和重置前会核对整份试卷，单独写入草稿可以只提供部分题目。保存失败时停止，之前写入的内容仍可能保留。

`reuse` 的结果写入文件而不打印整份答案 JSON，避免答案全文进入模型上下文。
返回结果会带上 `out` 路径。

### zhs_captcha

验证码自动求解配置。

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `action` | `enable` \| `disable` | 启用或关闭 |
| `fp` | `string` | IRisk 设备指纹；留空则尝试从已保存 cookie `gdxidpyhxdE` 提取 |
| `apiKey` / `baseUrl` / `model` | `string` | 点选验证码用的识图模型；滑块不需要 |

## Token 开销

工具和作业脚本的进度报告使用紧凑 JSON，导出文件保留缩进。`zhs_listening_check` 默认只给摘要和错题，`verbose: true` 返回逐题明细。`job_output` 的输出上限仍为 10,000 字节。

默认过滤 loguru 的 `DEBUG` 行，精简知到 `INFO` 行的时间、模块和行号，保留正文、警告和错误。需要排查日志来源时，在插件配置中设置 `compactLogs: false` 即可保留原始 `INFO` 前缀。

模型 API 侧的省 token：

- 本地转写（`zhs_listening_transcribe` / faster-whisper）不消耗 token，优先使用；
- 本地 editable 后端（配置 `backend` 指向源码目录）会缓存转写与答案到
  `.zhs/cache/listening_transcripts.json` 和 `listening_answers.json`，
  重做/重复预览时同一题不再重复请求模型；
- 后端 `listening_completion` 限制 `max_tokens=400`，提示词也做了精简。

## 参数校验

播放、作业、考试三种工具必须指定一个目标范围。可用非空课程列表、单个链接或完整的 AI 课程和班级组合。

| 参数 | 规则 |
| --- | --- |
| 课程 ID | 正整数 |
| `speed` | 1 到 2 |
| `threshold` | 0 到 100 的整数 |
| `limit` / `maxSubmit` | 非负整数 |
| `url` | 课程链接使用 zhihuishu.com 或其子域名，拒绝空白字符 |
| `type` | 必须在允许的枚举内 |

命令一律用 argv 数组传给子进程，不经过 shell，所以 `;`、`|`、反引号都不会被解释。

## 后台任务

除 `status`、`login`、`check`、`transcribe`、`captcha` 外，其余工具都返回 `jobId`，用 DSH 内置工具管理：

| 工具 | 作用 |
| --- | --- |
| `job_output({ jobId })` | 读进度（`wait: true` 可阻塞等待完成） |
| `job_list()` | 列出所有后台任务 |
| `job_kill({ jobId })` | 取消 |

### 为什么看不到答题过程

`zhs_play`、`zhs_homework`、`zhs_exam` 跑起来是后台任务，**不会主动把进度刷到对话里**。这是设计如此，避免长任务把对话刷满。

任务启动后返回 `jobId`，用它去读：

```
zhs_play({ url: "..." })
→ { status: "started", jobId: "zhs-play-1" }

job_output({ jobId: "zhs-play-1" })
```

输出形如：

```
[知到] 新课程: 英语交流视听说
  章节: Access to success
    课时: Opening-up
      跳过(已完成): Opening-up
    课时: Listening to the World
      跳过(已完成): Listening to the World
```

想等任务跑完再一次性看结果：

```
job_output({ jobId: "zhs-play-1", wait: true })
```

### 输出通道

后端把答题、刷课的详细进度写在 **stderr**（loguru 控制台），把结构化结果写在 stdout。插件两个通道都接到了 `job_output`，所以不会漏信息。

早于 0.3.1 的版本只接了 stdout，表现为任务跑完了却「看不到答题情况」。升级后即可看到。

同一时刻只允许一个知到任务在跑，重复启动会直接报错。
