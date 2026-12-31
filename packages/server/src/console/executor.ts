import { spawn } from 'node:child_process';
import { t } from '../i18n';
import type { SymfonySettings } from '../project/settings';

export interface ConsoleCommand {
  command: string;
  args: string[];
  cwd: string;
}

export interface ConsoleResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  durationMs: number;
}

export type ConsoleErrorKind =
  | 'config' // réglages incomplets
  | 'not-found' // exécutable (php / docker) introuvable
  | 'spawn' // autre échec au lancement
  | 'exit' // code de sortie non nul
  | 'timeout'
  | 'aborted'
  | 'output-limit';

export class ConsoleError extends Error {
  constructor(
    readonly kind: ConsoleErrorKind,
    message: string,
    readonly command: ConsoleCommand | undefined,
    readonly stderr = '',
    readonly exitCode: number | null = null,
  ) {
    super(message);
    this.name = 'ConsoleError';
  }
}

export interface RunOptions {
  /** Défaut : 60 s (un cache:warmup à froid peut être long). */
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Taille cumulée max de stdout + stderr. Défaut : 64 Mo. */
  maxOutputBytes?: number;
}

const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_OUTPUT = 64 * 1024 * 1024;

/**
 * Construit la ligne de commande, sans shell (pas d'injection possible via les arguments).
 * - local  : <phpPath> <consolePath> <args…>
 * - docker : docker compose exec -T [-w <workdir>] <service> php <consolePath> <args…>
 *   (phpPath est un chemin de l'hôte : on utilise le `php` du conteneur.)
 */
export function buildConsoleCommand(settings: SymfonySettings, projectRoot: string, args: readonly string[]): ConsoleCommand {
  if (settings.executor === 'docker') {
    if (!settings.dockerService) {
      throw new ConsoleError('config', t('The symfony.dockerService setting is required by the docker executor.'), undefined);
    }
    const workdir = settings.dockerWorkdir ? ['-w', settings.dockerWorkdir] : [];
    return {
      command: 'docker',
      args: ['compose', 'exec', '-T', ...workdir, settings.dockerService, 'php', settings.consolePath, ...args],
      cwd: projectRoot,
    };
  }
  return { command: settings.phpPath, args: [settings.consolePath, ...args], cwd: projectRoot };
}

function describe(cmd: ConsoleCommand): string {
  return [cmd.command, ...cmd.args].join(' ');
}

/** Exécute `bin/console` et résout avec sa sortie ; rejette avec une ConsoleError typée. */
export function runConsole(
  settings: SymfonySettings,
  projectRoot: string,
  args: readonly string[],
  options: RunOptions = {},
): Promise<ConsoleResult> {
  const cmd = buildConsoleCommand(settings, projectRoot, args);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxOutput = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT;
  const started = Date.now();

  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new ConsoleError('aborted', t('Cancelled: {0}', describe(cmd)), cmd));
      return;
    }

    const child = spawn(cmd.command, cmd.args, {
      cwd: cmd.cwd,
      env: { ...process.env, NO_COLOR: '1', SYMFONY_DEPRECATIONS_HELPER: 'disabled' },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let outputBytes = 0;
    let settled = false;

    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      fn();
    };
    const fail = (kind: ConsoleErrorKind, message: string): void => {
      finish(() => {
        if (child.exitCode === null && !child.killed) child.kill();
        reject(new ConsoleError(kind, message, cmd, Buffer.concat(stderr).toString('utf8'), child.exitCode));
      });
    };

    const timer = setTimeout(() => fail('timeout', t('Timed out ({0} ms): {1}', timeoutMs, describe(cmd))), timeoutMs);
    const onAbort = (): void => fail('aborted', t('Cancelled: {0}', describe(cmd)));
    options.signal?.addEventListener('abort', onAbort, { once: true });

    const collect = (target: Buffer[]) => (chunk: Buffer) => {
      if (settled) return;
      outputBytes += chunk.length;
      if (outputBytes > maxOutput) {
        fail('output-limit', t('Output larger than {0} bytes: {1}', maxOutput, describe(cmd)));
        return;
      }
      target.push(chunk);
    };
    child.stdout.on('data', collect(stdout));
    child.stderr.on('data', collect(stderr));

    child.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') {
        const setting = settings.executor === 'docker' ? t('docker (installed and in the PATH?)') : 'symfony.phpPath';
        fail('not-found', t('Executable not found: {0} — check {1}.', cmd.command, setting));
      } else {
        fail('spawn', `Lancement impossible : ${describe(cmd)} (${err.message})`);
      }
    });

    child.on('close', (code) => {
      finish(() => {
        const out = Buffer.concat(stdout).toString('utf8');
        const err = Buffer.concat(stderr).toString('utf8');
        if (code === 0) {
          resolve({ stdout: out, stderr: err, exitCode: 0, durationMs: Date.now() - started });
        } else {
          const detail = err.trim().split(/\r?\n/).slice(-5).join('\n');
          reject(new ConsoleError('exit', `${t('Failed (code {0}): {1}', code ?? 'signal', describe(cmd))}${detail ? `\n${detail}` : ''}`, cmd, err, code));
        }
      });
    });
  });
}
