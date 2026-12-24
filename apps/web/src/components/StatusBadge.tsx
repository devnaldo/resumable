export function StatusBadge({ status }: { status: string | null | undefined }) {
  const value = status ?? 'unknown';
  return (
    <span className={`badge status-${value}`} title={value} data-status={value}>
      <span aria-hidden="true">●</span>
      {value.replaceAll('_', ' ')}
    </span>
  );
}
