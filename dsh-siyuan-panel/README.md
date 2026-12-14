# dsh-siyuan-panel

思源笔记（SiYuan）× DeepSeek Harness 插件：宿主侧托管思源内核、进化同步与 SSH 隧道；浏览器侧在侧边栏挂一个「笔记」入口，选中后在**主区域**打开思源原生界面（笔记本树 / 文档 / 全文检索等由思源自身提供）。

这是一个**正规 DSH bundle 插件**：包自己声明 patch 层，选中即可用，不需要在 profile 的 `cordis.patch.yml` 里手写加载行。`package.json` 的 `engines.dsh` 声明了兼容范围（当前为 `^0.3.0-rc.1`）。

## 功能边界

- **笔记面板**：侧边栏入口与 `main` 槽位共用 key `siyuan-notes`。`main` 只渲染当前选中的 key，所以那里放的是只负责测量主区域并上报「已选中」的占位组件；真正的思源界面（iframe）常驻在 root 作用域的 `shell.overlay` 条目里。切回会话只把覆盖层设为 `visibility:hidden`，iframe 不卸载、不重载，再次切回即时显示。iframe 在首次选中时才懒加载（那一次会看到思源 Web 界面的启动画面），之后只有点「强制重载」或整页刷新才会重新加载。面板**不会**收到 `active` prop。
- **内核看护**：内核已在线时只复用、不接管生命周期；插件自己拉起的内核随 DSH 卸载而停止。内核掉线或未启动时，看护循环会按指数退避重新拉起配置的 `kernelExe`；外部内核掉线后也会由本插件接管拉起。
- **进化同步**：`node <syncScript> --once` 启动时跑一次，之后按 `syncIntervalMs` 周期调度；单次执行有超时保护（`syncTimeoutMs`）。脚本缺失时只警告一次并继续按间隔等待它出现。
- **SSH 隧道**：本插件是唯一 owner（启动脚本不再另起隧道）。启动前检查全部本地转发端口是否已监听（外部隧道则复用）；进程退出/启动失败都走指数退避，只有在连接稳定存活超过 `stableMs` 后才重置退避；看护间隔内会重新探测外部隧道是否仍在。
- **`@` 文档桥接**：思源插件 `siyuan-at-ai` 通过 `postMessage` 发送文档/块引用（只有 id/路径/标题，不含正文，多选合并为一条）。客户端校验消息来源窗口与 origin 后入队，调用客户端 `layout` 服务 `selectPanel(null)` 切回会话；注册在 `conversation.composer.dock` 的桥接组件用文档化接口 `inputActions.captureInsertion()` + `insertText()` 写入输入框（不再 DOM 抓 textarea，不覆盖已有草稿）。插入成功后提示并可聚焦输入框；写不进去时提示并复制到剪贴板。**不自动发送**，由用户按 Enter 确认。
- **健康探测**：面板可见时立即探测；可见期间在线每 30s 心跳、未就绪每 2.5s 快速重试，隐藏时不轮询、再次显示立即重测。首次探测失败显示可重试的离线卡片（检测中不显示重试）；一旦在线，瞬时探测失败只显示横幅并继续轮询，不销毁 iframe；iframe 的 `src` 在整个页面生命周期内保持稳定，只有点「强制重载」才变化。

## 文件布局

