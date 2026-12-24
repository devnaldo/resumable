import { constants } from 'node:fs';
import { mkdir, open, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, resolve } from 'node:path';
import { flagString, type ParsedArgs } from './args.js';

export interface CliEnvironment {
  RESUMABLE_BASE_URL?: string;
  RESUMABLE_API_KEY?: string;
  RESUMABLE_API_KEY_FILE?: string;
  RESUMABLE_WORKSPACE_ID?: string;
  RESUMABLE_CONFIG?: string;
}

export interface CliConfig {
  baseUrl: string;
  apiKey?: string;
  workspaceId?: string;
  configPath: string;
}

export interface ConfigFile {
  baseUrl?: string;
  workspaceId?: string;
}

export const DEFAULT_BASE_URL = 'http://127.0.0.1:4000/api/v1';
const MAX_CONFIG_BYTES = 16 * 1024;
const MAX_KEY_BYTES = 4 * 1024;

export class CliConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CliConfigurationError';
  }
}

function expandHome(path: string): string {
  if (path === '~') return homedir();
  if (path.startsWith('~/')) return resolve(homedir(), path.slice(2));
  return path;
}

export function configLocation(cwd: string, flags: ParsedArgs, env: CliEnvironment) {
  const explicit = (flagString(flags, 'config') ?? env.RESUMABLE_CONFIG)?.trim();
  return {
    path: resolve(cwd, explicit ? expandHome(explicit) : '.resumable.json'),
    explicit: Boolean(explicit),
  };
}

async function readBoundedFile(handle: Awaited<ReturnType<typeof open>>, maxBytes: number) {
  const buffer = Buffer.alloc(maxBytes + 1);
  let total = 0;
  while (total < buffer.length) {
    const { bytesRead } = await handle.read(buffer, total, buffer.length - total, null);
    if (bytesRead === 0) return buffer.toString('utf8', 0, total);
    total += bytesRead;
  }
  throw new CliConfigurationError(`File exceeds ${maxBytes} bytes.`);
}

async function readConfigFile(path: string): Promise<ConfigFile> {
  let file;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw new CliConfigurationError(`Configuration file ${path} could not be read.`);
  }
  let parsed: unknown;
  try {
    if (!(await file.stat()).isFile()) {
      throw new CliConfigurationError('Configuration path must be a regular file.');
    }
    parsed = JSON.parse(await readBoundedFile(file, MAX_CONFIG_BYTES));
  } catch (error) {
    if (error instanceof CliConfigurationError) throw error;
    throw new CliConfigurationError(`Configuration file ${path} is not valid JSON.`);
  } finally {
    await file.close();
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new CliConfigurationError(`Configuration file ${path} must contain a JSON object.`);
  }
  const record = parsed as Record<string, unknown>;
  if ('apiKey' in record || 'api_key' in record) {
    throw new CliConfigurationError(
      'Do not store API keys in Resumable configuration files. Use RESUMABLE_API_KEY or RESUMABLE_API_KEY_FILE.',
    );
  }
  const baseUrl = record['baseUrl'];
  const workspaceId = record['workspaceId'];
  if (baseUrl !== undefined && typeof baseUrl !== 'string') {
    throw new CliConfigurationError('Configuration baseUrl must be a string.');
  }
  if (workspaceId !== undefined && typeof workspaceId !== 'string') {
    throw new CliConfigurationError('Configuration workspaceId must be a string.');
  }
  return {
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    ...(workspaceId !== undefined ? { workspaceId } : {}),
  };
}

async function readKeyFile(path: string): Promise<string> {
  const resolved = expandHome(path);
  let file;
  try {
    const noFollow = process.platform === 'win32' ? 0 : constants.O_NOFOLLOW;
    file = await open(resolved, constants.O_RDONLY | constants.O_NONBLOCK | noFollow);
  } catch {
    throw new CliConfigurationError(`API key file ${resolved} could not be read.`);
  }
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new CliConfigurationError('API key path must be a regular file.');
    if (process.platform !== 'win32' && (info.mode & 0o077) !== 0) {
      throw new CliConfigurationError(
        `API key file ${resolved} must not be readable by group or others (chmod 600).`,
      );
    }
    const key = (await readBoundedFile(file, MAX_KEY_BYTES)).trim();
    if (key === '') throw new CliConfigurationError('API key file is empty.');
    return key;
  } finally {
    await file.close();
  }
}

export async function loadConfig(input: {
  cwd: string;
  flags: ParsedArgs;
  env: CliEnvironment;
  requireApiKey?: boolean;
}): Promise<CliConfig> {
  const { path: configPath, explicit: explicitConfig } = configLocation(
    input.cwd,
    input.flags,
    input.env,
  );
  const file = await readConfigFile(configPath);
  const explicitBaseUrl = flagString(input.flags, 'base-url') ?? input.env.RESUMABLE_BASE_URL;
  if (
    explicitBaseUrl === undefined &&
    !explicitConfig &&
    file.baseUrl !== undefined &&
    file.baseUrl !== DEFAULT_BASE_URL
  ) {
    throw new CliConfigurationError(
      'Refusing a custom baseUrl from project-local .resumable.json. Set RESUMABLE_BASE_URL or --base-url, or use an explicit --config path.',
    );
  }
  const envKey = input.env.RESUMABLE_API_KEY?.trim();
  const keyFile = input.env.RESUMABLE_API_KEY_FILE?.trim();
  if (envKey !== undefined && envKey !== '' && keyFile !== undefined && keyFile !== '') {
    throw new CliConfigurationError('Set only one of RESUMABLE_API_KEY or RESUMABLE_API_KEY_FILE.');
  }
  const apiKey =
    envKey !== undefined && envKey !== ''
      ? envKey
      : keyFile !== undefined && keyFile !== ''
        ? await readKeyFile(keyFile)
        : undefined;
  if (input.requireApiKey === true && apiKey === undefined) {
    throw new CliConfigurationError(
      'No API key configured. Set RESUMABLE_API_KEY or RESUMABLE_API_KEY_FILE. Do not pass secrets as command arguments.',
    );
  }
  const workspaceId =
    flagString(input.flags, 'workspace') ?? input.env.RESUMABLE_WORKSPACE_ID ?? file.workspaceId;
  return {
    baseUrl: explicitBaseUrl ?? file.baseUrl ?? DEFAULT_BASE_URL,
    ...(apiKey !== undefined ? { apiKey } : {}),
    ...(workspaceId !== undefined ? { workspaceId } : {}),
    configPath,
  };
}

export async function writeConfigFile(
  path: string,
  config: ConfigFile,
  force: boolean,
): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  try {
    await writeFile(path, `${JSON.stringify(config, null, 2)}\n`, {
      mode: 0o644,
      flag: force
        ? constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW
        : 'wx',
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new CliConfigurationError(
        `Configuration file ${path} already exists. Use --force to replace it.`,
      );
    }
    throw new CliConfigurationError(`Configuration file ${path} could not be written.`);
  }
}

export function resolveInputPath(cwd: string, value: string): string {
  return isAbsolute(value) ? value : resolve(cwd, value);
}
