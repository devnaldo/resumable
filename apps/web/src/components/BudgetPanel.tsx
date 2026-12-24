import type { BudgetSummary } from '../api/types';

function percent(used: number, limit: number | null): number {
  if (limit === null || limit <= 0) return 0;
  return Math.min(100, Math.round((used / limit) * 100));
}

function microsLabel(value: string | null): string {
  if (value === null) return 'unlimited';
  const micros = Number(value);
  if (!Number.isFinite(micros)) return value;
  return `${(micros / 1_000_000).toFixed(6)} (micros ${value})`;
}

export function BudgetPanel({ budget }: { budget: BudgetSummary }) {
  const tokenPercent = percent(budget.usedTokens + budget.reservedTokens, budget.tokenLimit);
  const costUsed = BigInt(budget.usedCostMicros || '0');
  const costReserved = BigInt(budget.reservedCostMicros || '0');
  const costLimit = budget.costLimitMicros === null ? null : BigInt(budget.costLimitMicros);
  const costPercent =
    costLimit === null || costLimit <= 0n
      ? 0
      : Number(((costUsed + costReserved) * 100n) / costLimit);
  return (
    <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
      <div className="panel p-4">
        <div className="muted text-[10px] uppercase tracking-wider">Tokens</div>
        <div className="mono mt-1 text-lg">
          {budget.usedTokens.toLocaleString()} <span className="faint text-xs">used</span>
        </div>
        <div className="muted text-xs">
          {budget.reservedTokens.toLocaleString()} reserved · limit{' '}
          {budget.tokenLimit?.toLocaleString() ?? 'unlimited'}
        </div>
        <div className="progress mt-3">
          <span style={{ width: `${tokenPercent}%` }} />
        </div>
      </div>
      <div className="panel p-4">
        <div className="muted text-[10px] uppercase tracking-wider">Estimated cost</div>
        <div className="mono mt-1 text-sm">{microsLabel(budget.usedCostMicros)}</div>
        <div className="muted text-xs">
          reserved {budget.reservedCostMicros} · limit {microsLabel(budget.costLimitMicros)}
        </div>
        <div className="progress mt-3">
          <span style={{ width: `${costPercent}%`, background: 'var(--amber)' }} />
        </div>
        <div className="faint mt-2 text-[11px]">
          Pricing estimate, not a provider invoice or billed amount.
        </div>
      </div>
      <div className="panel p-4">
        <div className="muted text-[10px] uppercase tracking-wider">Model calls</div>
        <div className="mono mt-1 text-lg">{budget.modelCalls}</div>
        <div className="muted text-xs">limit {budget.modelCallLimit ?? 'unlimited'}</div>
      </div>
      <div className="panel p-4">
        <div className="muted text-[10px] uppercase tracking-wider">Tool calls</div>
        <div className="mono mt-1 text-lg">{budget.toolCalls}</div>
        <div className="muted text-xs">limit {budget.toolCallLimit ?? 'unlimited'}</div>
      </div>
    </div>
  );
}
