import { expect, it } from 'vitest';
import { onServer } from '../src/server.js';
import { peaks } from '../src/stats.js';

it('keeps the highest CPU and memory of every container', () => {
  const samples = [
    { name: 'server-1', cpu: '9.5%', memory: '101MiB / 450MiB' },
    { name: 'server-1', cpu: '48.2%', memory: '99.5MiB / 450MiB' },
    { name: 'redis', cpu: '3%', memory: '1.1GiB / 2GiB' },
    { name: 'redis', cpu: '--', memory: '-- / --' },
  ];
  const lines = peaks(samples).split('\n');
  expect(lines).toContainEqual(
    expect.stringMatching(/^server-1 +48\.2% +101(\.0)? MiB +\(2 samples\)$/),
  );
  expect(lines).toContainEqual(
    expect.stringMatching(/^redis +3(\.0)?% +1126\.4 MiB +\(1 samples?\)$/),
  );
});

it('runs commands in the folder of the stack: here, or on the server over ssh', () => {
  expect(onServer('docker compose ps', 'quizarena')).toEqual([
    'ssh',
    ['quizarena', 'cd /opt/quizarena && docker compose ps'],
  ]);
  const [command, args] = onServer('docker compose ps');
  expect(command).toMatch(/loadtest\/local\.sh$/);
  expect(args).toEqual(['run', 'docker compose ps']);
});

it.each(['-oProxyCommand=evil', 'a b', ''])('does not pass %j to ssh', (host) => {
  expect(() => onServer('true', host)).toThrow(/--ssh/);
});
