// Pure helpers for the Host half. Kept free of child_process/fs so
// scripts/test-host.mjs can exercise them directly.

/** Normalize trailing slashes so URL joins stay predictable. */
export function trimSlash(url) {
  return String(url ?? '').replace(/\/+$/, '');
}

/** The port a kernel URL names, defaulting to SiYuan's own 6806. */
export function portOf(url) {
  try {
    return new URL(url).port || '6806';
  } catch {
    return '6806';
  }
}

/**
 * The kernel executable's own flags, built only from declared config.
 * `--readonly` is a *string* flag on the kernel (default "false"): a bare flag
 * makes cobra exit with "flag needs an argument: --readonly", so it is omitted
 * entirely when false.
 */
export function buildKernelArgs(config) {
  const args = [
    'serve',
    '--port=' + portOf(config.kernelUrl),
    '--lang=' + (config.lang || 'zh-CN'),
    '--ssl=false',
  ];
  if (config.kernelWorkingDir) args.push('--wd', config.kernelWorkingDir);
  if (config.workspace) args.push('-w', config.workspace);
  if (config.readonly) args.push('--readonly=true');
  return args;
}

/** Local ports named by `localPort:host:hostPort` forward specs. */
export function parseForwardPorts(forwards) {
  const ports = [];
  for (const f of Array.isArray(forwards) ? forwards : []) {
    const port = Number.parseInt(String(f).split(':')[0], 10);
    if (Number.isInteger(port) && port > 0 && port <= 65535) ports.push(port);
  }
  return ports;
}

/** `ssh -N ... -L <forwards> <host>` arguments. */
export function buildTunnelArgs(tunnelCfg, forwards) {
  const args = [
    '-N',
    // No interactive prompts: stdio is ignored, so a password prompt could
    // only hang silently. Fail fast and let the supervisor retry instead.
    '-o', 'BatchMode=yes',
    '-o', 'ConnectTimeout=15',
    '-o', 'ServerAliveInterval=20',
    '-o', 'ServerAliveCountMax=6',
    '-o', 'ExitOnForwardFailure=yes',
  ];
  for (const f of forwards) args.push('-L', f);
  if (tunnelCfg.port && Number(tunnelCfg.port) !== 22) args.push('-p', String(tunnelCfg.port));
  if (tunnelCfg.user) args.push('-l', String(tunnelCfg.user));
  args.push(String(tunnelCfg.host));
  return args;
}

/**
 * Exponential retry delay. `current` is the delay that was just used; a retry
 * that follows a stable connection resets to `initial`.
 */
export function nextRetryDelay(current, initialMs, maxMs, stable = false) {
  const initial = Number(initialMs) > 0 ? Number(initialMs) : 5000;
  const max = Math.max(initial, Number(maxMs) > 0 ? Number(maxMs) : 60000);
  if (stable) return initial;
  const currentDelay = Number(current) > 0 ? Number(current) : initial;
  return Math.min(Math.max(currentDelay * 2, initial), max);
}
