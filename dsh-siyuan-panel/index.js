// dsh-siyuan-panel — Host half.
//
// Owns the three processes the notes workspace needs:
//   * the SiYuan kernel (reused if something already serves it, never killed
//     unless this plugin started it; watched and restarted with backoff)
//   * the evolution sync one-shot (`node <syncScript>`, on an interval)
//   * the SSH tunnel that carries MinIO (:9000) and Syncthing (:22001)
//
// Process plumbing uses only node: builtins (child_process, fs, net) plus the
// ambient `fetch`, so a DSH upgrade cannot break it. The one package dependency
// is `@deepseek-ai/schemastery`, which builds the Standard Schema `Config` the
// Loader validates before activating the entry.
//
// Every machine-specific value is a Config field, declared below and supplied
// by `cordis.patch.yml` (or a user-layer entry with the same id). The code
// holds no absolute path. Exit and restart both run the disposer returned
// inside `ctx.effect`, so no child outlives the entry.

import { spawn } from 'node:child_process';
import { closeSync, existsSync, openSync } from 'node:fs';
import { connect } from 'node:net';
import z from '@deepseek-ai/schemastery';
import {
  buildKernelArgs,
  buildTunnelArgs,
  nextRetryDelay,
  parseForwardPorts,
  portOf,
  trimSlash,
} from './lib/host-utils.js';

/** Public configuration surface: declared here, supplied by the bundle patch.
 *
 * `z.object()` is a Standard Schema (it carries `~standard.validate`), which is
 * what the Loader's `resolveConfig` calls before a plugin activates: a plain
 * JSON Schema object throws there. Field defaults live in the schema, so a
 * patch may supply only the values that differ from them. */
export const Config = z.object({
  kernelExe: z
    .string()
    .default('')
    .description('宿主内核可执行文件绝对路径；留空表示不托管内核，只复用 kernelUrl 上已有的实例。'),
  kernelWorkingDir: z.string().default('').description('内核资源目录（--wd），包含 appearance 和 stage。内核程序与资源分开放置时必须指定。'),
  kernelLogFile: z.string().default('').description('内核启动输出日志绝对路径；留空则继承宿主输出。父目录必须已存在。'),
  kernelWatchIntervalMs: z.number().default(15000).description('内核健康看护间隔（毫秒）。内核掉线或未启动时会按退避重新拉起配置的 kernelExe。'),
  kernelRestartDelayMs: z.number().default(5000).description('内核退出后首次重启等待（毫秒）。'),
  kernelRestartMaxDelayMs: z.number().default(60000).description('内核重启等待上限（毫秒，指数退避）。'),
  workspace: z.string().default('').description('内核打开的工作空间绝对路径（-w）。留空则用内核自身默认值。'),
  lang: z.string().default('zh-CN').description('内核界面语言（--lang）。'),
  readonly: z
    .boolean()
    .default(false)
    .description('以只读方式打开工作空间；内核侧 --readonly 是字符串标志（true/false），插件只在为真时才补 --readonly=true。只读会让面板里无法编辑笔记。'),
  kernelUrl: z
    .string()
    .default('http://127.0.0.1:6806')
    .description('内核地址，健康检查与面板同源基准；端口取自这里。'),
  remoteKernelUrl: z
    .string()
    .default('')
    .description('页面从其他主机打开时使用的内核地址，{host} 会替换为页面主机名；留空时客户端回退到 http://{host}:8443/siyuan/。'),
  kernelUiPath: z.string().default('stage/build/desktop/').description('面板 iframe 加载的内核 UI 路径（相对 kernelUrl）。'),
  syncScript: z
    .string()
    .default('')
    .description('进化同步脚本绝对路径，按 syncIntervalMs 周期执行 node 该脚本；留空表示禁用。'),
  syncArgs: z
    .array(z.string())
    .default(['--once'])
    .description('传给同步脚本的参数。默认 --once 让脚本执行一轮后退出，由 syncIntervalMs 周期调度；若脚本自身是常驻循环，可设为 [] 并配 syncTimeoutMs=0。'),
  syncIntervalMs: z.number().default(300000).description('同步脚本调度间隔（毫秒）。'),
  syncTimeoutMs: z.number().default(120000).description('单次同步执行的超时（毫秒）；<=0 表示不限制。常驻脚本应设为 0。'),
  tunnel: z
    .object({
      enabled: z.boolean().default(false).description('是否托管 SSH 隧道。'),
      host: z.string().default('').description('ssh 目标（~/.ssh/config 里的别名或 user@host）；留空即关闭。'),
      port: z.number().default(22).description('ssh 端口（非 22 时附加 -p）。'),
      user: z.string().default('').description('ssh 用户名（-l），host 已含 user@ 时留空。'),
      forwards: z
        .array(z.string())
        .default(['9000:127.0.0.1:9000', '22001:127.0.0.1:22000'])
        .description('本地转发列表，每项 localPort:host:hostPort。'),
      initialDelayMs: z.number().default(5000).description('隧道退出后的首次重试等待（毫秒）。'),
      maxDelayMs: z.number().default(60000).description('重试等待的上限（毫秒，指数退避）。'),
      stableMs: z.number().default(60000).description('隧道连续存活超过该时长后，下一次退避重新从初值开始（毫秒）。'),
      probeIntervalMs: z.number().default(15000).description('检查转发端口是否仍在监听的间隔（毫秒）。'),
      sshExe: z
        .string()
        .default('ssh')
        .description('ssh 可执行文件名或绝对路径；PATH 里没有 ssh 时写绝对路径（如 Git 自带的 ssh.exe）。'),
    })
    .default({}),
});

