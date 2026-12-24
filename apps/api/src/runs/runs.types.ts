export interface StartRunBudgetInput {
  tokenLimit?: number | undefined;
  costLimitMicros?: number | undefined;
  modelCallLimit?: number | undefined;
  toolCallLimit?: number | undefined;
}

export interface StartRunInput {
  version?: number | undefined;
  input?: unknown;
  budget?: StartRunBudgetInput | undefined;
  idempotencyKey?: string | undefined;
}