| 文件 | 作用 |
| --- | --- |
| `package.json` | 包身份 + `engines.dsh` + `dsh.bundle.patch` + `dsh.client` + 测试脚本 |
| `cordis.patch.yml` | **bundle 层**：插入加载器行 `dsh-siyuan-notes`，并提供不含机器信息的默认配置（路径留空、同步与隧道关闭） |
| `index.js` | **宿主半边**：`export const Config` + `apply(ctx, config)`；内核看护 / 同步调度 / 隧道监督 |
| `lib/host-utils.js` | 宿主侧纯函数（参数构造、端口解析、退避计算），供宿主与单测共用 |
| `client.js` | **浏览器半边**：模块注册 + `sidebar.panellist` 图标、`main` 选择占位、`shell.overlay` 常驻 iframe 宿主、`conversation.composer.dock` 桥接 + 样式 + 词典 |
| `locale/{zh,en}.json` | 插件元数据（`meta.title` / `meta.description`，供插件管理器展示） |
| `icon.svg` | 插件图标（`exports["./icon"]`） |
| `scripts/smoke-client.cjs` | 客户端冒烟：加载、注册槽位、常驻 iframe 的显示/隐藏生命周期、消息→队列→切会话→composer 桥接 |
| `scripts/test-host.mjs` | 宿主侧单测（参数/端口/退避/Config 默认值） |

## 安装（每个 profile 一次）

优先通过 DSH `plugin_manager` 的 `install_bundle` 安装本地目录。手工方式如下（等价）：

1. profile 的 `package.json` 里声明依赖并选中 bundle：

   ```json
   {
     "dependencies": { "dsh-siyuan-panel": "link:<repo>/dsh-siyuan-panel" },
     "dsh": { "profile": { "bundles": ["…", "dsh-siyuan-panel"] } }
   }
   ```

2. 让 `node_modules` 里出现包名（`link:` 依赖 = 目录联接，改仓库文件即改运行时）：

   ```powershell
   New-Item -ItemType Junction -Path "$env:USERPROFILE\.dsh\profiles\<profile>\node_modules\dsh-siyuan-panel" `
            -Target '<repo>\dsh-siyuan-panel'
   ```

3. 重新合成/重载 profile。**改了宿主半边（`index.js` / `lib/`）需要让 DSH 重新加载该条目**：可用 `plugin_manager` 对已启用的行 `set_plugin enabled: true` 触发 recomposition，或重启 DSH。改 `client.js` 后刷新页面（支持 Client HMR 的环境会自动更新）。

> 官方 `plugin_manager install_bundle` 走同一套机制（`link:` + `dsh.profile.bundles`）。本包早期是「手工塞进 `cordis.patch.yml` 的裸 insert 行 + 目录拷贝」，那种做法的拷贝会与仓库脱节，已经被这次改造取代。

## 配置

`Config` 用 `@deepseek-ai/schemastery` 声明，产出的是 **Standard Schema**（带 `~standard.validate`）——Loader 在激活条目之前会先调用它（cordis 的 `resolveConfig`）。**普通 JSON Schema 会在这里抛 `Cannot read properties of undefined (reading 'validate')`，条目直接不激活**，内核自然也就没人拉起来。

因为 profile 是用目录联接（junction）指向本仓库的，Node 把模块路径解析成**仓库真实路径**，所以这个依赖必须能从仓库自身解析到：

```powershell
# 一次性：把 profile 里已装好的 schemastery 链进本包
New-Item -ItemType Directory -Force -Path '<repo>\dsh-siyuan-panel\node_modules\@deepseek-ai'
New-Item -ItemType Junction -Path '<repo>\dsh-siyuan-panel\node_modules\@deepseek-ai\schemastery' `
         -Target "$env:USERPROFILE\.dsh\profiles\web\node_modules\@deepseek-ai\schemastery"
```

（等价做法：在仓库里跑 `npm install`。`package.json` 已声明 `"@deepseek-ai/schemastery": "^3.18.5"`。若解析不到该包，`index.js` 无法加载、测试也无法运行。）

机器相关取值建议写在 profile 用户层的同 id（`dsh-siyuan-notes`）条目里，或本机副本的 `cordis.patch.yml`（不要提交）；仓库里的默认值只含占位/空值。字段定义见 `index.js` 的 `Config`，代码里没有任何绝对路径，也不读环境变量。要点：