/** This plugin provides no service and consumes none; keep the declaration explicit. */
export const inject = [];

const TAG = '[dsh-siyuan-panel]';

function positive(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/** A TCP probe: is a locally forwarded port already served? */
function portOpen(port) {
  return new Promise((resolve) => {
    const sock = connect({ host: '127.0.0.1', port });
    let settled = false;
    const timer = setTimeout(() => done(false), 800);
    function done(open) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sock.destroy();
      resolve(open);
    }
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
  });
}

/** Kill a child, and on Windows its whole process tree. */
function killTree(proc) {
  if (!proc || proc.exitCode !== null) return;
  try {
    if (process.platform === 'win32' && proc.pid) {
      const killer = spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
      killer.on('error', () => {
        try { proc.kill(); } catch { /* already gone */ }
      });
      return;
    }
    proc.kill('SIGTERM');
  } catch {
    try { proc.kill(); } catch { /* already gone */ }
  }
}

/**
 * Start the kernel if it is not already serving, then the sync loop and the
 * tunnel. A kernel that was already up belongs to whoever started it and is
 * never killed by the disposer; one this plugin started is stopped when the
 * entry unloads. A background watchdog adopts a kernel that appears later and
 * restarts one that exits, both with exponential backoff.
 * @param ctx - the plugin context.
 * @param config - the validated plugin config.
 */
