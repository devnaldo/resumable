import 'reflect-metadata';
import { inject } from 'vitest';

declare module 'vitest' {
  export interface ProvidedContext {
    databaseConnectionUrl: string;
  }
}

process.env['DATABASE_URL'] = inject('databaseConnectionUrl');
