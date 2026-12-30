# JeV Thinkout

**让 DeepSeek 边思考，边说进展。** 适用于 DeepSeek Harness（DSH）的 Flash 和 Pro 会话。

让 DeepSeek 画一只骑自行车的鹈鹕。等了半天，屏幕上还是「思考中」。它在画车轮，还是在想怎么让两只蹼脚踩准踏板？

这次网页从发出请求到回答完成用了 **8 分 36 秒**。开了 Jev 筛选和 Flash 转述后，等了约 6 秒，聊天里就出现了「正在规划骑行动画与海边场景布局」。随后的小结提到了蹼脚与车轮的联动、海浪和灯塔。

[![约 14 秒快放预览，点击下载 40 秒完整版。先看原生等待，再看 Jev 筛选、Flash 转述和网页成品](https://raw.githubusercontent.com/Han-1413141/dsh-jev-thinkout/main/docs/images/thinkout-replay.webp)](https://github.com/Han-1413141/dsh-jev-thinkout/releases/download/v0.7.3/JeV-Thinkout.mp4)

上方动图快放约 14 秒。[下载 40 秒完整版（MP4，1080p）](https://github.com/Han-1413141/dsh-jev-thinkout/releases/download/v0.7.3/JeV-Thinkout.mp4)

片中用代码重现同一个任务。第一遍模拟收起思考详情后的等待，第二遍按实测进展回放，保留关键转述，压缩了等待时间。

## 两种小结样式

下面是同一段对话的两种显示方式。在 **进度设置 → 显示 → 小结样式** 里切换，已有记录也会跟着变。

| 行内小结（默认） | 原生正文 |
| --- | --- |
| ![行内小结，保留灰色小结标签](docs/images/thinkout-tagged.png) | ![原生正文，去掉小结标签](docs/images/thinkout-plain.png) |

回答结束后，本轮进展自动收成一行。点开可以回看，下一轮单独记录。

## 在 DSH 里安装

1. 打开侧栏 **插件 → 添加插件**，在「包名或地址」粘贴下面的包名，点「安装」。

   ```text
   dsh-jev-thinkout
   ```

2. 在「已安装」里选中这个插件，打开 **启用插件**。如果 DSH 提示重启，按提示操作。
3. 新建 Flash 或 Pro 会话并开启思考。输入框上方出现 JeV 进度条后，就可以发任务了。

默认使用**本机识别**，不用填 Key，插件不额外调用模型。它根据关键词和工具事件显示简短状态，例如「正在梳理实现方案」。

**想看到上面那样的具体转述？** 点进度条右侧的调节图标，阅读「进度来源」里的发送范围和费用，点 **本会话启用 Jev + 付费 Flash**。看到「JeV · OpenCode」后，发送下一条任务。OpenCode 可免 Key 尝试，首次请求时才会连接。

安装源查不到时，可切换到「npm 官方源」，或从 [GitHub Release](https://github.com/Han-1413141/dsh-jev-thinkout/releases/latest) 下载 `.tgz`，把它在 DSH 所在电脑上的完整路径粘贴到「包名或地址」。命令行安装和升级见[使用指南](docs/user-guide.md)。

## 选择想看的内容

- **想少看几行**　进入「进度设置 → 显示」，在「概括」「关键进展」「详细」间切换。默认每个关键动作一行，有新发现时补一两句小结。切换档位不会增加模型调用。
- **想回看刚才的步骤**　点击「JeV · 进展与阶段小结」，或用 Tab 选中后按 Enter。点进度条左侧回看历史，点「流程」查看各轮工作项。

短任务可能只有一条状态。转述来自模型，可能漏掉信息或把计划说成执行结果。判断测试是否通过，请看实际工具回执。

## 费用和数据去向

| 进度来源 | 插件把内容交给谁 | 额外费用 |
| --- | --- | --- |
| 本机识别（默认） | 只在 DSH 所在电脑处理 | 0 元 |
| 本机 + Flash 转述 | 在本机筛选，选中的片段交给当前 DeepSeek 渠道 | Flash 转述费 |
| [OpenCode Jev 1.13 Free](https://opencode.ai/docs/console/models/) + Flash | 候选片段交给 OpenCode 及上游，选中的片段交给 DeepSeek | 筛选限时免费，Flash 转述计费 |
| [Cloudflare Clef Flash](https://developers.cloudflare.com/workers-ai/models/clef-flash/) + Flash | 候选片段交给 Cloudflare，选中的片段交给 DeepSeek | 筛选用 [Workers AI 共享额度](https://developers.cloudflare.com/workers-ai/platform/pricing/)，另计 Flash 转述费 |

**画鹈鹕这一次多花了多少？** 完整生成网页的那一轮，主任务约 0.548 元，Jev 筛选免费，3 次 Flash 转述合计约 0.00184 元，约为主任务费用的 **0.34%**。按本轮空闲时段的 token 用量估算，未计入此前两轮未完成的尝试。

**转述 100 次大约多少钱？** 有完整用量记录的 51 次 Flash 转述样本，共消耗 19,515 个未命中缓存的输入 token、30,336 个缓存命中 token 和 3,137 个输出 token。按 2026 年 12 月 30 日的 [DeepSeek 官方单价](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)折算，相同用量下每 100 次转述空闲时约 **0.064 元**，高峰时约 **0.128 元**。一轮对话可能转述多次，主回答费用另计。

即使主回答用 Pro，辅助转述也用 Flash。Jev 模式默认每轮最多筛选 8 次、转述 4 次。在「连接与用量」里可查实际调用次数。使用第三方渠道时，以该渠道账单为准。

**处理敏感内容时建议留在本机。** 联网只对当前会话后续片段生效，Flash 还会收到任务类别和近期小结。使用 OpenCode 或 Clef 时，筛选或转述失败会自动退回本机。其他模式请主动停止联网。在「进度来源」选择「本机识别」，点击「停止联网，切回本机」。仅隐藏进度条不会停止联网。插件不修改主会话提示词，主会话仍按你的 DSH 配置运行。

<details>
<summary>服务商隐私说明和其他接入方式</summary>

[OpenCode 的隐私政策](https://opencode.ai/legal/privacy-policy)说明普通推理不保存提示词，实际推理仍经过上游。[Cloudflare 的数据使用说明](https://developers.cloudflare.com/workers-ai/platform/data-usage/)列出了标准无状态推理的留存政策、法律例外和运营元数据。Clef Flash 需要 Account ID 和具备 Workers AI 推理权限的 Token。DeepSeek 渠道的留存规则另行适用。

插件会过滤代码块、过长行和部分敏感信息，无法保证去掉全部隐私内容。旧版 [System Duo](https://app.vllm-sr.ai/docs/decisions) 会收到任务目标、思考片段和部分工具信息。[免费额度](https://app.vllm-sr.ai/docs/limits)仅面向符合[条款](https://app.vllm-sr.ai/terms)的成年用户作非商业研究和评估，[隐私政策](https://app.vllm-sr.ai/privacy)允许记录请求和响应、训练及公开脱敏数据。

</details>

## 兼容性与开发

已在 DSH `0.4.0-rc.2` 和 `0.4.1-alpha.1` 上测试。请使用与宿主匹配的 CLI。客户端源码在 `web/`，生成文件在 `lib/client.js`。本地测试无需 API Key。

```sh
npm ci --ignore-scripts
npm run build
npm test
npm run check:release
```

[使用指南](docs/user-guide.md) · [实现说明](docs/architecture.md) · [开发与发布](docs/development.md) · [计费插件接入](integrations/dsh-cost-meter/README.md) · [更新记录](CHANGELOG.md) · [MIT 许可](LICENSE) · [第三方材料](THIRD_PARTY_NOTICES.md)