export function apply(ctx, config = {}) {
  const kernelUrl = trimSlash(config.kernelUrl) || 'http://127.0.0.1:6806';
  const healthUrl = kernelUrl + '/api/system/version';
  const syncScript = config.syncScript || '';
  const syncArgs = Array.isArray(config.syncArgs) ? config.syncArgs.map(String) : ['--once'];
  const syncIntervalMs = positive(config.syncIntervalMs, 300000);
  const syncTimeoutMs = Number(config.syncTimeoutMs) > 0 ? Number(config.syncTimeoutMs) : 0;
  const kernelWatchIntervalMs = positive(config.kernelWatchIntervalMs, 15000);
  const kernelRestartDelayMs = positive(config.kernelRestartDelayMs, 5000);
  const kernelRestartMaxDelayMs = Math.max(
    kernelRestartDelayMs,
    positive(config.kernelRestartMaxDelayMs, 60000),
  );
  const tunnelCfg = config.tunnel || {};
  const forwards = Array.isArray(tunnelCfg.forwards) ? tunnelCfg.forwards.filter(Boolean) : [];
  const tunnelPorts = parseForwardPorts(forwards);
  const sshExe = String(tunnelCfg.sshExe || 'ssh');
  const tunnelWanted =
    tunnelCfg.enabled === true && !!tunnelCfg.host && forwards.length > 0 && tunnelPorts.length > 0;
  const tunnelInitialDelayMs = positive(tunnelCfg.initialDelayMs, 5000);
  const tunnelMaxDelayMs = Math.max(tunnelInitialDelayMs, positive(tunnelCfg.maxDelayMs, 60000));
  const tunnelStableMs = positive(tunnelCfg.stableMs, 60000);
  const tunnelProbeIntervalMs = positive(tunnelCfg.probeIntervalMs, 15000);

  let stopped = false;

  // ── kernel supervision ────────────────────────────────────────────────
  let kernelChild = null;
  let kernelStarting = false;
  let kernelHealthy = false;
  let kernelProbeBusy = false;
  let kernelNextStartAt = 0;
  let kernelBackoffMs = kernelRestartDelayMs;
  let kernelMissingLogged = false;
  let kernelTimer = null;

  async function kernelUp() {
    try {
      const r = await fetch(healthUrl, { method: 'POST', signal: AbortSignal.timeout(3000) });
      const j = await r.json().catch(() => null);
      return !!(j && j.code === 0);
    } catch {
      return false;
    }
  }

  function scheduleKernelRetry() {
    kernelNextStartAt = Date.now() + kernelBackoffMs;
    kernelBackoffMs = nextRetryDelay(
      kernelBackoffMs,
      kernelRestartDelayMs,
      kernelRestartMaxDelayMs,
      false,
    );
  }

  function markKernelHealthy() {
    if (stopped || kernelHealthy) return;
    kernelHealthy = true;
    kernelBackoffMs = kernelRestartDelayMs;
    console.log(
      TAG,
      kernelChild ? 'kernel is up' : 'kernel already running (external) — reuse, not managed',
    );
    startSync();
    ensureTunnel();
  }

  function startKernel() {
    if (stopped || kernelChild || kernelStarting) return;
    if (!config.kernelExe || !existsSync(config.kernelExe)) {
      if (!kernelMissingLogged) {
        kernelMissingLogged = true;
        console.warn(
          TAG,
          'kernel not reachable and no runnable kernelExe configured — panel will show it as offline',
        );
      }
      return;
    }
    kernelMissingLogged = false;
    kernelStarting = true;
    console.log(TAG, 'starting SiYuan kernel on :' + portOf(kernelUrl) + ' ...');
    try {
      let logFd;
      try {
        if (config.kernelLogFile) logFd = openSync(config.kernelLogFile, 'a');
        const child = spawn(config.kernelExe, buildKernelArgs({ ...config, kernelUrl }), {
          stdio: ['ignore', logFd ?? 'inherit', logFd ?? 'inherit'],
          windowsHide: true,
        });
        kernelChild = child;
        const startedAt = Date.now();
        let down = false;
        const onDown = (reason) => {
          if (down) return;
          down = true;
          if (kernelChild === child) kernelChild = null;
          kernelHealthy = false;
          if (stopped) return;
          console.warn(TAG, 'kernel exited (' + reason + ') after ' + (Date.now() - startedAt) + 'ms — will restart');
          scheduleKernelRetry();
        };
        child.once('error', (e) => onDown('spawn error: ' + e.message));
        child.once('close', (code, signal) =>
          onDown('code ' + code + (signal ? ', signal ' + signal : '')),
        );
        // Log readiness without blocking the watchdog.
        void (async () => {
          for (let i = 0; i < 30 && !stopped; i++) {
            await new Promise((r) => setTimeout(r, 1000));
            if (stopped || kernelChild !== child) return;
            if (await kernelUp()) {
              if (!stopped) markKernelHealthy();
              return;
            }
          }
          if (!stopped && kernelChild === child) {
            console.warn(TAG, 'kernel did not become healthy within 30s');
          }
        })();
      } finally {
        // The child owns duplicated handles; do not retain a host-side handle.
        if (logFd !== undefined) closeSync(logFd);
      }
    } catch (e) {
      console.warn(TAG, 'kernel start failed:', e.message);
      scheduleKernelRetry();
    } finally {
      kernelStarting = false;
    }
  }

  async function watchKernel() {
    if (stopped || kernelProbeBusy) return;
    kernelProbeBusy = true;
    try {
      if (await kernelUp()) {
        if (!stopped) markKernelHealthy();
        return;
      }
      if (stopped) return;
      if (kernelHealthy) {
        kernelHealthy = false;
        console.warn(TAG, 'kernel health probe failed — waiting for it to recover or restart');
      }
      if (kernelChild) return; // our child is starting, or its exit handler will schedule a retry
      if (Date.now() < kernelNextStartAt) return;
      startKernel();
    } finally {
      kernelProbeBusy = false;
    }
  }

  // ── evolution sync ────────────────────────────────────────────────────
  let syncChild = null;
  let syncTimer = null;
  let syncMissingLogged = false;

  function runSyncOnce() {
    if (stopped || syncChild || !syncScript) return;
    if (!existsSync(syncScript)) {
      if (!syncMissingLogged) {
        syncMissingLogged = true;
        console.warn(TAG, 'sync script not found, sync disabled until it appears:', syncScript);
      }
      return;
    }
    syncMissingLogged = false;
    let child;
    try {
      child = spawn(process.execPath, [syncScript, ...syncArgs], {
        stdio: 'ignore',
        windowsHide: true,
        detached: false,
      });
    } catch (e) {
      console.warn(TAG, 'sync spawn failed:', e.message);
      return;
    }
    syncChild = child;
    let timeout = null;
    if (syncTimeoutMs > 0) {
      timeout = setTimeout(() => {
        if (syncChild !== child || stopped) return;
        console.warn(TAG, 'sync timed out after ' + syncTimeoutMs + 'ms — killing it');
        killTree(child);
      }, syncTimeoutMs);
      if (typeof timeout.unref === 'function') timeout.unref();
    }
    let settled = false;
    const settle = (message, bad) => {
      if (settled) return;
      settled = true;
      if (timeout) clearTimeout(timeout);
      if (syncChild === child) syncChild = null;
      if (stopped) return;
      if (bad) console.warn(TAG, 'sync ' + message);
    };
    child.once('error', (e) => settle('spawn error: ' + e.message, true));
    child.once('close', (code, signal) => {
      const message = 'exit ' + code + (signal ? ', signal ' + signal : '');
      settle(message, code !== 0);
    });
  }

  function startSync() {
    if (stopped || syncTimer || !syncScript) return;
    runSyncOnce();
    syncTimer = setInterval(runSyncOnce, syncIntervalMs);
    if (typeof syncTimer.unref === 'function') syncTimer.unref();
  }

  // ── SSH tunnel ────────────────────────────────────────────────────────
  let tunnelChild = null;
  let tunnelRetryMs = tunnelInitialDelayMs;
  let tunnelRetryTimer = null;
  let tunnelProbeTimer = null;
  let tunnelStarting = false;
  let tunnelReuseLogged = false;

  async function tunnelPortsOpen() {
    for (const port of tunnelPorts) {
      if (!(await portOpen(port))) return false;
    }
    return true;
  }

  function scheduleTunnelRetry(reason) {
    if (stopped || tunnelRetryTimer) return;
    const delay = tunnelRetryMs;
    console.warn(TAG, 'tunnel ' + reason + ' — retry in ' + delay + 'ms');
    tunnelRetryTimer = setTimeout(() => {
      tunnelRetryTimer = null;
      void startTunnel();
    }, delay);
    if (typeof tunnelRetryTimer.unref === 'function') tunnelRetryTimer.unref();
    tunnelRetryMs = nextRetryDelay(tunnelRetryMs, tunnelInitialDelayMs, tunnelMaxDelayMs, false);
  }

  async function startTunnel() {
    if (stopped || !tunnelWanted || tunnelChild || tunnelStarting) return;
    tunnelStarting = true;
    try {
      if (await tunnelPortsOpen()) {
        if (!tunnelReuseLogged) {
          tunnelReuseLogged = true;
          console.log(
            TAG,
            'tunnel already up on :' + tunnelPorts.join('/:') + ' — reuse, not managed',
          );
        }
        return;
      }
      if (stopped) return;
      tunnelReuseLogged = false;
      let child;
      try {
        child = spawn(sshExe, buildTunnelArgs(tunnelCfg, forwards), {
          stdio: ['ignore', 'ignore', 'pipe'],
          windowsHide: true,
          detached: false,
        });
      } catch (e) {
        console.warn(TAG, 'tunnel spawn failed:', e.message);
        scheduleTunnelRetry('spawn threw');
        return;
      }
      tunnelChild = child;
      const startedAt = Date.now();
      console.log(TAG, 'tunnel started (pid ' + child.pid + ', host ' + tunnelCfg.host + ')');
      let stderrTail = '';
      if (child.stderr) {
        child.stderr.setEncoding?.('utf8');
        child.stderr.on('data', (chunk) => {
          stderrTail = (stderrTail + String(chunk)).slice(-2000);
        });
      }
      let down = false;
      const onDown = (reason) => {
        if (down) return;
        down = true;
        if (tunnelChild === child) tunnelChild = null;
        if (stopped) return;
        const lived = Date.now() - startedAt;
        if (lived >= tunnelStableMs) {
          tunnelRetryMs = nextRetryDelay(tunnelRetryMs, tunnelInitialDelayMs, tunnelMaxDelayMs, true);
        }
        if (stderrTail.trim()) {
          const tail = stderrTail.trim().split(/\r?\n/).slice(-3).join(' | ');
          console.warn(TAG, 'ssh stderr: ' + tail);
        }
        scheduleTunnelRetry(reason + ' after ' + lived + 'ms');
      };
      child.once('error', (e) => onDown('spawn error: ' + e.message));
      child.once('close', (code, signal) =>
        onDown('exit ' + code + (signal ? ', signal ' + signal : '')),
      );
    } finally {
      tunnelStarting = false;
    }
  }

  function ensureTunnel() {
    if (stopped || !tunnelWanted) return;
    void startTunnel();
    if (!tunnelProbeTimer) {
      tunnelProbeTimer = setInterval(() => {
        if (stopped) return;
        if (!tunnelChild && !tunnelRetryTimer) void startTunnel();
      }, tunnelProbeIntervalMs);
      if (typeof tunnelProbeTimer.unref === 'function') tunnelProbeTimer.unref();
    }
  }

  // ── lifecycle ─────────────────────────────────────────────────────────
  ctx.effect(() => {
    console.log(
      TAG,
      'host half ready — kernel:',
      config.kernelExe || '(not managed)',
      '| sync:',
      syncScript || '(off)',
      '| tunnel:',
      tunnelWanted ? tunnelCfg.host : '(off)',
    );
    if (tunnelWanted && sshExe.includes('\\') && !existsSync(sshExe)) {
      console.warn(TAG, 'sshExe is not on disk, the tunnel will fail to spawn:', sshExe);
    }
    void watchKernel();
    kernelTimer = setInterval(() => void watchKernel(), kernelWatchIntervalMs);
    if (typeof kernelTimer.unref === 'function') kernelTimer.unref();

    return () => {
      stopped = true;
      if (kernelTimer) clearInterval(kernelTimer);
      if (syncTimer) clearInterval(syncTimer);
      if (tunnelRetryTimer) clearTimeout(tunnelRetryTimer);
      if (tunnelProbeTimer) clearInterval(tunnelProbeTimer);
      for (const [name, proc] of [
        ['sync', syncChild],
        ['tunnel', tunnelChild],
        ['kernel', kernelChild],
      ]) {
        if (proc && proc.exitCode === null) {
          killTree(proc);
          console.log(TAG, name + ' stopped with DSH');
        }
      }
    };
  });
}
