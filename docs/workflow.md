# 完整工作流：从读题到满分

这套流程是在 7 份作业上跑通的，最终全部满分。每一步都有明确的失败信号和退路。

## 阶段 0：环境自检

```
zhs_listening_status()
```

要确认三件事：

| 检查项 | 期望 | 不满足时 |
| --- | --- | --- |
| `uv` | 有版本号 | 装 uv，或配 `uvPath` |
| `hasConfigFile` | true | 在运行目录建 `.zhs/config.toml` |
| `hasSavedLoginFile` | true | 跑 `zhs login` 扫码 |

登录态通常十几小时就过期。报 `CAS SSO 认证失败` 时重新扫码。

## 阶段 1：读题，确认能拿到材料

```
zhs_listening_run({ url: "https://onlineexamh5new.zhihuishu.com/stuExamWeb.html#/webExamList/dohomework/...", mode: "inspect", export: true })
```

导出后检查 `questions.json` 里每题的 `material_audio` 和 `question_audio`。

**常见缺口**：

- 复合题材料在父题，子题只有问题录音
- 阅读题材料是题干文本，没有音频
- 少数题完全没音频 —— 这类只能靠选项排除

## 阶段 2：转写

优先用云端接口：

```
zhs_listening_run({ url: "...", mode: "preview", export: true })
```

云端报 `40302`、`429` 或超时时切本地：

```
zhs_listening_transcribe({ files: ["C:/path/audio-01.mp3", "C:/path/audio-02.mp3"] })
```

本地转写要点：

- 先 ffmpeg 转 16kHz 单声道 WAV
- 关键数字句用不同 `beam_size` 反复识别，结果一致才采信
- 首次运行下载模型，国内设 `HF_ENDPOINT=https://hf-mirror.com`

## 阶段 3：作答与校验

每题都要过两道关：

1. **选项唯一匹配**：模型返回的选项文本必须能在题目选项里唯一命中
2. **引文可追溯**：`evidence` 必须逐字出现在原文里

不满足就标为「待确认」，不要猜。`lib/answer.js` 里的 `verifyAnswer` 就是这套规则。

## 阶段 4：保存草稿

```
zhs_listening_run({ url: "...", mode: "draft" })
```

会弹一次审批。确认后按选项内容匹配 id 写入，**不会提交**。

## 阶段 5：核对判分

```
zhs_listening_check({ url: "..." })
```

输出得分、错题号、剩余重做次数。

## 阶段 6：重做收敛（次数有限）

每份作业通常 3 次重做。策略：

```
第 1 轮：按原文作答，提交，读判分
第 2 轮：错题换一个候选，提交，读判分
第 3 轮：用排除法锁定最后的候选，提交
```

`zhs_listening_check` 支持传入已试过的选项，直接给出剩余候选：

```
zhs_listening_check({
  url: "...",
  tried: { "2.1": ["About 70 percent", "About 79 percent", "About 57 percent"] }
})
```

### 次数不够怎么办

- 错题数 > 剩余次数时，优先保证高分题
- 有些题平台答案和原文矛盾（见 `docs/zhidao-api.md`），只能靠判分反推
- 重做会作废当前得分重新计算，操作前确认额度

## 实战记录

7 份作业的最终结果：

| 作业 | 重做前 | 重做次数 | 最终 |
| --- | --- | --- | --- |
| 第二章 | 12/12 | 0 | 12/12 |
| 第三章 | 13/15 | 1 | 15/15 |
| 第四章 | 12/12 | 0 | 12/12 |
| 第五章 | 13/13 | 0 | 13/13 |
| 第六章 | 11.5/13 | 2 | 13/13 |
| 第七章 | 9/10 | 1 | 10/10 |
| 第八章 | 4/10 | 3 | 10/10 |

几个关键教训：

1. **不要凭语感改已经判对的题**。第六章第 2 题我一度把正确答案改错了，重做验证才发现原答案才是对的。
2. **问题录音缺失的题最容易错**。第三章 1.2 / 1.4 都是因为听不到问题原文，只能从选项反推，结果方向搞反。
3. **同一段材料可能对应多个子题**，转写一次复用，但每题的问题不同，不能共用答案。