- `kernelExe` / `kernelWorkingDir` / `kernelLogFile` / `workspace` / `lang` / `readonly`：内核进程的启动方式。若 `kernelUrl` 上已经有内核在跑（比如思源桌面端自己启的），插件只复用、绝不在 dispose 时杀掉；只有自己拉起的才会关。看护循环按 `kernelWatchIntervalMs` 探测，掉线后用 `kernelRestartDelayMs` 起步、`kernelRestartMaxDelayMs` 封顶的指数退避重启。
  - `readonly` 在内核侧是**字符串**标志（`--readonly string`，默认 `"false"`）。传裸 `--readonly` 会让 cobra 直接 `Error: flag needs an argument: --readonly` 并退出（现象：`kernel exited unexpectedly: 1`，面板一直显示内核离线）。插件只在为真时才补 `--readonly=true`，为假时整个标志不出现。
- `kernelUrl` / `remoteKernelUrl` / `kernelUiPath`：健康探针（`POST <kernelUrl>/api/system/version`）与面板 iframe 的来源。本机访问用 `kernelUrl`；页面从其他主机打开时用 `remoteKernelUrl`（`{host}` 会替换成页面主机名），留空则回退到 `http://{host}:8443/siyuan/`。
- `syncScript` / `syncArgs` / `syncIntervalMs` / `syncTimeoutMs`：`node <syncScript> <syncArgs>`。`syncArgs` 默认 `['--once']`，让 `ai-evolution/sync.mjs` 执行一轮后退出，由 `syncIntervalMs` 周期调度；单次超过 `syncTimeoutMs` 会被终止。若换成常驻循环脚本，请设 `syncArgs: []` 且 `syncTimeoutMs: 0`（此时 `syncIntervalMs` 不再触发，脚本自己循环）。文件不存在不会报错，只会在首次缺失时警告。
- `tunnel.*`：`ssh -N -o BatchMode=yes -o ConnectTimeout=15 -L <forwards> … <host>`。`enabled: false` 或 `host: ''` 即关闭。启动前对 `forwards` 中**全部**本地端口做 TCP 探测；已监听视为外部隧道并复用（定期复查，端口掉了才接管拉起）。退出/启动失败都按 `initialDelayMs` 起步、`maxDelayMs` 封顶指数退避，连接稳定存活超过 `stableMs` 才重置退避；`probeIntervalMs` 控制外部隧道复查间隔。`sshExe` 默认 `ssh`，PATH 里没有 ssh 时写绝对路径。诊断信息（最后几行 ssh stderr）会打到宿主日志。
- 想覆盖某个字段又不想改这个包：在 profile 的 `cordis.patch.yml` 里写一个**同 id**（`dsh-siyuan-notes`）的条目，用户层永远盖过 bundle 层，且升级包不会丢。

## 开发与约定

