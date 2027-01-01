# 开发与发布

## 环境

- 使用 Node.js 22 或 24 开发；宿主接入以 DSH `0.4.0-rc.2` 与 `0.4.1-alpha.1` 为本次验收目标。
- 本项目没有额外 npm 运行依赖，宿主提供 `llm`、客户端连接和槽位。`translator`、凭据服务和 cost-meter 按需接入。
- 单元检查不需要 JeV Key，不调用外部模型。

```powershell
git clone https://github.com/Han-1413141/dsh-jev-thinkout.git
cd dsh-jev-thinkout
npm ci --ignore-scripts
npm test
npm run build
npm run check:release
```

`web/` 是前端源文件，`scripts/build-client.mjs` 生成 `lib/client.js`。修改前端后重新构建，不能只修改生成文件。构建按 UTF-8 与 LF 输出；CI 同时检查源码、构建产物、包内容和版本一致性。

## 本地接入

先构建和打包：

```powershell
npm run build
npm pack --pack-destination .
```

用桌面版 CLI 安装前，先启动一次 DSH 以初始化配置，再完全退出应用。按[使用指南](user-guide.md)安装生成的 `dsh-jev-thinkout-0.8.0.tgz`。

```powershell
dsh plugin --profile desktop add ./dsh-jev-thinkout-0.8.0.tgz
```

开发时可使用独立的 DSH profile，避免与日常配置混在一起。宿主读取 `cordis.patch.yml` 自动加载插件。只有旧版 System Duo + 原生翻译模式需要 DSH 原生翻译插件。

## 默认配置

以下配置用于与已有插件条目合并，不要覆盖整个 DSH profile 文件：

```yaml
- id: jev-progress
  name: dsh-jev-thinkout
  config:
    enabled: true
    appearance: whale
    summaryAppearance: tagged
    showStatusBar: true
    flowDirection: horizontal
```

初次安装时新会话默认使用 `opencode`。用户可在进度设置中修改新会话默认来源。仅当 `request/header` 匹配支持的官方 Flash 或 Pro 路由时，插件才处理任务。OpenCode Jev 1.13 Free 负责筛选，Flash 转述单独计费。`enabled: false` 禁用插件，`naturalSummaries: false` 或宿主无法提供 Flash 转述时不自动联网。隐藏进度条只影响显示。

旧缓存没有有效的 OpenCode 联网记录时，以及用户已停止联网或服务失败后切回本机时，重启不会自动联网。已有的 OpenCode 记录只允许恢复 OpenCode，不跟随新的默认渠道。展示缓存最多 32 份，回收前会为不允许自动联网的会话保留空的 .paused 标记，文件名使用会话 ID 的哈希值。若升级前插件就已没有某一会话的记录，插件只能按新会话处理。不要用旧的 `summaryMode`、凭据或历史记录恢复其他服务。用户可在「进度设置 → 进度来源 → 其他设置」中手动切换来源。

`appearance` 可选 `whale`、`orbit`、`native`、`none`。`summaryAppearance` 可选 `plain`、`tagged`。`flowDirection` 可选 `horizontal`、`vertical`。这些是新会话默认值，已有会话优先恢复缓存中的显示偏好。

`presets/visible.json` 与 `presets/hidden.json` 提供显示和隐藏底部进度的默认配置；`dsh-jev-thinkout/hidden` 导出默认隐藏入口。

## 重复验证筛选效果

源码附带两组各 12 条虚构中文样例。`cases` 用于选择展示阈值，`holdout` 用于独立验证。每次只测一家，按不同顺序请求三轮。下面的命令会把随仓库提供的样例发往对应服务，消耗额度或产生费用。请先确认测试文件及凭据来源。缺少 `--live` 时不会联网。

```sh
node scripts/compare-decisions.mjs clef holdout --live
node scripts/compare-decisions.mjs opencode holdout --live
node scripts/compare-decisions.mjs edgeone holdout --live
node scripts/compare-decisions.mjs qiniu holdout --live
```

腾讯云使用 `JEV_EDGEONE_API_KEY` 或 `MAKERS_MODELS_KEY`，七牛云使用 `JEV_QINIU_API_KEY`。Cloudflare 使用正式 REST 地址，凭据要求见[使用指南](user-guide.md)。OpenCode 未设 `JEV_OPENCODE_API_KEY` 时匿名请求。脚本按行给出 JSON，每条含处理时间、活动、意图、展示判断及匹配结果。只统计筛选步骤，无 Flash 调用。按 `round` 和 `id` 配对比较，逐项区分请求成功、是否该展示、活动和有意义片段的意图。报告中位耗时及按最近秩计算的 P95。重复同一批样本可检验一致性，不能据此推断总体准确率或长期可用性。

## 提交范围

提交源码、检查、构建结果和用户文档。不要提交 `.local/`、会话日志、凭据、账本、本机绝对路径、独立示例项目或临时研究材料。测试中的输入使用合成文本。`docs/images/` 保留了两张原有授权截图。小结样式截图取自隔离的 DSH Web，回看同一轮虚构的重复扣款复盘。`jev-welcome.png` 和 `jev-gateways.png` 取自全新配置的 DSH Web，只展示首装引导和渠道选择。更换截图时检查展开与折叠、两种小结样式、三档详细程度、窄屏和深色主题，排除本地路径、凭据及侧栏中的其他会话。发布检查逐项核对截图白名单。

涉及提示词或筛选条件的修改，应检查首段、中途结果、重复计划、实现细节、取消和晚到结果；不要用更多输出条数代替内容质量。涉及计费的修改，应区分未知金额、目录估算和真实实扣。

## 发布

1. 同步 `package.json` 与 `src/host.js` 的版本号，更新 `CHANGELOG.md` 和安装链接。
2. 执行 `npm test`、`npm run build`、`npm run check:release`，检查安装包白名单。
3. 提交、推送，等待 GitHub Actions 通过；确认远程检查对应当前提交。若 GitHub 因 Arm Mac 容量不足无法分配机器，可在同一提交上手动运行 CI，勾选 `intel_macos`，用标准 Intel Mac 运行相同的两组 Node 测试。发布时注明实际通过的平台。
4. 创建对应版本标签和 GitHub Release，附上 `.tgz` 与 SHA-256 文件；将同一份 `.tgz` 发布到 npm。
5. 从 Release 下载安装包并核对摘要与内容。

本项目同时通过 GitHub Release 与 npm 分发，使用同一份安装包。npm 包名、插件标识和公开仓库名均为 `dsh-jev-thinkout`。发布前确认 npm 登录身份，并使用 `npm publish <已核对的安装包.tgz> --access public`，不要重新打包后发布另一份内容。

回归时在目标版本的独立 DSH_HOME 下安装实际打包文件。覆盖无 Key 启动、默认 Jev 筛选与 Flash 转述、停止联网后重启、旧缓存恢复、跨模式切换、回复结束折叠、键盘重开、第二轮隔离、深色窄屏、工具失败和重试。联网实测仅使用自拟非敏感材料。
