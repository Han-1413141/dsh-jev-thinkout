# JeV Thinkout

**让 DeepSeek 边思考，边说进展。** 适用于 DeepSeek Harness（DSH）的 Flash 和 Pro 会话。

让 DeepSeek 画一只骑自行车的鹈鹕。等了半天，屏幕上还是「思考中」。它在画车轮，还是在想怎么让两只蹼脚踩准踏板？

这次网页从发出请求到回答完成用了 **8 分 36 秒**。任务开始约 6 秒后，聊天里就出现了「正在规划骑行动画与海边场景布局」。随后的小结提到了蹼脚与车轮的联动、海浪和灯塔。

[![约 10 秒快放预览，点击下载 30 秒完整版。先看原生等待，再看 Jev 筛选、Flash 转述和网页成品](https://raw.githubusercontent.com/Han-1413141/dsh-jev-thinkout/main/docs/images/thinkout-replay.webp)](https://github.com/Han-1413141/dsh-jev-thinkout/releases/download/v0.7.4/JeV-Thinkout.mp4)

上方动图快放约 10 秒。[下载 30 秒完整版（MP4，1080p）](https://github.com/Han-1413141/dsh-jev-thinkout/releases/download/v0.7.4/JeV-Thinkout.mp4)

片中用代码重现同一个任务。第一遍模拟收起思考详情后的等待，第二遍按实测进展回放，保留关键转述，压缩了等待时间。

## 两种小结样式

下面是同一段对话的两种显示方式。在 **进度设置 → 显示 → 小结样式** 里切换，已有记录也会跟着变。

| 行内小结（默认） | 原生正文 |
| --- | --- |
| ![行内小结，保留灰色小结标签](docs/images/thinkout-tagged.png) | ![原生正文，去掉小结标签](docs/images/thinkout-plain.png) |

回答结束后，本轮进展自动收成一行。点开可以回看，下一轮单独记录。

## 在 DSH 里安装

**启用前先看费用与发送范围。** 新会话默认由 OpenCode Jev 1.13 Free 筛选，限时免费，无需填写 Key。候选片段会发给 OpenCode 及上游。选中片段、任务类别和近期小结发给当前 DeepSeek 渠道，由 Flash 转述，按量另行计费。

1. 打开侧栏 **插件 → 添加插件**，在「包名或地址」粘贴下面的包名，点「安装」。

   ```text
   dsh-jev-thinkout
   ```

2. 在「已安装」里选中这个插件，打开 **启用插件**。如果 DSH 提示重启，按提示操作。
3. 新建 Flash 或 Pro 会话，开启思考。输入框上方会显示「Jev 限时免费筛选 · Flash 付费转述」。直接发出任务即可。

不想在某次对话中外发片段时，发消息前点进度条右侧的调节图标，选择 **停止本会话联网**。其他新会话仍默认开启。要全部停用，请在 DSH 插件页关闭插件。

安装源查不到时，可切换到「npm 官方源」，或从 [GitHub Release](https://github.com/Han-1413141/dsh-jev-thinkout/releases/latest) 下载 `.tgz`，把它在 DSH 所在电脑上的完整路径粘贴到「包名或地址」。命令行安装和升级见[使用指南](docs/user-guide.md)。

## 选择想看的内容

- **想少看几行**　进入「进度设置 → 显示」，在「概括」「关键进展」「详细」间切换。默认每个关键动作一行，有新发现时补一两句小结。切换档位不会增加模型调用。
- **想回看刚才的步骤**　点击「JeV · 进展与阶段小结」，或用 Tab 选中后按 Enter。点进度条左侧回看历史，点「流程」查看各轮工作项。

短任务可能只有一条状态。转述来自模型，可能漏掉信息或把计划说成执行结果。判断测试是否通过，请看实际工具回执。

## 费用和数据去向

| 进度来源 | 插件把内容交给谁 | 额外费用 |
| --- | --- | --- |
| [OpenCode Jev 1.13 Free](https://opencode.ai/docs/console/models/) + Flash（默认） | 候选片段发给 OpenCode 及上游，选中后由 DeepSeek 转述 | 筛选限时免费，Flash 转述计费 |
| 本机兜底 | 插件仅在本机处理进展 | 0 元 |

**画鹈鹕这一次多花了多少？** 完整生成网页的那一轮，主任务约 0.548 元，Jev 筛选免费，3 次 Flash 转述合计约 0.00184 元，约为主任务费用的 **0.34%**。按本轮空闲时段的 token 用量估算，未计入此前两轮未完成的尝试。

**转述 100 次大约多少钱？** 有完整用量记录的 51 次 Flash 转述样本，共消耗 19,515 个未命中缓存的输入 token、30,336 个缓存命中 token 和 3,137 个输出 token。按 2026 年 12 月 30 日的 [DeepSeek 官方单价](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)折算，相同用量下每 100 次转述空闲时约 **0.064 元**，高峰时约 **0.128 元**。一轮对话可能转述多次，主回答费用另计。

即使主回答用 Pro，辅助转述也用 Flash。Jev 模式默认每轮最多筛选 8 次、转述 4 次。在「连接与用量」里可查实际调用次数。使用第三方渠道时，以该渠道账单为准。

**筛选或转述失败时自动退回本机**，不会改用其他联网服务。旧版留有记录的会话和已停止联网的会话不会随重启自动开启，需要时在「进度来源」点「启用 Jev + 付费 Flash」。隐藏进度条不会停止联网。主对话仍按 DSH 配置运行。

<details>
<summary>服务商隐私说明和其他接入方式</summary>

如需手动选择其他来源，可展开「进度设置 → 进度来源 → 其他设置」。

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
