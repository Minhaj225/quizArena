import path from 'node:path';

/**
 * How to run a shell command in the folder of the stack, as [program, arguments]: of the local
 * one, or of the server that `ssh <host>` reaches.
 */
export function onServer(command: string, ssh?: string): [string, string[]] {
  if (ssh === undefined) {
    return [path.join(import.meta.dirname, '..', 'local.sh'), ['run', command]];
  }
  // A leading dash would be an option for ssh.
  if (!/^[A-Za-z0-9][\w.@-]*$/.test(ssh)) throw new Error('--ssh takes the name of a host');
  return ['ssh', [ssh, `cd /opt/quizarena && ${command}`]];
}
