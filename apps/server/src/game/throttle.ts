/**
 * Runs `task` at most once per `ms` for each key: at once the first time, and once more afterwards
 * when it was asked for in the meantime. So the last change is never lost.
 */
export function throttleByKey(ms: number, task: (key: string) => void): (key: string) => void {
  const again = new Map<string, boolean>();
  function run(key: string): void {
    again.set(key, false);
    task(key);
    setTimeout(() => {
      if (again.get(key)) run(key);
      else again.delete(key);
    }, ms).unref();
  }
  return (key) => {
    if (again.has(key)) again.set(key, true);
    else run(key);
  };
}
