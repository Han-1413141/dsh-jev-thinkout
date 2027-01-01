# JeV Thinkout

**DeepSeek 还在思考，你就能在对话里看到任务进展。**

让 DeepSeek 改代码、排查故障或跑测试，一句「思考中」可能挂上好几分钟。它查到了什么？卡在哪一步？还要不要补充信息？

JeV Thinkout 是 DeepSeek Harness（DSH）的插件，支持官方 Flash 和 Pro。**Jev 筛选关键进展，DeepSeek Flash 把进展转述成中文**，直接显示在当前对话里。

- **任务进行时**，每个关键动作写一行。有新发现时，再补一两句阶段小结。
- **回答结束后**，本轮进展自动折成一行。点开就能回看，下一轮单独记录。

[安装或更新](#安装或更新) · [接入国内 Jev](#接入国内-jev) · [费用和数据去向](#费用和数据去向)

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

## 安装或更新

**初装默认联网。** OpenCode Jev 1.13 Free 限时免费筛选，无需另填 Key，部分地区不可用。候选片段会发给所选服务及其上游。入选片段由当前 DeepSeek 渠道的 Flash 转述，按量计费，即使主对话用 Pro 也是如此。

不希望插件外发片段时，发送任务前打开 **进度设置 → 进度来源 → 停止本会话联网**。

1. 在 DSH 侧栏打开 **插件 → 添加插件**，在「包名或地址」粘贴下面的包名并安装。

   ```text
   dsh-jev-thinkout@0.8.0
   ```

2. 在「已安装」里打开 **启用插件**。如果 DSH 提示重启，按提示操作。
3. 新建 Flash 或 Pro 会话。使用国内渠道时，点 **接入国内 Jev**，按[下方步骤](#接入国内-jev)验证并确认启用。也可以直接选 **沿用 OpenCode**。确认来源后，开启思考并发送任务。

![首次使用时，输入框上方可以选择接入国内 Jev 或沿用 OpenCode](docs/images/jev-welcome.png)

**从旧版升级**也用上面的完整包名。新版刚发布时，部分 DSH 环境只填包名会装到较早的版本。安装后在「已安装」中确认版本为 **0.8.0**。

更改新会话的默认来源不会覆盖已有会话。原来用 OpenCode 的会话需要在该会话中切换。

安装源找不到包时，可将 [GitHub Release](https://github.com/Han-1413141/dsh-jev-thinkout/releases/latest) 中的 `.tgz` 下载到运行 DSH 的电脑，把文件完整路径填到「包名或地址」。[命令行安装与升级](docs/user-guide.md#命令行安装与试用)

## 接入国内 Jev

**OpenCode 提示地区不可用时，点「更换 Jev」。** 也可以直接打开 **进度设置 → 进度来源**，无需先试 OpenCode。

| 我想怎么用 | 选择哪个平台 | 需要准备什么 |
| --- | --- | --- |
| 先用免费额度试一下 | [腾讯云 EdgeOne Makers](https://cloud.tencent.com/document/product/1552/138731) | Makers API Key。内置模型共享免费额度，[仅供技术验证](https://cloud.tencent.com/document/product/1552/132760) |
| 从中国大陆接入 | [七牛云 Modelink](https://docs.modelink.ai/models-capabilities/model-jev) | 已开通 Jev 1.14 的 API Key。按账号结算，请先核对价格 |

选平台 → **获取 API Key** → 粘贴到插件 → **验证并暂存密钥** → **启用 Jev 筛选和付费转述**。验证只发送一句固定测试文本，不发送对话，也不调用 Flash。

想让新会话也用这家，启用前勾选「同时设为本机新会话默认来源」。界面填写的密钥只在本次 DSH 运行期间有效。[申请密钥、长期配置和故障排查](docs/user-guide.md#国内-jev-接入)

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

视频中的这次任务，主回答约 0.548 元，使用了免费的 Jev 筛选，3 次 Flash 转述共约 **0.00184 元**，相当于主任务费用的 **0.34%**。这是按该轮空闲时段的 token 用量估算的，未计入此前两轮未完成的尝试。

**转述 100 次大约多少钱？** 有完整用量记录的 51 次 Flash 转述样本，共消耗 19,515 个未命中缓存的输入 token、30,336 个缓存命中 token 和 3,137 个输出 token。按 2026 年 12 月 30 日的 [DeepSeek 官方单价](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)折算，相同用量下每 100 次转述空闲时约 **0.064 元**，高峰时约 **0.128 元**。一轮对话可能转述多次。以上估算只包含 Flash 转述，主回答及收费渠道的 Jev 筛选费用另计。

Jev 模式默认每轮最多筛选 8 次、转述 4 次。在「连接与用量」里可查实际调用次数。使用第三方渠道时，以该渠道账单为准。

**哪些内容会发出去？** 经过过滤的候选片段会交给所选 Jev 服务及其上游。选中的片段、任务类别和近期小结会发给当前 DeepSeek 渠道。使用国内入口也无法保证全程境内处理或零留存。

- 处理敏感任务前，在 **进度设置 → 进度来源** 点 **停止本会话联网**。隐藏进度条只改变显示。主对话仍按 DSH 配置运行。
- 筛选或转述失败时，本会话自动退回本机，不会把片段转给其他筛选服务。重新启用后只处理后续片段。

<details>
<summary>服务商隐私说明和其他接入方式</summary>

[OpenCode 模型列表](https://opencode.ai/docs/console/models/)可查看 Jev 的免费状态。[国内 Jev 接入指南](docs/user-guide.md#国内-jev-接入)列出了两家平台的凭据、用量和隐私说明。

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
