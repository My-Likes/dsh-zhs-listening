# 知到作业 API 笔记

这份笔记记录做题过程中实测过的接口行为，重点是**哪些能拿到答案、哪些拿不到**，避免重复踩坑。

## 核心结论

**知到没有「提交前取标准答案」的接口。** 官方只在提交后通过判分接口告诉对错，且不返回正确答案是什么。

## 答题主流程

| 步骤 | 接口 | 说明 |
| --- | --- | --- |
| 1 | `student/getStudentHomework` | 作业列表，`flag=1` 未提交 / `flag=2` 已提交 |
| 2 | `student/doHomework` | 取题目树，返回 `examBase.workExamParts[].questionDtos[]` |
| 3 | `answer/saveStudentAnswer` | 逐题保存，按 `eid` 定位 |
| 4 | `answer/submit` | 提交整卷，返回 `rt.score` |
| 5 | `student/lookHomework` | 回看已提交卷（**不含答案**） |
| 6 | `answer/getStuAnswerInfo` | 逐题判分，返回 `{questionId: {score, answer}}` |

所有请求走 AES-128-CBC 加密的 `secretStr`，密钥在 `config.toml` 的 `[crypto]` 段。

## 题目数据结构

```
examBase
└── workExamParts[]
    └── questionDtos[]
        ├── id           数字型题目 ID（getStuAnswerInfo 的键）
        ├── eid          加密题目 ID（saveStudentAnswer 用）
        ├── questionType {id, name}
        ├── questionOptions[]  {id, content}
        ├── questionDatas[]    音频附件 {url, suffix, interfaceDataId}
        ├── listenId     复合题的材料音频资源 ID
        └── questionChildrens[]  子题
```

**题号规则**：复合题按 `父序号.子序号`（如 `1.1`、`1.2`），单题用父序号（如 `2`）。

**音频位置**（这块最容易漏）：

- 材料音频可能在 `questionDatas`，也可能只在 `listenId`
- 复合题的子题通常只有问题录音，材料在父题
- 有些题（阅读题）材料是题干里的文本，没有音频
- 极少数题（实测第六章第 5 题）**完全没有音频**，只能靠选项排除

## 探测过的「找答案」路径

| # | 路径 | 结果 |
| --- | --- | --- |
| 1 | `answer/getAnswer`、`answer/lookAnswer`、`answer/getCorrectAnswer`、`answer/getRightAnswer`、`student/lookAnswer`、`student/getAnswerAnalysis`、`answer/getQuestionAnswer`、`answer/getAnswerAnalysis`、`student/lookHomeworkAnalysis`、`student/getHomeworkAnswer` | 全部 404 |
| 2 | `answer/getStuAnswerInfoNew` | `API error -1: 获取学生答案异常` |
| 3 | `student/lookHomework` 回看 | `result` / `comments` 恒为 `null` |
| 4 | 前端 JS 静态扫描（14 个文件） | 只命中 jQuery，业务代码在动态 chunk |
| 5 | 页面 XHR 全量监听 | 全页仅 8 个接口，无答案接口，页面上也没有「查看答案」按钮 |
| 6 | 知到内置 AI 解析 `question/analysis/thread/run` | 可用，但只给通用解题思路，不给答案 |

### `isCheckAnswer` 字段

作业列表里有 `isCheckAnswer`（1=可查看答案），容易误认为是答案入口。它控制的是**提交之后**能否查看，不是提交前。

### `chatHome` 接口

`POST https://ai-course-assistant-api.zhihuishu.com/api/v4/ai-assistant/chatHome`

这是知到内置 AI 助手，会真的回答你。但它是通用模型在推理，**不是答案库**。

实测：把第八章 2.1 的听力原文完整喂给它，它分析得头头是道，最后推荐 `About 79 percent`；而平台判分，正确答案是 `More than 43 percent`。

## 平台答案与音频矛盾的情况

实测第八章有两题平台答案和音频原文直接冲突：

| 题 | 原文（5 种解码参数一致） | 平台答案 |
| --- | --- | --- |
| 1.1 | `Email is currently the most popular form of online communication` | Sending messages through social media sites |
| 2.1 | `More than 70% of people use their smartphones to text` | More than 43 percent |

这类题只能靠判分反馈反推。

## 选项顺序随机

答题页明确提示「选择题选项顺序为随机排列」。

**已验证**：连续两次 `doHomework`、以及 `doHomework` 与 `lookHomework` 之间，选项 **id 完全稳定**，但**显示顺序会变**。所以：

- 按 id 保存是安全的
- 按序号保存一定错位
- 比较答案必须用归一化后的**选项文本**

## 重做机制

| 字段 | 含义 |
| --- | --- |
| `backNum` | 总重做次数（通常 3） |
| `isMarking` | 已重做次数 |
| 剩余次数 | `backNum - isMarking` |

重做流程：`student/saveCourseTran` 重置状态 → `doHomework` 重新取题 → 逐题保存 → `submit`。

重置会作废当前得分重新计算，重做前要确认剩余次数够用。

## 登录态

`exam_sso_login` 走 CAS SSO。`CASTGC` cookie 过期会报：

```
CAS SSO 认证失败，请重新登录: zhs login
```

实测有效期约十几小时，过期后必须重新扫码。
