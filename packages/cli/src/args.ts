export class CliUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CliUsageError';
  }
}

const BOOLEAN_FLAGS = new Set(['json', 'help', 'yes', 'force', 'no-stop-on-terminal']);

export interface ParsedArgs {
  command: string | undefined;
  subcommand: string | undefined;
  positionals: string[];
  flags: Map<string, string | true>;
}

export function parseArgs(argv: readonly string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags = new Map<string, string | true>();
  let endOfFlags = false;

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]!;
    if (endOfFlags) {
      positionals.push(token);
      continue;
    }
    if (token === '--') {
      endOfFlags = true;
      continue;
    }
    if (!token.startsWith('--')) {
      if (token.startsWith('-') && token !== '-') {
        throw new CliUsageError(`Unknown short option ${token}. Use --help for usage.`);
      }
      positionals.push(token);
      continue;
    }
    const equals = token.indexOf('=');
    const name = token.slice(2, equals >= 0 ? equals : undefined);
    if (name === '') throw new CliUsageError('Empty option name.');
    if (BOOLEAN_FLAGS.has(name)) {
      if (equals >= 0) throw new CliUsageError(`Option --${name} does not take a value.`);
      flags.set(name, true);
      continue;
    }
    if (equals >= 0) {
      flags.set(name, token.slice(equals + 1));
      continue;
    }
    const value = argv[index + 1];
    if (value === undefined) throw new CliUsageError(`Option --${name} requires a value.`);
    flags.set(name, value);
    index += 1;
  }

  const first = positionals[0];
  if (first === undefined) {
    return { command: undefined, subcommand: undefined, positionals: [], flags };
  }
  if (['workflow', 'run', 'approval', 'replay', 'resolution'].includes(first)) {
    return {
      command: first,
      subcommand: positionals[1],
      positionals: positionals.slice(2),
      flags,
    };
  }
  return {
    command: first,
    subcommand: undefined,
    positionals: positionals.slice(1),
    flags,
  };
}

export function flagString(args: ParsedArgs, name: string): string | undefined {
  const value = args.flags.get(name);
  if (value === undefined || value === true) return undefined;
  return value;
}

export function requireFlag(args: ParsedArgs, name: string): string {
  const value = flagString(args, name);
  if (value === undefined || value === '') {
    throw new CliUsageError(`Missing required option --${name}.`);
  }
  return value;
}

export function flagNumber(args: ParsedArgs, name: string): number | undefined {
  const value = flagString(args, name);
  if (value === undefined) return undefined;
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 0) {
    throw new CliUsageError(`Option --${name} must be a non-negative integer.`);
  }
  return number;
}

export function intFlag(args: ParsedArgs, name: string, min = 0): number | undefined {
  const value = flagNumber(args, name);
  if (value === undefined) return undefined;
  if (value < min) throw new CliUsageError(`Option --${name} must be at least ${min}.`);
  return value;
}

export function rejectUnknownFlags(args: ParsedArgs, allowed: readonly string[]): void {
  const allowedNames = new Set(allowed);
  for (const name of args.flags.keys()) {
    if (!allowedNames.has(name)) {
      throw new CliUsageError(`Unknown option --${name}. Use --help.`);
    }
  }
}
