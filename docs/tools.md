# 全部工具一览

插件把 zhs 后端的 8 个命令包装成 DSH 工具，加上听力作业专用的扩展能力，一共 9 个工具。

## 工具清单

| 工具 | 对应后端 | 写平台数据 | 说明 |
| --- | --- | --- | --- |
| `zhs_listening_status` | — | 否 | 环境与登录自检 |
| `zhs_play` | `play` | 是（上报进度） | 刷视频 |
| `zhs_homework` | `homework` | 视参数 | 自动做作业 |
| `zhs_exam` | `exam` | 视参数 | 课程考试 |
| `zhs_fetch` | `fetch` | 否 | 拉课程/作业列表 |
| `zhs_cache` | `cache` | 否 | 题库缓存导入导出 |
| `zhs_listening_run` | `listen` | 仅 draft 模式 | 听力作业读题/预览/暂存 |
| `zhs_listening_check` | — | 否 | 读逐题判分 |
| `zhs_listening_transcribe` | — | 否 | 本地 Whisper 兜底转写 |

## 权限边界

**只有三处会真正改动平台数据，且都需要审批：**

| 操作 | 触发条件 | 为什么需要审批 |
| --- | --- | --- |
| `zhs_homework` 提交 | `allowSubmit: true` | 会按阈值重做并提交作业 |
| `zhs_exam` 交卷 | `allowSubmit: true` | 交卷不可撤销 |
| `zhs_listening_run` 暂存 | `mode: "draft"` | 会写入作业草稿 |

`zhs_play` 会上报学习进度，但不改变分数，按正常任务处理。

其余工具（`fetch`、`cache`、`check`、`transcribe`、`status`）都是只读或本地操作，不需要审批。

## 典型用法

### 先看有什么课、有什么待办

```
zhs_fetch({ type: "all" })
```

### 刷课

```
zhs_play({ url: "https://studyh5.zhihuishu.com/videoStudy.html#/studyVideo?recruitAndCourseId=..." })
```

或按课程 ID：

```
zhs_play({ courses: [1000009084], speed: 1.5 })
```

`limit` 按**视频时长**累计，不是墙上时间。1.5 倍速跑 30 分钟只算 30 分钟视频。

### 做作业（只答不提交）

```
zhs_homework({ url: "https://onlineexamh5new.zhihuishu.com/stuExamWeb.html#/webExamList/dohomework/..." })
```

加 `allowSubmit: true` 才会按阈值重做并提交，此时会弹审批。

### 考试（默认不交卷）

```
zhs_exam({ courses: [1000009084] })
```

确认答案无误后再加 `allowSubmit: true`。**交卷不可撤销。**

### 题库缓存

把做过的题导出，换设备时导入，避免重复请求模型：

```
zhs_cache({ action: "export", course: 1000009084, output: "D:/cache" })
zhs_cache({ action: "import", files: ["D:/cache/1000009084.json"] })
```

## 听力作业专用流程

这部分是本插件相对后端 CLI 的增量，详见 [workflow.md](./workflow.md)。

| 阶段 | 工具 |
| --- | --- |
| 读题 | `zhs_listening_run({ mode: "inspect", export: true })` |
| 转写预览 | `zhs_listening_run({ mode: "preview" })` |
| 云端转写不可用 | `zhs_listening_transcribe({ files: [...] })` |
| 存草稿 | `zhs_listening_run({ mode: "draft" })` |
| 核对判分 | `zhs_listening_check({ url, tried })` |

## 参数校验

所有参数在 `lib/tasks.js` 里集中校验，不会把用户输入直接拼进 argv：

| 参数 | 规则 |
| --- | --- |
| 课程 ID | 正整数 |
| `speed` | 1 到 2 |
| `threshold` | 0 到 100 的整数 |
| `limit` / `maxSubmit` | 非负整数 |
| `url` | 必须是 http(s) 链接，拒绝换行和制表符 |
| `type` | 必须在允许的枚举内 |

命令一律用 argv 数组传递，不经过 shell，所以 `;`、`|`、反引号都不会被解释。

## 后台任务

除 `status`、`check`、`transcribe` 外，其余工具都返回 `jobId`，用 DSH 内置工具管理：

- `job_output({ jobId })` 读进度
- `job_kill({ jobId })` 取消

同一时刻只允许一个知到任务在跑，重复启动会直接报错。
