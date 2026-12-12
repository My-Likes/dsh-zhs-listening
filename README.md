# DSH 知到工具箱

在 DeepSeek Harness 里操作智慧树/知到：刷课、做作业、考试、管理题库缓存，以及把听力作业的音频转写成**带原文依据**的答案。插件把 [My-Likes/zhs](https://github.com/My-Likes/zhs/tree/feat/listening-practice) 的后端能力包装成 DSH 工具。

除了「刷」和「答」，这个插件还解决了两件实战中真正卡住人的事：

- **转写不可用时能兜底**：云端语音接口被限流时，用本地 faster-whisper 继续工作。
- **答案对错能闭环**：平台没有「提交前看答案」的接口，但会逐题判分。插件读取判分结果，定位错题，配合重做额度用排除法收敛到满分。

## 安装

环境需要 Node.js 24.9+、Git 和 uv。DSH Web 版可用以下命令安装，安装后重启原来的 DSH 服务。

```sh
npx -y @deepseek-ai/dsh@0.2.2-rc.5 plugin --profile web add github:My-Likes/dsh-zhs-listening
```

已用其他 DSH profile 时，把 `web` 换成你的 profile 名。如果 DSH 跑在服务器上，uv 和下面的登录步骤也要在服务器上执行，并使用运行 DSH 的同一个用户。

## 首次登录

在 DSH 对话里运行 `zhs_listening_status` 可以确认运行目录。默认目录是 DSH 主目录下的 `zhs-listening`。在这个目录初始化配置，再用知到 APP 扫描终端上的二维码。

Windows PowerShell

```powershell
$DshDir = $(if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $HOME ".dsh" })
$ZhsDir = Join-Path $DshDir "zhs-listening"
New-Item -ItemType Directory -Force $ZhsDir | Out-Null
Set-Location $ZhsDir
$Zhs = "git+https://github.com/My-Likes/zhs.git@7a8cb121ee2eaf73dce72afef2a0751296a57a7c"
uv tool run --python 3.13 --from $Zhs zhs init
uv tool run --python 3.13 --from $Zhs zhs login --show-in-terminal
```

Linux 或 macOS

```sh
zhs_dir="${DSH_HOME:-$HOME/.dsh}/zhs-listening"
mkdir -p "$zhs_dir"
cd "$zhs_dir"
zhs_package='git+https://github.com/My-Likes/zhs.git@7a8cb121ee2eaf73dce72afef2a0751296a57a7c'
uv tool run --python 3.13 --from "$zhs_package" zhs init
uv tool run --python 3.13 --from "$zhs_package" zhs login --show-in-terminal
```

登录态通常只有十几小时，过期后 `zhs_listening_run` 会报 `CAS SSO 认证失败`，重新扫码即可。

## 配置 AI

在运行目录的 `.zhs/config.toml` 里配置：

```toml
[ai]
enabled = true
api_key = "你的密钥"
base_url = "https://api.openai.com/v1"
model = "gpt-4o-mini"
```

音频由语音转写接口处理，题目、转写和选项交给聊天模型。登录文件和接口密钥只保留在运行目录里。

**关于转写模型**：默认 `--transcription-model gpt-transcribe` 走 OpenAI 的 `/audio/transcriptions`。如果你的网关不提供该端点，可以在插件配置里指定一个支持音频输入的聊天模型，后端会自动回退到 chat 音频通道：

```yaml
- insert:
    - id: zhs-listening
      name: dsh-zhs-listening
      config:
        transcriptionModel: qwen3.8-omni-flash
```

## 在 DSH 里使用

从浏览器打开知到作业的答题页，复制页面链接，然后在 DSH 里说：

> 检查这个知到作业能不能读到听力和选项，导出到文件。链接是……

> 预览这份作业的答案，给我英文原句依据。链接是……

> 把有依据的答案保存到草稿。链接是……

> 核对这份作业的判分，告诉我哪几题错了。链接是……

除了听力作业，刷课、作业、考试、数据获取也都能用自然语言驱动：

> 看看我这个账号有哪些课，有哪些待办作业

> 帮我把这门课的视频刷完，1.5 倍速

> 这门课的作业帮我做一下，先不要提交

> 导出这门课的题库缓存

### 工具清单

| 工具 | 功能 |
| --- | --- |
| `zhs_listening_status` | 环境与登录自检 |
| `zhs_play` | 刷视频（知到 / Hike / AI 课程） |
| `zhs_homework` | 自动做作业 |
| `zhs_exam` | 课程考试 |
| `zhs_fetch` | 拉课程和作业列表 |
| `zhs_cache` | 题库缓存导入导出 |
| `zhs_listening_run` | 听力作业读题 / 预览 / 暂存草稿 |
| `zhs_listening_check` | 读逐题判分，定位错题 |
| `zhs_listening_transcribe` | 本地 Whisper 兜底转写 |
| `job_output`、`job_list`、`job_kill` | 读取、列出或停止后台任务 |

完整参数和权限说明见 [docs/tools.md](docs/tools.md)。

### 什么操作会改动平台数据

只有三处，而且都需要审批：

| 操作 | 触发条件 |
| --- | --- |
| 作业提交与重做 | `zhs_homework` 传 `allowSubmit: true` |
| 交卷 | `zhs_exam` 传 `allowSubmit: true`（**不可撤销**） |
| 写入草稿 | `zhs_listening_run` 传 `mode: "draft"` |

其余工具都是只读或本地操作。`zhs_play` 会上报学习进度，但不改分数。

默认模式是 `preview`。用 `export: true` 可把音频和 `questions.json` 写入导出目录。单独的问题音频读取失败或模型找不到依据时，对应题目会标明原因。核对草稿后可在知到页面手动提交。


## 三个实战结论

这三条是踩过坑之后总结的，能省掉大量返工。

### 1. 选项顺序每次都会变，必须按内容匹配

平台在答题页明确写着「选择题选项顺序为随机排列」。**任何按序号保存答案的做法都会错位。** 插件一律用归一化后的选项文本去匹配选项 id，只有唯一命中才写入。

### 2. 提交前拿不到标准答案

作业列表有个 `isCheckAnswer` 字段，看着像答案开关，其实控制的是**提交之后**能否查看。实测这些路径都走不通：

| 尝试 | 结果 |
| --- | --- |
| `answer/getAnswer`、`lookAnswer`、`getCorrectAnswer` 等 10 个候选路径 | 全部 404 |
| `lookHomework` 回看已提交卷 | 只有题干和选项，`result` 恒为 `null` |
| 前端 JS 静态扫描 | 业务代码在动态 chunk 里，无答案接口 |
| 页面 XHR 监听 | 全页仅 8 个接口，没有「查看答案」按钮 |

知到内置 AI 的 `chatHome` 接口确实会给你答案，但**不可靠**：实测把听力原文完整喂给它，它仍然推荐了错误选项。它是通用模型在推理，不是答案库。

### 3. 用判分反馈收敛，而不是靠猜

`getStuAnswerInfo` 会逐题返回得分，配合每份作业的重做额度（通常 3 次），可以：

1. 按原文作答并提交
2. 读判分，精确定位错题
3. 对错题用排除法，下一轮锁定答案

`zhs_listening_check` 就是干这个的。把试过的选项传进去，它会返回还没试过的候选：

```
zhs_listening_check({
  url: "...",
  tried: { "2.1": ["About 70 percent", "About 79 percent"] }
})
```

### 一个需要注意的现象

有些题的**平台答案与音频原文矛盾**。实测第八章：

| 题 | 音频原文（5 种解码参数一致） | 平台答案 |
| --- | --- | --- |
| 1.1 | `Email is currently the most popular form of online communication` | Sending messages through social media sites |
| 2.1 | `More than 70% of people use their smartphones to text` | More than 43 percent |

这类题靠「读原文 / 问 AI」都会答错，**只能靠判分反馈反推**。这也是为什么重做次数要省着用。

## 本地转写兜底

云端转写被限流（常见错误码 `40302`）时，用本地 Whisper：

```
zhs_listening_transcribe({ files: ["C:/path/audio-01.mp3"] })
```

插件会先用 ffmpeg 转成 16kHz 单声道 WAV，再用 faster-whisper 识别。首次运行会下载模型（默认 `small.en`，约 500MB），可通过 `asrModel` 改成 `tiny.en` 加速。

依赖：

- `ffmpeg` 在 PATH 中，或用 `ffmpegPath` 指定绝对路径
- uv 能安装 `faster-whisper`（国内可设 `HF_ENDPOINT=https://hf-mirror.com`）

## 可选配置

可在当前 profile 的 Cordis 配置中覆盖插件 ID `zhs-listening` 的设置。

| 配置 | 默认值 | 说明 |
| --- | --- | --- |
| `dataDir` | DSH 主目录下的 `zhs-listening` | 运行目录 |
| `uvPath` | `uv` | uv 可执行文件 |
| `transcriptionModel` | 空（用后端默认） | 支持音频输入的聊天模型 |
| `ffmpegPath` | `ffmpeg` | 本地转写用的 ffmpeg |
| `asrDir` | `<dataDir>/asr` | 本地模型和临时 WAV |
| `asrModel` | `small.en` | whisper 模型规格 |
| `timeoutSeconds` | 900 | 单次任务超时 |

后端来源可用环境变量 `ZHS_BACKEND` 覆盖，默认固定到已发布的 Git 提交，保证可复现。

## 开发

```sh
npm test
```

覆盖插件注册、参数校验、任务取消、草稿确认，以及选项归一化、复合题编号、判分汇总、排除法、答案校验等纯逻辑。

## 许可

本仓库是 MIT 许可的独立插件，所调用的 ZHS 项目沿用自己的许可。封装形式参考 [dsh-fif-oral](https://github.com/Piggywu981/dsh-fif-oral)。
