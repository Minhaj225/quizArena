import { spawn } from 'node:child_process';
import { parseArgs } from 'node:util';
import { onServer } from './src/server.js';
import { peaks, type Sample } from './src/stats.js';

const { values } = parseArgs({
  args: process.argv.slice(2).filter((arg) => arg !== '--'),
  options: { ssh: { type: 'string' } },
});

const [command, args] = onServer(
  "docker stats --format '{{.Name}};{{.CPUPerc}};{{.MemUsage}}' $(docker compose ps -q)",
  values.ssh,
);
const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'inherit'], detached: true });
const samples: Sample[] = [];
let rest = '';
child.stdout.on('data', (chunk: Buffer) => {
  const lines = (rest + chunk.toString()).split('\n');
  rest = lines.pop() ?? '';
  for (const line of lines) {
    // docker stats redraws the screen with control sequences.
    // eslint-disable-next-line no-control-regex
    const [name, cpu, memory] = line.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').split(';');
    if (name && cpu && memory) samples.push({ name, cpu, memory });
  }
});
child.on('exit', (code) => {
  console.error(`docker stats stopped (exit code ${code})`);
  process.exit(1);
});
console.log('Measuring. Press Ctrl+C when the game is over.');
process.once('SIGINT', () => {
  child.removeAllListeners('exit');
  if (child.pid) process.kill(-child.pid);
  console.log(`\n${peaks(samples)}`);
  process.exit(samples.length > 0 ? 0 : 1);
});
