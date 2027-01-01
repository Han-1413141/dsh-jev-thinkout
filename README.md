# JeV Thinkout

**DeepSeek 还在思考，你就能在对话里看到任务进展。**

让 DeepSeek 排查问题、改代码或跑测试，一等就是几分钟。盯着「思考中」，看不出它查到了什么。展开思考详情，又得自己从长文里找线索。

JeV Thinkout 是 DeepSeek Harness（DSH）的插件，支持 Flash 和 Pro。它从模型的思考中挑出关键进展，用简短的中文显示在当前对话里。你能早点看出方向对不对，决定继续等，还是补充信息。

- **任务进行时**，每个关键动作写一行。有新发现时，再补一两句阶段小结。
- **回答结束后**，本轮进展自动折成一行。点开就能回看，下一轮单独记录。

## 同一段对话，装上插件有什么变化？

> 保存目前版本，按你说的优化，而后继续测试

这轮任务用了 **1 小时 40 分 48 秒**。启用插件后，测试还在跑，就能看到已经通过了多少项。

| DSH 原生答复 | 启用 JeV 后的进展 |
| :--- | :--- |
| 「已保存版本、完成优化，并跑完了新一轮对照测试。」 | 「单元测试结果为 62/64 通过，完整端到端测试仍在运行中……」 |
| ![原生答复列出已存档的版本，并说明对照测试已跑完](docs/images/dsh-native-response.png) | ![展开进展后，可以逐条回看存档、优化和测试的过程](docs/images/jev-thinkout-progress.png) |

两张截图来自同一轮 DSH 对话，点击可查看原图。右图为插件早期版本。

## 视频演示

[▶ 播放 10 秒快放](https://raw.githubusercontent.com/Han-1413141/dsh-jev-thinkout/v0.7.4/docs/images/thinkout-replay.webp) · [下载 30 秒完整版（MP4，1080p）](https://github.com/Han-1413141/dsh-jev-thinkout/releases/download/v0.7.4/JeV-Thinkout.mp4)

[![点击播放快放。Jev 筛选关键进展，Flash 转述，回答结束后自动折叠](https://raw.githubusercontent.com/Han-1413141/dsh-jev-thinkout/refs/heads/main/docs/images/thinkout-replay.webp)](https://raw.githubusercontent.com/Han-1413141/dsh-jev-thinkout/v0.7.4/docs/images/thinkout-replay.webp)

生成一个 SVG 动画网页用了 8 分 36 秒。视频压缩了等待时间，先模拟原生会话，再按实测记录回放 Jev 筛选、Flash 转述和回答结束后自动折叠的过程。

## 在 DSH 里安装

**初次安装时，新会话默认联网。** OpenCode Jev 1.13 Free 筛选限时免费，无需另填 Key。DeepSeek Flash 转述按量计费，即使主会话用 Pro 也是如此。候选片段会发给 OpenCode 及上游，选中片段、任务类别和近期小结会发给当前 DeepSeek 渠道。

1. 打开侧栏 **插件 → 添加插件**，在「包名或地址」粘贴下面的包名，点「安装」。

   ```text
   dsh-jev-thinkout
   ```

2. 在「已安装」里选中这个插件，打开 **启用插件**。如果 DSH 提示重启，按提示操作。
3. 新建 Flash 或 Pro 会话。首次使用时，在输入框上方选 **接入国内 Jev** 或 **沿用 OpenCode**。开启思考，发送任务。

**OpenCode 所在地区不可用？** 点 **更换 Jev**，选腾讯云 EdgeOne（共享免费额度，仅供技术验证）或七牛云 Modelink（大陆接入点，按账户计费）。点「获取 API Key」，粘贴密钥并验证，再确认启用。想让新会话也用这家，启用前勾选「同时设为本机新会话默认来源」。[查看接入步骤和数据去向](docs/user-guide.md#国内-jev-接入)

不想在某次对话中外发片段时，发消息前点进度条右侧的调节图标，选择 **进度来源 → 停止本会话联网**。停止当前会话不会修改新会话的默认来源。要全部停用，请在 DSH 插件页关闭插件。

安装源查不到时，可切换到「npm 官方源」，或从 [GitHub Release](https://github.com/Han-1413141/dsh-jev-thinkout/releases/latest) 下载 `.tgz`，把它在 DSH 所在电脑上的完整路径粘贴到「包名或地址」。命令行安装和升级见[使用指南](docs/user-guide.md)。

## 调整进展和小结

点击输入框上方的调节图标，打开 **进度设置 → 显示**。

- **聊天详细程度**可选「概括」「关键进展」（默认）或「详细」。切换档位不会增加模型调用。
- **小结样式**可选「行内小结」或「原生正文」。切换后，已有记录也会一起变。

| 行内小结（默认） | 原生正文 |
| --- | --- |
| ![行内小结，保留灰色小结标签](docs/images/thinkout-tagged.png) | ![原生正文，去掉小结标签](docs/images/thinkout-plain.png) |

点击「JeV · 进展与阶段小结」可回看本轮记录，也可以用 Tab 选中后按 Enter。点击进度条左侧回看历史，点「流程」查看各轮工作项。

短任务可能只有一条状态。转述来自模型，可能漏掉信息或把计划说成执行结果。判断测试是否通过，请看实际工具回执。

## 费用和数据去向

视频中，主任务约 0.548 元，Jev 筛选免费，3 次 Flash 转述共约 **0.00184 元**，相当于主任务费用的 **0.34%**。这是按该轮空闲时段的 token 用量估算的，未计入此前两轮未完成的尝试。

**转述 100 次大约多少钱？** 有完整用量记录的 51 次 Flash 转述样本，共消耗 19,515 个未命中缓存的输入 token、30,336 个缓存命中 token 和 3,137 个输出 token。按 2026 年 12 月 30 日的 [DeepSeek 官方单价](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)折算，相同用量下每 100 次转述空闲时约 **0.064 元**，高峰时约 **0.128 元**。一轮对话可能转述多次，主回答费用另计。

Jev 模式默认每轮最多筛选 8 次、转述 4 次。在「连接与用量」里可查实际调用次数。使用第三方渠道时，以该渠道账单为准。

**筛选或转述失败时自动退回本机**，本机处理进展不额外收费，也不会改用其他联网服务。旧版留有记录的会话和已停止联网的会话不会随重启自动开启，需要时在「进度来源」重新选择服务并启用。隐藏进度条不会停止联网。主对话仍按 DSH 配置运行。

<details>
<summary>服务商隐私说明和其他接入方式</summary>

[OpenCode 模型列表](https://opencode.ai/docs/console/models/)可查看 Jev 的免费状态。如需切换，在「进度设置 → 进度来源」选择服务。国内接入点也可能转发至上游，不能保证全部在境内处理或零留存。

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
