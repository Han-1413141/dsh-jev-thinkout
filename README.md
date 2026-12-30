# JeV Thinkout

**在 DeepSeek Harness 聊天中看到任务进展。** 长回复生成时，JeV 在对应步骤附近显示简短转述和阶段小结。回复结束后，整轮进展自动收成一行，正文留给答案。点击这行可以回看。

默认的本机识别无需 JeV Key，不产生额外的模型请求。插件不改主对话上下文，不向主模型写入提示。DeepSeek 主会话依旧按你的 DSH 设置运行和计费。

| 展开回看转述与阶段小结 | 回答结束后自动折叠 |
| --- | --- |
| ![展开重复扣款复盘的进展和小结](docs/images/thinkout-open.png) | ![进展折叠成一行，保留原生回答](docs/images/thinkout-end.png) |

上图回看一轮虚构的重复扣款复盘。OpenCode 筛选片段，DeepSeek Flash 生成转述。新版本用同一份记录演示展开和折叠。默认的本机模式只用预设词表概括动作和主题，无法还原具体数字、判断或结论。

## 三步启用 Jev 和 Flash 转述

本仓库是社区插件 `dsh-jev-thinkout`，安装包和插件标识为 `dsh-jev-progress`。本版面向 DSH `0.4.0-rc.2` 和 `0.4.1-alpha.1`，支持官方 DeepSeek Flash 和 Pro 渠道。也可只用默认的本机识别。

1. 在 DSH 侧栏打开「插件 → 添加插件」，将 `dsh-jev-progress@0.7.2` 粘贴到「包名或地址」，点击「安装」。装好后在「已安装」中选中 `dsh-jev-progress`，打开「启用插件」。如有重启提示，按提示操作。
2. 新建 Flash 或 Pro 会话，开启思考。点输入框上方 JeV 右侧的调节图标。
3. 阅读发送范围及费用，点「本会话启用 Jev + 付费 Flash」。无需填写 OpenCode Key 即可尝试。看到「JeV · OpenCode」后发送一条任务，例如“重复扣款如何验证修复？只写方案，不执行测试。”

只想看本机进展，完成第 1 步后即可使用。升级、离线安装和命令行用法见[使用指南](docs/user-guide.md)。

OpenCode Jev 1.13 筛选限时免费，DeepSeek Flash 转述单独计费。只有后续候选片段会送去筛选。打开设置不会开启联网，点击启用也不会重发历史对话。服务异常会回到本机。若要停止，在「进度来源」选「本机识别」并确认。

如果安装源还未同步，可在「安装源」中选「npm 官方源」，或从 [GitHub Release](https://github.com/Han-1413141/dsh-jev-thinkout/releases/tag/v0.7.2) 下载 `.tgz`，把文件在 DSH 所在电脑上的完整路径粘贴到「包名或地址」。远程 Web 用户建议使用包名。

## 使用

- **读进展**　输入框上方的单行进度显示当前活动。点击左侧回看历史，点击“流程”查看各轮记录和工作项。没有可靠关系时只展示记录。
- **看转述**　聊天会自动显示提炼后的任务活动。回复结束后，点击“JeV · 进展与阶段小结”展开。没有匹配到具体内容时可能只有简短状态。
- **选来源**　点击调节图标进入“进度来源”。本机识别适合日常使用。需要自然语言转述可选择“本机 + Flash 转述”。也可选 Cloudflare Clef Flash 或 OpenCode Jev 1.13 Free 做筛选。两项都用 DeepSeek Flash 转述，另行计费，即使主回复使用 Pro 也一样。
- **调界面**　打开“进度设置 → 显示”，选“概括”“关键进展”或“详细”。默认按关键动作分行，阶段有新发现时补一两句。小结默认带灰色行内标签，选“原生正文”可去掉标签。切换显示不会增加调用。在“连接与用量”查看辅助调用。隐藏进度条不会停止已经开启的联网处理。

## 隐私与费用

本机模式在宿主上匹配任务主题、阶段和工具事件，缓存有限的进度和用量记录。联网模式需要在当前会话里明确开启。重启插件或释放会话缓存后恢复本机识别，旧设置和已有 Key 不会自动开启联网。

可选的 Flash 转述会向当前 DeepSeek 渠道发送筛选后的片段和必要的近期上下文。默认每轮最多 4 次辅助请求，可改成 2 次或 8 次。[DeepSeek 官方价格](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)按时段和用量计算。

### 两种新筛选服务

| 选择 | 使用条件 | 内容处理 |
| --- | --- | --- |
| [Cloudflare Clef Flash](https://developers.cloudflare.com/workers-ai/models/clef-flash/) | 需 Account ID 和有权限的 Workers AI Token。[每日免费额度](https://developers.cloudflare.com/workers-ai/platform/pricing/)与其他模型共享 | [标准无状态推理承诺零留存](https://developers.cloudflare.com/workers-ai/platform/data-usage/)，存在法律例外，可留运营元数据 |
| [OpenCode Jev 1.13 Free](https://opencode.ai/docs/console/models/) | 可先不填 Key，限时免费，地区和额度可能受限 | [普通推理不保存提示词](https://opencode.ai/legal/privacy-policy)，仍转给上游执行。插件只请求免费型号 |

选中服务并确认后，插件把后续候选片段逐段发给这一家。会先过滤代码块、过长行和常见敏感信息，但无法保证清除所有私密内容。选中的片段、任务类别和近期小结还会发给当前 DeepSeek 渠道，其留存政策单独适用。默认每轮最多筛选 8 次、转述 4 次。任何一步失败即切回本机，除非你重新启用，不会换一家重发。操作和权限见[使用指南](docs/user-guide.md)。

### 旧版 System Duo

旧版选项使用 [System Duo](https://app.vllm-sr.ai/docs/decisions) 筛选任务目标、思考片段及部分工具信息。其[免费额度](https://app.vllm-sr.ai/docs/limits)仅适用于符合[服务条款](https://app.vllm-sr.ai/terms)的成年用户进行非商业研究和评估。[隐私政策](https://app.vllm-sr.ai/privacy)说明会记录请求和响应，可用于训练和公开脱敏数据。JeV 还可以接入 Flash 摘要或 DSH 原生翻译，这两项会额外发送选中内容。请勿对敏感任务启用联网选项。

## 文档与开发

[使用指南](docs/user-guide.md) · [实现说明](docs/architecture.md) · [开发与发布](docs/development.md) · [计费插件接入](integrations/dsh-cost-meter/README.md) · [更新记录](CHANGELOG.md)

```sh
npm ci --ignore-scripts
npm run build
npm test
npm run check:release
npm pack --dry-run
```

测试使用合成样例，不需要真实 Key。客户端源文件在 `web/`，构建产物在 `lib/client.js`。本项目使用 [MIT 许可](LICENSE)，第三方材料见[来源说明](THIRD_PARTY_NOTICES.md)。
