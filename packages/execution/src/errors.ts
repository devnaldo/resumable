export class ExecutionError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ExecutionError';
  }
}

export class ExecutionNotFoundError extends ExecutionError {
  constructor(message = 'Execution resource not found.') {
    super('EXECUTION_NOT_FOUND', message);
    this.name = 'ExecutionNotFoundError';
  }
}

export class ExecutionConflictError extends ExecutionError {
  constructor(message = 'Execution request conflicts with current state.') {
    super('EXECUTION_CONFLICT', message);
    this.name = 'ExecutionConflictError';
  }
}

export class InvalidRunInputError extends ExecutionError {
  readonly issues: Array<{ path: string; message: string }>;

  constructor(issues: Array<{ path: string; message: string }>) {
    super('INVALID_RUN_INPUT', 'Workflow run input is invalid.');
    this.name = 'InvalidRunInputError';
    this.issues = issues;
  }
}

export class IdempotencyConflictError extends ExecutionError {
  constructor() {
    super('IDEMPOTENCY_CONFLICT', 'Idempotency key was used with a different request.');
    this.name = 'IdempotencyConflictError';
  }
}

export class StaleAttemptError extends ExecutionError {
  constructor(message = 'Task attempt is no longer current.') {
    super('STALE_ATTEMPT', message);
    this.name = 'StaleAttemptError';
  }
}

export class ProviderConnectionUnavailableError extends ExecutionError {
  constructor() {
    super(
      'PROVIDER_CONNECTION_UNAVAILABLE',
      'A provider connection for this workflow is unavailable. Check Connections or edit the workflow and publish a new version.',
    );
    this.name = 'ProviderConnectionUnavailableError';
  }
}
