# dsh-siyuan-panel

思源笔记（SiYuan）× DeepSeek Harness 插件：宿主侧托管思源内核、可选的进化同步与 SSH 隧道；浏览器侧在侧边栏挂一个「笔记」入口，选中后在**主区域**打开思源原生界面。

这是一个 DSH bundle 插件（见 `package.json` 的 `dsh.bundle.patch` / `dsh.client` 与 `engines.dsh`）。

## 功能边界

- **笔记面板**：注册在 `main` 的 keyed 槽位（key = `siyuan-notes`），侧边栏入口使用同一 id。`main` 只渲染当前选中的 key，因此切回会话时笔记面板会被卸载、再次打开时重新加载思源界面（打开中的文档状态由思源内核侧保存）。面板不接收 `active` prop。
- **内核看护**：启动时探测 `kernelUrl`，已有内核只复用、不接管；插件自己拉起的内核随 DSH 卸载而停止。内核看护循环会按指数退避重新拉起配置的 `kernelExe`，外部内核掉线后也会接管拉起。
- **进化同步（可选）**：`node <syncScript> --once` 启动时跑一次，之后按 `syncIntervalMs` 周期调度，单次执行有超时保护。脚本缺失只警告一次；若使用常驻脚本，可设 `syncArgs: []` 与 `syncTimeoutMs: 0`。
- **SSH 隧道（可选）**：启动前探测 `forwards` 中全部本地端口（外部隧道则复用并定期复查）；进程退出/启动失败走指数退避，连接稳定存活超过 `stableMs` 才重置退避；使用 `BatchMode=yes`，诊断 stderr 会写宿主日志。
- **`@` 文档桥接**：思源插件 `siyuan-at-ai` 通过 `postMessage` 发送引用信息（id/路径/标题，无正文，多选合并为一条）。本插件校验来源窗口与 origin 后入队，调用客户端 `layout.selectPanel(null)` 切回会话；注册在 `conversation.composer.dock` 的桥接组件用 `inputActions.captureInsertion()` + `insertText()` 写入输入框（不抓 DOM、不覆盖已有草稿），失败时提示并复制到剪贴板。**不自动发送**，由用户按 Enter 确认。
- **健康探测**：首次失败显示离线卡片（可重试）；一旦在线，瞬时失败只显示提示条并保留 iframe；iframe 的 `src` 在一次挂载期间保持稳定，只有手动重载才变化。

## 文件布局

| 文件 | 作用 |
| --- | --- |
| `package.json` | 包身份、`engines.dsh`、`dsh.bundle.patch`、`dsh.client`、测试脚本 |
| `cordis.patch.yml` | **bundle 层**：插入加载器行 `dsh-siyuan-notes` 与便携默认配置 |
| `index.js` | **宿主半边**：`Config` schema + `apply(ctx, config)`；内核看护 / 同步调度 / 隧道监督 |
| `lib/host-utils.js` | 宿主侧纯函数（参数构造、端口解析、退避计算），供宿主与单测共用 |
| `client.js` | **浏览器半边**：注册槽位（`sidebar.panellist`、`main`、`conversation.composer.dock`）、样式、词典、`@` 桥接 |
| `locale/{zh,en}.json` | 插件元数据（`meta.title` / `meta.description`） |
| `icon.svg` | 插件图标 |
| `scripts/smoke-client.cjs` | 客户端冒烟测试 |
| `scripts/test-host.mjs` | 宿主侧单测 |

## 安装（每个 profile 一次）

优先使用 DSH Plugin Manager 安装本地目录。手工方式等价如下：

1. 在 profile 的 `package.json` 中声明依赖并选中 bundle：

   ```json
   {
     "dependencies": { "dsh-siyuan-panel": "link:<repo>/dsh-siyuan-panel" },
     "dsh": { "profile": { "bundles": ["…", "dsh-siyuan-panel"] } }
   }
   ```

