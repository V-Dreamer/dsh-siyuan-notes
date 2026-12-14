# DSH × 思源笔记插件

这个仓库包含两个配套插件：

| 目录 | 类型 | 作用 |
| --- | --- | --- |
| [`dsh-siyuan-panel/`](dsh-siyuan-panel/) | DeepSeek Harness（DSH）bundle 插件 | 宿主侧托管 SiYuan 内核（含看护/重启）、可选的进化同步与 SSH 隧道；浏览器侧在 DSH 主区域用常驻覆盖层嵌入思源原生界面（切走隐藏、不重载），并通过 `conversation.composer.dock` 桥接 `@` 文档引用 |
| [`siyuan-at-ai/`](siyuan-at-ai/) | 思源原生插件 | 在文档树/块标右键菜单增加「@ 交给 AI 阅读」，把文档/块引用（id、路径、标题，不含正文）交给父窗口中的 DSH 会话 |

两个插件配合使用：在 DSH 侧边栏点击「思源笔记」打开面板 → 在思源里右键文档或块 →「@ 交给 AI 阅读」→ DSH 自动切回当前会话，把引用提示词写入输入框并聚焦（**不自动发送**），检查后按 **Enter** 发送。

## 环境要求

- DeepSeek Harness 0.3.0-rc.1 或兼容版本（插件声明 `engines.dsh: ^0.3.0-rc.1`）
- SiYuan 3.x 内核可执行文件与前端资源（`--wd` 指向包含 `appearance` / `stage` 的 `resources` 目录）
- Node.js（运行插件测试、以及可选的 `ai-evolution/sync.mjs` 脚本）
- Windows / macOS / Linux 均可；当前实现重点验证了 Windows + DSH Web

## 安装：dsh-siyuan-panel

1. 把本仓库克隆/复制到本机目录，例如 `<repo>`。
2. 在 DSH 中通过 Plugin Manager 安装本地目录 `<repo>/dsh-siyuan-panel`（`install_bundle`），或在 profile 的 `package.json` 里手工登记：

   ```json
   {
     "dependencies": { "dsh-siyuan-panel": "link:<repo>/dsh-siyuan-panel" },
     "dsh": { "profile": { "bundles": ["…", "dsh-siyuan-panel"] } }
   }
   ```

   并在 `<profile>/node_modules/dsh-siyuan-panel` 建立指向 `<repo>/dsh-siyuan-panel` 的目录联接（junction / symlink）。
3. 确认 `@deepseek-ai/schemastery` 能从 `dsh-siyuan-panel` 自身解析到（Loader 用它校验 Config）。可在 `<repo>/dsh-siyuan-panel` 下执行 `npm install`，或把 profile 里已装好的 `@deepseek-ai/schemastery` 目录联接到本包的 `node_modules/@deepseek-ai/schemastery`。
4. 配置内核路径。仓库里的 `dsh-siyuan-panel/cordis.patch.yml` 是**不含机器信息的默认值**（内核路径留空、同步与隧道关闭）。请在自己的 profile 用户层 `cordis.patch.yml` 中写一个同 id（`dsh-siyuan-notes`）的条目覆盖需要的字段，或在本机副本中修改但不提交。字段说明见 [`dsh-siyuan-panel/README.md`](dsh-siyuan-panel/README.md)。
5. 重新合成 profile / 重启 DSH。侧边栏会出现「思源笔记」入口。

> 改客户端 (`client.js`) 后刷新页面；改宿主 (`index.js` / `lib/` / `cordis.patch.yml`) 后需让 profile 重新合成该条目。

### 运行测试

```bash
cd dsh-siyuan-panel
npm test
```

包含客户端冒烟测试（槽位注册、常驻 iframe 的显示/隐藏生命周期、`@` 消息 → 队列 → 切会话 → composer 桥接）与宿主纯函数单测。

## 安装：siyuan-at-ai

1. 复制 `siyuan-at-ai/` 到 `<SiYuan 工作区>/data/plugins/siyuan-at-ai/`。
2. 在思源「设置 → 集市 → 已下载」启用，或重启思源内核。
3. 思源界面必须被 `dsh-siyuan-panel` 以同页 iframe 内嵌（从 DSH 的笔记面板打开），右键「@ 交给 AI 阅读」才有父窗口可接收。独立浏览器窗口打开思源时不会生效。

## 配置示例

`dsh-siyuan-panel/cordis.patch.yml` 默认配置（节选）：

```yaml
- insert:
    - id: dsh-siyuan-notes
      name: dsh-siyuan-panel
      config:
        kernelExe: ''          # 内核可执行文件绝对路径
        kernelWorkingDir: ''   # 内核资源目录（--wd）
        kernelLogFile: ''      # 可选：内核日志文件
        workspace: ''          # 思源工作区（-w）
        lang: zh-CN
        readonly: false
        kernelUrl: 'http://127.0.0.1:6806'
        remoteKernelUrl: ''    # 远程打开页面时的内核地址，{host} 会替换
        kernelUiPath: 'stage/build/desktop/'
        syncScript: ''         # 可选：node <script> --once，按 syncIntervalMs 周期调度
        syncIntervalMs: 300000
        tunnel:
          enabled: false
          host: ''
          port: 22
          user: ''
          forwards: ['9000:127.0.0.1:9000', '22001:127.0.0.1:22000']
          initialDelayMs: 5000
          maxDelayMs: 60000
          sshExe: ssh
```

其余可选项（`syncArgs`、`syncTimeoutMs`、内核看护间隔、隧道 `stableMs` / `probeIntervalMs` 等）有内置默认值，详见 [`dsh-siyuan-panel/README.md`](dsh-siyuan-panel/README.md)。

## 已知边界

- 笔记面板 iframe 常驻在 DSH root 级 `shell.overlay` 层：首次打开懒加载一次，切回对话只隐藏覆盖层，再次切回即时显示；只有点面板上的「强制重载」或整页刷新才会重新加载。该实现依赖 `shell.overlay` 语义（当前验证于 DSH 0.3.0-rc.1），升级 DSH 后需复核。
- `@` 文档桥接依赖 DSH 当前版本的 `conversation.composer.dock` 槽位与 `inputActions` 接口；升级 DSH 后需复核。
- 嵌入的思源界面使用思源自己的主题，不跟随 DSH 明/暗主题切换。
- 本仓库不包含任何密钥、个人路径或机器专属配置；请在本地配置中填写并避免提交自己的路径、令牌和 SSH 信息。

## 许可证

本仓库暂未附带开源许可证。如需公开分发或让其他人复用代码，请由仓库所有者补充合适的 LICENSE。
