import type { ReactNode } from 'react';

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <header className="mb-6 flex flex-col gap-3 border-b border-app pb-4 md:flex-row md:items-end md:justify-between">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        {description ? <p className="muted mt-1 max-w-3xl text-sm">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}

export function Panel({
  title,
  description,
  actions,
  children,
  className = '',
}: {
  title?: string;
  description?: string;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`panel p-4 ${className}`}>
      {(title || actions) && (
        <div className="mb-3 flex items-start justify-between gap-3">
          <div>
            {title ? <h2 className="text-sm font-semibold">{title}</h2> : null}
            {description ? <p className="muted mt-1 text-xs">{description}</p> : null}
          </div>
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="panel-2 flex flex-col items-start gap-2 p-6">
      <h3 className="text-sm font-semibold">{title}</h3>
      <p className="muted max-w-xl text-sm">{description}</p>
      {action}
    </div>
  );
}

export function ErrorBanner({ error }: { error: Error | string | undefined }) {
  if (!error) return null;
  return (
    <div
      role="alert"
      className="mb-4 rounded-lg border p-3 text-sm"
      style={{
        borderColor: 'color-mix(in srgb, var(--red) 55%, var(--border))',
        color: 'var(--red)',
      }}
    >
      {typeof error === 'string' ? error : error.message}
    </div>
  );
}

export function Loading({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="muted flex items-center gap-2 p-4 text-sm" role="status">
      <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-current border-t-transparent" />
      {label}
    </div>
  );
}

export function JsonBlock({
  value,
  label,
  sensitive,
  defaultOpen = false,
}: {
  value: unknown;
  label?: string;
  sensitive?: boolean;
  defaultOpen?: boolean;
}) {
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  return (
    <details className="details" open={defaultOpen}>
      <summary>
        {label ?? 'Structured detail'}
        {sensitive ? (
          <span className="ml-2 text-[10px] uppercase tracking-wide">sensitive</span>
        ) : null}
      </summary>
      <pre className="json mt-2">{text}</pre>
    </details>
  );
}

export function Time({ value }: { value: string | null | undefined }) {
  if (!value) return <span className="faint">—</span>;
  return (
    <time dateTime={value} className="mono text-xs">
      {new Date(value).toLocaleString()}
    </time>
  );
}