2. 在 `<profile>/node_modules/dsh-siyuan-panel` 建立指向 `<repo>/dsh-siyuan-panel` 的目录联接（junction / symlink）。
3. 让 `@deepseek-ai/schemastery` 能从本包解析到：在包目录运行 `npm install`，或把 profile 里已装好的 `@deepseek-ai/schemastery` 联接到本包 `node_modules/@deepseek-ai/schemastery`。
4. 重新合成 profile / 重启 DSH。

> 若 profile 用 pnpm，`pnpm-lock.yaml` 也会记录 `link:` 的 `specifier`/`version`。DSH 的修复/安装流程一旦跑 pnpm，可能按锁文件把 `node_modules` 联接重建回旧路径；请同步更新锁文件中的链接路径。

## 配置

`Config` 用 `@deepseek-ai/schemastery` 声明，产出 Standard Schema（带 `~standard.validate`），由 Loader 在激活条目之前校验。

`cordis.patch.yml` 里的 `config` 只放便携默认值。机器专属取值建议写在 profile 的用户层 `cordis.patch.yml` 中一个同 id（`dsh-siyuan-notes`）的条目里——用户层永远覆盖 bundle 层，升级包不会丢配置：

- `kernelExe` / `kernelWorkingDir` / `kernelLogFile` / `workspace` / `lang` / `readonly`：内核启动方式。若 `kernelUrl` 上已有内核在跑（例如思源桌面端自己启动的），插件只复用、绝不在卸载时杀掉；只有自己拉起的才会关闭。
  - `readonly` 在思源内核侧是**字符串**标志（`--readonly string`，默认 `"false"`）；插件仅在为真时追加 `--readonly=true`。
- `kernelUrl` / `remoteKernelUrl` / `kernelUiPath`：健康探针（`POST <kernelUrl>/api/system/version`）与面板 iframe 地址。本机访问用 `kernelUrl`；页面从其他主机打开时用 `remoteKernelUrl`（`{host}` 替换为页面主机名），留空则回退到 `http://{host}:8443/siyuan/`。
- `kernelWatchIntervalMs` / `kernelRestartDelayMs` / `kernelRestartMaxDelayMs`：内核看护与重启退避。
- `syncScript` / `syncArgs` / `syncIntervalMs` / `syncTimeoutMs`：进化同步脚本。默认 `syncArgs: ['--once']`；脚本不存在时不会报错，只会在首次缺失时警告。
- `tunnel.*`：`ssh -N -o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=20 … -L <forwards> <host>`。`enabled: false` 或 `host: ''` 关闭；`initialDelayMs` / `maxDelayMs` / `stableMs` / `probeIntervalMs` 控制重试与探测；`sshExe` 可在 PATH 无 ssh 时写绝对路径。

## 开发与约定

- 改完先跑测试：`node scripts/smoke-client.cjs` 与 `node --test scripts/test-host.mjs`（或 `npm test`）。冒烟测试把客户端半边放进打桩浏览器 + cordis 上下文，验证槽位注册、组件渲染、以及 `@` 消息经队列、`layout.selectPanel(null)` 和 `inputActions.insertText()` 落到输入框。
- 客户端半边必须整体包在 `try/catch` 里：任何客户端条目未激活都可能导致 Web 启动失败，注册错误只记录日志并在界面缺席。
- 浏览器模块 id 必须等于包名；同一页面不要存在两个同名插件副本，否则会抛 `duplicate factory registration`。
- 资源都在 `apply` 内用 `ctx.effect` 注册并返回清理函数。
- 槽位统一走 `slots.inject(name, …)`，父级声明可能尚未在账本上。
- 颜色用宿主 design token（`--dsw-alias-*`）并带字面量兜底；嵌入的思源界面使用思源自己的主题。

## 已知边界

- 切回对话会卸载笔记面板；如果希望 iframe 常驻，需要换用能跨主区域导航保持挂载的宿主面，当前未实现。
- `@` 桥接依赖 `conversation.composer.dock` 与 `inputActions`（当前 DSH 0.3.0-rc.1）；升级 DSH 后需复核。
- `cordis.patch.yml` 不应提交任何个人路径、SSH 别名或密钥；公开仓库只保留占位/空默认值。
