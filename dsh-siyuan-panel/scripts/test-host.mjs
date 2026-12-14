import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildKernelArgs,
  buildTunnelArgs,
  nextRetryDelay,
  parseForwardPorts,
  portOf,
  trimSlash,
} from '../lib/host-utils.js';
import { Config } from '../index.js';

test('trimSlash normalizes trailing slashes', () => {
  assert.equal(trimSlash('http://127.0.0.1:6806/'), 'http://127.0.0.1:6806');
  assert.equal(trimSlash('http://127.0.0.1:6806///'), 'http://127.0.0.1:6806');
  assert.equal(trimSlash(''), '');
  assert.equal(trimSlash(undefined), '');
});

test('portOf reads the URL port and falls back to 6806', () => {
  assert.equal(portOf('http://127.0.0.1:6807'), '6807');
  assert.equal(portOf('http://127.0.0.1'), '6806');
  assert.equal(portOf('not a url'), '6806');
});

test('kernel args omit --readonly unless requested and include --wd / -w', () => {
  const base = { kernelUrl: 'http://127.0.0.1:6806', lang: 'zh-CN', readonly: false };
  assert.deepEqual(buildKernelArgs(base), [
    'serve',
    '--port=6806',
    '--lang=zh-CN',
    '--ssl=false',
  ]);
  const full = buildKernelArgs({
    kernelUrl: 'http://127.0.0.1:6807',
    lang: 'en-US',
    readonly: true,
    kernelWorkingDir: 'F:/res',
    workspace: 'C:/SiYuan',
  });
  assert.ok(full.includes('--port=6807'));
  assert.ok(full.includes('--wd'));
  assert.ok(full.includes('F:/res'));
  assert.ok(full.includes('-w'));
  assert.ok(full.includes('C:/SiYuan'));
  assert.ok(full.includes('--readonly=true'));
  assert.ok(!full.includes('--readonly'));
});

test('parseForwardPorts extracts valid local ports', () => {
  assert.deepEqual(
    parseForwardPorts(['9000:127.0.0.1:9000', '22001:127.0.0.1:22000', 'bad', '0:x:y', '99999:x:y']),
    [9000, 22001],
  );
  assert.deepEqual(parseForwardPorts(undefined), []);
});

test('tunnel args carry BatchMode, keepalive, forwards and host', () => {
  const args = buildTunnelArgs(
    { host: 'notes', port: 2222, user: 'deploy' },
    ['9000:127.0.0.1:9000', '22001:127.0.0.1:22000'],
  );
  assert.equal(args[0], '-N');
  assert.ok(args.includes('BatchMode=yes'));
  assert.ok(args.includes('ConnectTimeout=15'));
  assert.ok(args.includes('ExitOnForwardFailure=yes'));
  assert.ok(args.includes('9000:127.0.0.1:9000'));
  assert.ok(args.includes('22001:127.0.0.1:22000'));
  assert.ok(args.includes('-p') && args.includes('2222'));
  assert.ok(args.includes('-l') && args.includes('deploy'));
  assert.equal(args[args.length - 1], 'notes');
  const plain = buildTunnelArgs({ host: 'notes', port: 22, user: '' }, ['9000:127.0.0.1:9000']);
  assert.ok(!plain.includes('-p'));
  assert.ok(!plain.includes('-l'));
});

test('retry delay grows exponentially, caps, and resets after stability', () => {
  assert.equal(nextRetryDelay(5000, 5000, 60000, false), 10000);
  assert.equal(nextRetryDelay(10000, 5000, 60000, false), 20000);
  assert.equal(nextRetryDelay(40000, 5000, 60000, false), 60000);
  assert.equal(nextRetryDelay(60000, 5000, 60000, false), 60000);
  assert.equal(nextRetryDelay(60000, 5000, 60000, true), 5000);
  assert.equal(nextRetryDelay(0, 0, 0, false), 10000);
});

test('Config validates defaults for the new supervision fields', () => {
  const result = Config['~standard'].validate({ kernelUrl: 'http://127.0.0.1:6806' });
  assert.equal(result.issues, undefined);
  assert.deepEqual(result.value.syncArgs, ['--once']);
  assert.equal(result.value.syncIntervalMs, 300000);
  assert.equal(result.value.syncTimeoutMs, 120000);
  assert.equal(result.value.kernelWatchIntervalMs, 15000);
  assert.equal(result.value.tunnel.probeIntervalMs, 15000);
  assert.equal(result.value.tunnel.stableMs, 60000);
});
