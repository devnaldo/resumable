import { BadRequestException } from '@nestjs/common';
import type { z } from 'zod';

export function isPostgresText(value: string): boolean {
  return !value.includes('\0') && !/\p{Surrogate}/u.test(value);
}

function safePaths(error: z.ZodError): string[] {
  return [
    ...new Set(
      error.issues.map((issue) => {
        const path = issue.path
          .map((part) => (typeof part === 'symbol' ? String(part) : String(part)))
          .join('.');
        return path.length > 0 ? path : 'body';
      }),
    ),
  ].slice(0, 20);
}

/**
 * Parses untrusted input and throws a safe 400. Only field paths are returned;
 * rejected values are never echoed into a response or log.
 */
export function parseOrThrow<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const result = schema.safeParse(input);

  if (!result.success) {
    throw new BadRequestException(`Validation failed: ${safePaths(result.error).join(', ')}`);
  }

  return result.data;
}
