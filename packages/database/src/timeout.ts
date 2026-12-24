export class DatabaseTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Database operation exceeded ${timeoutMs}ms`);
    this.name = 'DatabaseTimeoutError';
  }
}
