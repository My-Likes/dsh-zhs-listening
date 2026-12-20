# DSH 知到工具箱

在 DeepSeek Harness 里操作智慧树 / 知到：**刷课、做作业、考试、管理题库缓存**，以及把听力作业的音频转写成**带原文依据**的答案。

插件把 [My-Likes/zhs](https://github.com/My-Likes/zhs/tree/feat/listening-practice) 的后端能力包装成 DSH 工具，并补上了两件实战中真正卡住人的事：

- **转写不可用时能兜底** —— 云端语音接口被限流时，可另行调用 `zhs_listening_transcribe` 使用本地 faster-whisper。
- **答案对错能闭环** —— 平台没有「提交前看答案」的接口，但会逐题判分。插件读判分、定位错题、用排除法收敛到满分。

## 功能一览

| 能力 | 工具 | 说明 |
| --- | --- | --- |
| 登录 | `zhs_login` | 扫码、密码登录、在线验证与复用本地会话 |
| 验证码 | `zhs_captcha` | 开启滑块自动过码，避免提交频繁被拦 |
| 刷课 | `zhs_play` | 知到 / Hike / AI 课程，支持倍速、时长限制、选学资源 |
| 做作业 | `zhs_homework` | 自动答题，可按阈值重做 |
| 考试 | `zhs_exam` | 课程考试，默认不交卷 |
| 看数据 | `zhs_fetch` | 拉课程列表、作业列表 |
| 题库缓存 | `zhs_cache` | 导出 / 导入，换设备不用重跑模型 |
| 作业流水线 | `zhs_paper` | 导出题目音频、按文本保存、复用旧答案 |
| 听力作业 | `zhs_listening_run` | 读题、转写、预览答案、暂存草稿 |
| 判分核对 | `zhs_listening_check` | 读逐题得分，列出错题和剩余候选 |
| 本地转写 | `zhs_listening_transcribe` | 云端不可用时的兜底 |
| 环境自检 | `zhs_listening_status` | 检查 uv、配置、登录态 |

## 快速开始

### 1. 安装

需要 Node.js 24.9+、Git、uv。

```sh
npx -y @deepseek-ai/dsh@0.2.2-rc.5 plugin --profile web add github:My-Likes/dsh-zhs-listening
```

已用其他 profile 时把 `web` 换成你的 profile 名。装完重启原来的 DSH 服务。

### 2. 登录

日常使用推荐 `zhs_login({ method: "auto" })`。它先在线验证已有会话。有可用会话时直接返回 `ok`，缺失或过期时才会生成二维码。如果验证服务暂时不可用，插件会保留原会话并提示稍后重试。

| 调用 | 适用场景 |
| --- | --- |
| `zhs_login()` 或 `zhs_login({ method: "qr" })` | 首次登录、重新扫码或切换账号 |
| `zhs_login({ method: "auto" })` | 优先复用有效会话，必要时扫码。不会尝试密码 |
| `zhs_login({ method: "session" })` | 只检查本机保存的会话是否有效，不扫码、不改写登录文件 |
| `zhs_login({ method: "password" })` | 使用本机配置的账号密码尝试一次登录 |

**扫码时**，工具生成二维码后立即返回 `qrImagePath`。用知到 APP 扫码确认，再调用 `zhs_listening_status()` 查看 `login.status`。出现 `ok` 表示成功。若需要检查之前保存的会话是否依然有效，使用 `session`。

**密码登录时**，在运行 DSH 的机器上通过本地密钥管理器为服务设置 `ZHS_LOGIN_ACCOUNT` 和 `ZHS_LOGIN_PASSWORD`，重启服务后调用密码模式。不要在聊天里发送账号、密码或 Cookie。两个变量都未设置时，插件读取本机 `.zhs/config.toml` 的 `[login]` 段中的 `account` 和 `password`。配置文件以明文保存密码，请限制访问权限并避免提交到 Git。仅设置一个变量会报错，避免混用两个账号的凭据。

密码登录依赖固定版本后端的验证码验证能力。若当前环境不满足平台验证要求，请改用扫码。插件的 `auto` 选项与后端的 `[login].auto_login` 独立，无需打开后者。

也可以手动在终端登录：

```powershell
$ZhsDir = Join-Path $(if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $HOME ".dsh" }) "zhs-listening"
New-Item -ItemType Directory -Force $ZhsDir | Out-Null
Set-Location $ZhsDir
$Zhs = "git+https://github.com/My-Likes/zhs.git@12b794b738b4d98385a52c471e3dd0e88537c248"
uv tool run --python 3.13 --from $Zhs zhs init
uv tool run --python 3.13 --from $Zhs zhs login --show-in-terminal
```

Linux / macOS 用 `sh` 版本：

```sh
zhs_dir="${DSH_HOME:-$HOME/.dsh}/zhs-listening"
mkdir -p "$zhs_dir" && cd "$zhs_dir"
zhs_package='git+https://github.com/My-Likes/zhs.git@12b794b738b4d98385a52c471e3dd0e88537c248'
uv tool run --python 3.13 --from "$zhs_package" zhs init
uv tool run --python 3.13 --from "$zhs_package" zhs login --show-in-terminal
```

> 如果出现 `CAS SSO 认证失败`，请重新扫码。无需先删除本地登录文件。

### 3. 配置 AI

编辑运行目录下的 `.zhs/config.toml`：

```toml
[ai]
enabled = true
api_key = "你的密钥"
base_url = "https://api.openai.com/v1"
model = "gpt-4o-mini"
```

音频走语音转写接口，题目和选项交给聊天模型。

### 4. 验证

在 DSH 里运行 `zhs_listening_status`，应该看到 `uv` 有版本号、`hasConfigFile` 和 `hasSavedLoginFile` 都是 `true`。

然后试试：

```
zhs_fetch({ type: "course" })
```

正常会输出你的课程列表：

```
[知到] 1 门课程
  英语交流视听说 (courseId=1000009084)
[Hike] 0 门课程
[AI] 0 门课程
```

## 用自然语言驱动

装好之后不需要记参数，直接说就行：

> 看看我这个账号有哪些课，有哪些待办作业

> 帮我把这门课的视频刷完，1.5 倍速

> 列出这门课的待办作业，先不要开始作答

> 导出这门课的题库缓存

听力作业需要先从浏览器复制答题页链接：

> 预览这份作业的答案，给我英文原句依据。链接是……

> 把有依据的答案保存到草稿。链接是……

> 核对这份作业的判分，告诉我哪几题错了。链接是……

## 哪些操作会改动平台数据

下列操作会先申请审批。拒绝后不会启动任务。

| 工具 | 审批范围 |
| --- | --- |
| `zhs_homework` | 仅 `allowSubmit: true` 可启动。后端会尝试提交，还可能重置已有成绩、重做多份作业 |
| `zhs_exam` | 可能开考并保存答案。仅 `allowSubmit: true` 会交卷，交卷不可撤销 |
| `zhs_play` | 上报学习进度 |
| `zhs_paper` | `save` 写入草稿，`redo` 和 `submit` 还会重置或提交 |
| `zhs_listening_run` | `mode: "draft"` 写入草稿 |

**普通作业后端没有只读模式。** `maxSubmit: 0` 表示不额外限制重做次数。只需要预览听力作业时，请使用 `zhs_listening_run` 的 `preview` 模式。播放、作业和考试必须指定一个目标范围，不能只传速度、阈值或类型。

参数校验集中在 `lib/tasks.js`，命令一律用 argv 数组传给子进程、不经过 shell，所以 `;`、`|`、反引号都不会被解释成命令。

## 三个实战结论

这三条是踩过坑之后总结的，能省掉大量返工。

### 1. 选项顺序每次都会变，必须按内容匹配

答题页明确写着「选择题选项顺序为随机排列」。**按序号保存答案一定错位。** 插件一律用归一化后的选项文本去匹配选项 id，只有唯一命中才写入。

### 2. 提交前拿不到标准答案

作业列表有个 `isCheckAnswer` 字段，看着像答案开关，其实控制的是**提交之后**能否查看。实测这些路径都走不通：

| 尝试 | 结果 |
| --- | --- |
| `answer/getAnswer`、`lookAnswer`、`getCorrectAnswer` 等 10 个候选路径 | 全部 404 |
| `lookHomework` 回看已提交卷 | 只有题干和选项，`result` 恒为 `null` |
| 前端 JS 静态扫描 | 业务代码在动态 chunk 里，无答案接口 |
| 页面 XHR 监听 | 全页仅 8 个接口，没有「查看答案」按钮 |

知到内置 AI 的 `chatHome` 接口确实会回答你，但**不可靠**：实测把听力原文完整喂给它，它仍然推荐了错误选项。它是通用模型在推理，不是答案库。

### 3. 用判分反馈收敛，而不是靠猜

`getStuAnswerInfo` 会逐题返回得分，配合每份作业的重做额度（通常 3 次）：

1. 按原文作答并提交
2. 读判分，精确定位错题
3. 对错题用排除法，下一轮锁定答案

把试过的选项传给 `zhs_listening_check`，它会返回还没试过的候选：

```
zhs_listening_check({
  url: "...",
  tried: { "2.1": ["About 70 percent", "About 79 percent"] }
})
```

### 一个反直觉的现象

有些题的**平台答案与音频原文矛盾**。实测第八章：

| 题 | 音频原文（5 种解码参数一致） | 平台答案 |
| --- | --- | --- |
| 1.1 | `Email is currently the most popular form of online communication` | Sending messages through social media sites |
| 2.1 | `More than 70% of people use their smartphones to text` | More than 43 percent |

这类题靠「读原文 / 问 AI」都会答错，**只能靠判分反馈反推**。这也是重做次数要省着用的原因。

## 本地转写兜底

云端转写被限流（常见错误码 `40302`、`429`）时：

```
zhs_listening_transcribe({ files: ["C:/path/audio-01.mp3"] })
```

插件先用 ffmpeg 转成 16kHz 单声道 WAV，再用 faster-whisper 识别。

依赖：

- `ffmpeg` 在 PATH 中，或用 `ffmpegPath` 指定绝对路径
- uv 能安装 `faster-whisper`；国内建议设 `HF_ENDPOINT=https://hf-mirror.com`

首次运行会下载模型。默认 `small.en` 约 500MB，可用 `asrModel` 改成 `tiny.en` 提速。

## 配置项

在 profile 的 Cordis 配置里覆盖插件 ID `zhs-listening` 的设置。

配置表：

| 配置 | 默认值 | 说明 |
| --- | --- | --- |
| `dataDir` | DSH 主目录下的 `zhs-listening` | 运行目录 |
| `backend` | 固定 Git 提交 | 后端来源；本地源码目录用 `--with-editable`，Git 提交用 `uv tool run --from` |
| `uvPath` | `uv` | uv 可执行文件 |
| `transcriptionModel` | 空（用后端默认） | 支持音频输入的聊天模型 |
| `ffmpegPath` | `ffmpeg` | 本地转写用的 ffmpeg |
| `asrDir` | `<dataDir>/asr` | 本地模型与临时 WAV |
| `asrModel` | `small.en` | whisper 模型规格 |
| `qrImageDir` | `<dataDir>` | 登录二维码保存目录（沙箱写不了运行目录时改到工作区） |
| `compactLogs` | `true` | 精简普通 INFO 前缀。设为 `false` 可查看原始时间和来源 |
| `timeoutSeconds` | 900 | 单次任务超时，30-3600 |

**如果你的网关不提供 `/audio/transcriptions`**，指定一个支持音频输入的聊天模型即可，后端会自动回退：

```yaml
- insert:
    - id: zhs-listening
      name: dsh-zhs-listening
      config:
        transcriptionModel: qwen3.8-omni-flash
```

后端来源可用环境变量 `ZHS_BACKEND` 覆盖，默认固定到已发布的 Git 提交，保证可复现。

## 验证码自动过码

提交作业太频繁时，平台会弹**滑块验证**，此时 `homework_do` 会失败。开启自动过码即可继续：

```
zhs_captcha({ action: "enable", fp: "<190 字符的指纹>" })
```

`zhs_login` 成功后会自动尝试提取并写入，多数情况不用手动传。

### fp 从哪来

fp 是易盾的 IRisk 设备指纹，**只能从浏览器采集**，就是 cookie `gdxidpyhxdE` 的值，需要 `decodeURIComponent` 解码：

```js
decodeURIComponent(document.cookie.match(/gdxidpyhxdE=([^;]+)/)[1])
```

校验规则：长度 150-260（通常 190）、尾段是 `:13位毫秒时间戳`、不含 `%`。

fp 会过期，失效后重新采集即可。

### 两种验证码的区别

| 类型 | 识别方式 | 额外依赖 |
| --- | --- | --- |
| 滑块 | OpenCV 边缘匹配找缺口 | 无（只需 `opencv-python-headless`） |
| 点选 | 视觉模型识图 | `apiKey` + 支持图片输入的 `model` |

作业场景实测弹的是**滑块**，所以配好 fp 就够用，不需要识图模型：

```sh
uv run --python 3.13 --no-project --with opencv-python-headless --with numpy ...
```

关闭过码回到「遇验证码停止」的旧行为：

```
zhs_captcha({ action: "disable" })
```

## 本地转写诊断

`zhs_listening_transcribe` 会保留每段的时长与正文，并在 `warnings` 里列出空正文、时长缺失、词密度异常和已观察到的可疑片段。警告只表示需要核对，不代表题目不可解或内容已证实错误。需要重新检查时，先看具体音频，不要重复调用模型或把正文套到另一道题上。诊断不改变转写正文，也不会自动保存答案。

## 作业流水线

`zhs_paper` 把「导出 → 转写 → 作答 → 判分 → 重做」串起来，换账号或批量处理时最省事。

### 导出题目与音频

```
zhs_paper({ action: "dump", name: "第一章单元测试", download: true })
```

产物是 `questions.json` 加音频文件。通过 `media[].file` 查找本地文件，同一地址只下载一次。同名作业需用 `course`（课程 ID）或 `examId`（作业 ID）区分。**材料音频藏在父题的 `listenData`**，不在 `questionDatas` —— 这一点最容易漏，漏了就只有问题录音、没有短文。

### 复用旧答案

换账号时，把上一个账号验证过的答案按选项文本映射过来：

```
zhs_paper({ action: "reuse", answers: "old.json", papers: "papers.json", out: "reuse.json" })
```

选项顺序会变，所以只按文本比对（并且忽略空格差异，容忍平台把 `They` 拆成 `T hey`）。返回里会列出对不上的题，那些需要重新处理。

### 保存与提交

```
zhs_paper({ action: "save", name: "第三章单元测试", answers: "reuse.json", submit: true })
```

`save` 按名称精确匹配，省略名称时处理答案文件里的全部作业。单独保存草稿可以只提供部分题目。重置或提交要求整卷答案齐全，匹配失败时停止。已写入的草稿和成功执行的重置无法自动回滚。该完整性检查仅适用于 `zhs_paper`，`zhs_homework` 由独立后端执行。

### 也可以直接跑脚本

`scripts/` 下的脚本都能独立执行，适合调试：

```sh
uv run --python 3.13 --no-project --with <backend> python scripts/check_homework.py --name 第一章单元测试
```

| 脚本 | 作用 |
| --- | --- |
| `zhs_common.py` | 公共逻辑：题目编号、选项匹配、判分读取 |
| `check_homework.py` | 读逐题判分 |
| `dump_paper.py` | 导出题目与音频 |
| `save_answers.py` | 按文本保存答案 |
| `reuse_answers.py` | 复用旧答案 |
| `transcribe_dir.py` | 批量本地转写 |
| `enable_captcha.py` | 写验证码配置 |
| `login_qr.py` | 扫码、密码登录和在线会话校验 |

## 省 token 设计

一次完整的听力作业流程会碰到两类开销：**模型 API 计费**和**工具输出进入对话上下文**。两者都做了收敛。

### 对话上下文

| 做法 | 效果 |
| --- | --- |
| 工具输出和作业脚本的进度报告使用紧凑 JSON | 保留所有字段。导出的 JSON 文件仍保留缩进 |
| `zhs_listening_check` 默认只回摘要 + 错题明细 | 满分作业不再把每题选项都送回模型 |
| `job_output` 单次上限 24 KB → 10 KB | 长任务不会把整段日志灌进上下文 |
| 过滤 `DEBUG`，精简知到 `INFO` 日志前缀 | 保留消息正文、警告和错误。排查时可设置 `compactLogs: false` |
| `zhs_paper` 的 reuse 结果写入文件 | 不再把整份答案 JSON 打到 stdout |
| 工具描述精简 | 工具定义常驻系统提示，缩短即省每轮开销 |

默认判分会先统计整卷成绩，再由 Python 只传错题明细给插件。传入 `tried` 或 `verbose: true` 时仍读取所有题目，确保可查已答对题的选项。需要完整明细时可调用

```
zhs_listening_check({ url: "...", verbose: true })
```

### 本地处理

`zhs_paper` 的 `reuse` 仅需 Python 标准库。uv 已有 Python 3.13 时可以离线复用答案。`zhs_listening_transcribe` 在同一批内只识别一次字节相同的 WAV，每个输入仍有独立结果路径和对应文本。不同批次不复用识别结果。

### 模型 API

| 做法 | 效果 |
| --- | --- |
| 优先本地转写（faster-whisper） | 转写完全不消耗 token |
| 转写按音频内容哈希缓存 | 同一段材料跨题、跨轮只转写一次 |
| 答案按「材料+问题+选项+模型」哈希缓存 | 重做、重复预览时同一题不再请求模型 |
| 提示词精简到 192 字 | 原来 236 字，每题都发 |
| `max_tokens=400` 限制输出 | 答案只需一个 JSON，不需要长解释 |

缓存落在运行目录的 `.zhs/cache/`：

- `listening_transcripts.json`：音频哈希 → 转写文本
- `listening_answers.json`：题目哈希 → 答案

删掉这两个文件即可强制重新计算。

### 关于后端来源

`backend` 指向本地源码目录时，插件用 `uv run --with-editable` 调用，改动立即生效；
指向 Git 提交时用 `uv tool run --from`，可复现，但 `uv` 会缓存已构建的环境，
改后端源码不会生效（要等新提交，或临时改用本地目录）。

当前固定的提交（`12b794b`）在省 token 改动（转写/答案按内容哈希缓存、`max_tokens=400`、
精简提示词）之上，补齐了考试实战里暴露的几处问题：

- 已开考但未到个人截止时间的考试会被处理（原先一经开考就被排除）
- 已完成考试用 `flag=2` 查询（`flag=0` 服务端固定返回空）
- `doExam` 返回 `msg=3` 时自动获取并识别开考验证码，通过后重新取卷
- 阅读材料题（无音频）不再误入听力分支；带材料音频的复合题按听力处理

交卷后平台会关闭试卷查看，只能取到总分与本人作答，拿不到逐题对错。

## 常见问题

**登录时看不到二维码**

zhs 后端是纯命令行工具，本身不会弹窗。用 `zhs_login` 工具登录，二维码会保存成图片并返回路径，直接看图片即可。

如果你在终端里手动跑 `zhs login`，要加 `--show-in-terminal` 才会把二维码打印到终端；否则只保存图片，需要自己打开。

**看不到答题过程**

`zhs_play`、`zhs_homework`、`zhs_exam` 都是后台任务，进度不会主动刷到对话里。任务启动后返回 `jobId`，用 `job_output({ jobId })` 读取：

```
zhs_play({ url: "..." })
→ { status: "started", jobId: "zhs-play-1" }

job_output({ jobId: "zhs-play-1" })
→ 逐行输出当前在刷哪个课时、跳过哪些已完成
```

想等它跑完再一次性看结果，用 `job_output({ jobId, wait: true })`。

后端的进度日志走 stderr，插件已经把它接到 `job_output` 的 stderr 通道，所以答题、刷课的细节都能看到。

**报 `CAS SSO 认证失败`**

登录态过期，重新调用 `zhs_login`。

**提交作业时反复失败，日志显示「服务端要求验证码」**

平台弹了滑块。按上面的「验证码自动过码」配好 fp 即可。

**报 `captcha.enabled = true，但 captcha.api_key / captcha.model 未配置`**

后端启动自检要求点选模式的模型配置。实际弹的是滑块时，填任意非空值让自检通过即可，滑块走 OpenCV 不调用模型。

**过码时日志报 `所选 API Key 已失效`**

点选分支用到了失效的识图 Key。若平台弹的是滑块，这条警告不影响结果；若确实要点选，换成有效的视觉模型 Key。

**报 `Permission denied: .../.zhs/logs/zhs_*.log`**

后端要往运行目录写日志，被沙箱拦了。把 DSH 的沙箱模式调到 `danger-full-access`，或把运行目录指到工作区内：

```yaml
config:
  dataDir: D:/work/zhs-run
```

**转写报 `40302` 或 `429`**

网关限流。等一段时间，或改用 `zhs_listening_transcribe` 本地转写。

**`zhs_listening_run` 报「作业未返回可识别的题目」**

通常是登录态失效，或这份作业有当前模式读不了的非音频附件。先用 `mode: "inspect"` 看看能读到什么。

**后台任务卡住**

`job_kill({ jobId })` 取消。同一时刻只允许一个知到任务运行，重复启动会直接报错。

## 文档

| 文档 | 内容 |
| --- | --- |
| [docs/tools.md](docs/tools.md) | 全部工具的参数、权限边界、典型用法 |
| [docs/workflow.md](docs/workflow.md) | 从读题到满分的完整流程，含 7 份作业的实战记录 |
| [docs/zhidao-api.md](docs/zhidao-api.md) | 实测的接口行为，哪些能拿到答案、哪些拿不到 |

## 开发

```sh
npm test
npm run test:py
```

两组测试分别覆盖插件入口和 Python 脚本。登录、审批和平台操作使用模拟数据，无需真实账号。

## 许可

本仓库是 MIT 许可的独立插件，所调用的 ZHS 项目沿用自己的许可。封装形式参考 [dsh-fif-oral](https://github.com/Piggywu981/dsh-fif-oral)。
