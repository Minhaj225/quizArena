/** One line of `docker stats`. */
export type Sample = { name: string; cpu: string; memory: string };

const MIB = { B: 1 / 1024 ** 2, KiB: 1 / 1024, MiB: 1, GiB: 1024 };

function toMib(usage: string): number {
  const [, value, unit] = /^([\d.]+)(B|KiB|MiB|GiB)/.exec(usage) ?? [];
  return Number(value) * MIB[unit as keyof typeof MIB];
}

/** The highest CPU and memory of every container, as a table. */
export function peaks(samples: Sample[]): string {
  const highest = new Map<string, { cpu: number; memory: number; n: number }>();
  for (const { name, cpu, memory } of samples) {
    const now = { cpu: parseFloat(cpu), memory: toMib(memory) };
    // A container that is restarting has no numbers.
    if (Number.isNaN(now.cpu) || Number.isNaN(now.memory)) continue;
    const before = highest.get(name) ?? { cpu: 0, memory: 0, n: 0 };
    highest.set(name, {
      cpu: Math.max(before.cpu, now.cpu),
      memory: Math.max(before.memory, now.memory),
      n: before.n + 1,
    });
  }
  const rows = [...highest].map(([name, { cpu, memory, n }]) => {
    const columns = [name.padEnd(32), `${cpu.toFixed(1)}%`.padEnd(10), `${memory.toFixed(1)} MiB`];
    return `${columns.join(' ')} (${n} ${n === 1 ? 'sample' : 'samples'})`;
  });
  return ['Peak CPU (100% = one core) and memory:', ...rows].join('\n');
}