- 改完**先跑测试**：`node scripts/smoke-client.cjs` 和 `node --test scripts/test-host.mjs`（或 `npm test` 一起跑）。冒烟测试把客户端半边放进打桩的浏览器 + cordis 上下文里跑 `apply`、注册槽位、渲染组件，验证切走/切回不会重建 iframe，再验证 `@` 消息经队列、`layout.selectPanel(null)` 和 `inputActions.insertText()` 落到输入框。**Web 的 boot 门禁（`web boot: N entry did not activate`）会因为任意一个客户端条目没激活而让整个页面启动失败**，所以 `apply` 里一个 `ReferenceError` 的后果不是「面板不见」而是「应用打不开」——这个脚本一秒就能抓到这类错。
- 让改动生效：`client.js` → 刷新页面（或 Client HMR）；`index.js` / `lib/` / `cordis.patch.yml` → 让 profile 重新合成该条目（或重启 DSH）。
- 浏览器半边的模块 id 必须等于包名：模块加载器按 id 建表，同 id 第二次注册会直接抛 `duplicate factory registration`，整个页面 boot 失败。因此**同一个页面里不能同时存在两个同名插件的副本**。
- `apply` 整体包在 `try/catch` 里：客户端半边绝不允许拖垮应用启动，注册失败时只 `console.error` 并在界面缺席（错误仍会进前端日志，便于定位）。
- 一切资源都在 `apply` 内用 `ctx.effect` 注册并返回清理函数：样式表、槽位、`message` 监听、三个子进程，卸载后不留残留。
- 槽位注册统一走 `slots.inject(name, …)`（`sidebar.panellist` / `main` / `shell.overlay` / `conversation.composer.dock` 的父声明可能尚未在账本上）。
- 常驻层通过 `main` 占位元素的 `getBoundingClientRect` 取主区域矩形，用 `ResizeObserver` + window `resize` 跟踪布局变化；左右各内缩 4px，让出居中在列边界上的 8px 拖拽手柄；`shell.overlay` 条目用 `order: -100` 留在宿主菜单/弹窗之下。若 DSH 改 `shell.overlay` 的语义或主区域布局，需要复核这些点。
- `conversation.composer.dock` 是 session 作用域的 list 槽位，框架会提供 `inputActions`（`captureInsertion` / `insertText` / `setDraft` / `submit` 等）。桥接只使用 `captureInsertion` + `insertText`，因此插入失败不会覆盖用户已有草稿；连续失败两次后提示并复制到剪贴板。
- 颜色一律用宿主 design token（`--dsw-alias-*`）并带字面量兜底，面板因此跟随明/暗主题；侧边栏图标用 `currentColor`，选中态由宿主上色。嵌入的思源界面使用思源自己的主题，不跟随 DSH 主题切换。

## 安装路径的坑（改 profile 依赖时必看）

在 profile 的 `package.json` 里改 `"dsh-siyuan-panel": "link:…"` **不够**：`pnpm-lock.yaml` 里各自记了一份 `specifier`/`version`。DSH Desktop 的修复/安装流程一旦跑 pnpm，就会**按锁文件把 `node_modules/dsh-siyuan-panel` 的联接重建回旧路径**——如果旧路径已经不在了，联接就变成悬空的，插件直接加载不上（历史教训：它被指回已归档的 `~/.dsh/plugins/dsh-siyuan-panel`）。

三处必须一致（`web` 与 `tauri` 两个档案都要）：

```powershell
# 1) profile/package.json 的 dependencies
"dsh-siyuan-panel": "link:<repo>/dsh-siyuan-panel"
# 2) profile/pnpm-lock.yaml 的 specifier 与 version（两行都要改）
#    dsh-siyuan-panel:
#      specifier: link:<repo>/dsh-siyuan-panel
#      version: link:<repo>/dsh-siyuan-panel
# 3) 目录联接
Remove-Item "$env:USERPROFILE\.dsh\profiles\web\node_modules\dsh-siyuan-panel" -Recurse -Force
New-Item -ItemType Junction -Path "$env:USERPROFILE\.dsh\profiles\web\node_modules\dsh-siyuan-panel" `
         -Target '<repo>\dsh-siyuan-panel'
```

校验方式：从 profile 侧读 `node_modules\dsh-siyuan-panel\package.json` 的 version（当前应为 `0.5.0`）。

## 已知边界

- 常驻 iframe 依赖 root 作用域的 `shell.overlay` 槽位（当前 DSH 0.3.0-rc.1 可用）。首次选中后 iframe 隐藏时仍在运行；这是换取切回不重播启动画面的代价。覆盖层定位按 `main` 占位矩形并左右内缩 4px；`shell.overlay` 语义或主区域布局若变更需复核。macOS 收起侧栏时的宿主 leading 控件叠加关系尚未在本机验证。
- `@` 桥接依赖 `conversation.composer.dock` 槽位与 `inputActions` 契约（当前 DSH 0.3.0-rc.1）；升级 DSH 后需复核该接口。
- 本仓库的 `cordis.patch.yml` 只含便携默认值（路径留空、同步/隧道关闭）；不要提交自己的机器路径、令牌或 SSH 别名，建议在 profile 用户层覆盖。
