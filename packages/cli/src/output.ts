import type { RunBudgetSummary, RunListItem, RunSummary, TaskSummary } from '@resumable/sdk';

export function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

export function table(headers: string[], rows: Array<Array<string | number | null>>): string {
  const widths = headers.map((header, index) =>
    Math.max(header.length, ...rows.map((row) => String(row[index] ?? '').length)),
  );
  const line = (cells: Array<string | number | null>): string =>
    cells
      .map((cell, index) => String(cell ?? '').padEnd(widths[index] ?? 0))
      .join('  ')
      .trimEnd();
  return `${[line(headers), ...rows.map((row) => line(row))].join('\n')}\n`;
}

export function formatRun(run: RunSummary | RunListItem): string {
  return (
    [
      `run        ${run.id}`,
      `status     ${run.status}`,
      `workflow   ${run.workflowId} v${run.workflowVersion}`,
      `created    ${run.createdAt}`,
      ...('finishedAt' in run && run.finishedAt !== null ? [`finished   ${run.finishedAt}`] : []),
      ...('cancelRequestedAt' in run && run.cancelRequestedAt !== null
        ? [`cancelled  ${run.cancelRequestedAt}`]
        : []),
    ].join('\n') + '\n'
  );
}

export function formatTask(task: TaskSummary): string {
  return `${task.nodeId.padEnd(28)} ${task.status.padEnd(18)} ${task.attemptCount}/${task.maxAttempts + task.operatorAttemptAllowance} ${task.effectSafety}\n`;
}

export function formatBudget(budget: RunBudgetSummary): string {
  return (
    [
      `tokens     ${budget.usedTokens} used, ${budget.reservedTokens} reserved, ${budget.tokenLimit ?? 'unlimited'} limit`,
      `cost       ${budget.usedCostMicros} used, ${budget.reservedCostMicros} reserved, ${budget.costLimitMicros ?? 'unlimited'} limit (micros)`,
      `calls      ${budget.modelCalls} model (${budget.modelCallLimit ?? 'unlimited'}), ${budget.toolCalls} tool (${budget.toolCallLimit ?? 'unlimited'})`,
    ].join('\n') + '\n'
  );
}
