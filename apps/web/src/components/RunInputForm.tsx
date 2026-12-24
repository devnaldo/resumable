import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { validateRunInput, validateWorkflowDefinition } from '@resumable/engine/browser';
import { api, checkRunConnections } from '../api/client';
import type { WorkflowDefinition } from '../api/types';
import { useApiQuery } from '../hooks/useApiQuery';
import { ErrorBanner, Loading, Panel } from './Common';

interface RunInputProps {
  workspaceId: string;
  workflowId: string;
  version: number;
  onClose: () => void;
  onRun: (id: string) => void;
}

const limits = [
  ['tokenLimit', 'Token limit'],
  ['costLimitMicros', 'Cost limit (micro-units)'],
  ['modelCallLimit', 'Model call limit'],
  ['toolCallLimit', 'Tool call limit'],
] as const;

type Limit = (typeof limits)[number][0];

function parseField(type: string, raw: string): unknown {
  if (type === 'string') return raw;
  if (type === 'boolean') return raw === 'true';
  if (type === 'number' && raw.trim() !== '' && Number.isFinite(Number(raw))) return Number(raw);
  if (type === 'json') return JSON.parse(raw) as unknown;
  throw new Error('Enter a finite number.');
}

function VersionForm({
  definition,
  workspaceId,
  workflowId,
  version,
  onRun,
}: RunInputProps & { definition: WorkflowDefinition }) {
  const id = useId();
  const [fields, setFields] = useState<Record<string, string>>({});
  const [budgetFields, setBudgetFields] = useState<Partial<Record<Limit, string>>>({});
  const [json, setJson] = useState<string | null>(null);
  const [error, setError] = useState<Error>();
  const [busy, setBusy] = useState(false);
  const submission = useRef<{ fingerprint: string; key: string } | undefined>(undefined);
  const inFlight = useRef(false);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  function collectFields() {
    return Object.fromEntries(
      (definition.inputs ?? []).flatMap(({ name, type }) => {
        if (!Object.hasOwn(fields, name)) return [];
        try {
          return [[name, parseField(type, fields[name]!)]];
        } catch {
          throw new Error(`Enter a valid ${type} value for ${name}.`);
        }
      }),
    );
  }

  function toggleJson() {
    setError(undefined);
    try {
      if (json === null) {
        setJson(JSON.stringify(collectFields(), null, 2));
        return;
      }
      const parsed = JSON.parse(json) as unknown;
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        throw new Error('Run input must be a JSON object.');
      }
      const values = Object.entries(parsed);
      const inputTypes = new Map((definition.inputs ?? []).map(({ name, type }) => [name, type]));
      if (
        values.some(([name, value]) => {
          const type = inputTypes.get(name);
          return type !== 'json' && type !== typeof value;
        })
      ) {
        throw new Error(
          'The JSON contains undeclared fields or values that the generated form cannot represent.',
        );
      }
      setFields(
        Object.fromEntries(
          values.map(([name, value]) => [
            name,
            inputTypes.get(name) === 'json' ? JSON.stringify(value) : String(value),
          ]),
        ),
      );
      setJson(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause : new Error('Could not switch input modes.'));
    }
  }

  async function start(event: FormEvent) {
    event.preventDefault();
    if (inFlight.current) return;
    setError(undefined);
    try {
      const input: unknown = json === null ? collectFields() : JSON.parse(json);
      const validated = validateWorkflowDefinition(definition);
      if (!validated.valid) throw new Error('This published definition could not be loaded.');
      const checkedInput = validateRunInput(validated.definition, input);
      if (!checkedInput.valid) {
        throw new Error(
          checkedInput.issues.map(({ path, message }) => `${path.join('.')}: ${message}`).join(' '),
        );
      }
      const budget: Partial<Record<Limit, number>> = {};
      for (const [key, label] of limits) {
        const raw = budgetFields[key]?.trim();
        if (!raw) continue;
        const number = Number(raw);
        if (!Number.isSafeInteger(number) || number < 0)
          throw new Error(`${label} must be a non-negative integer.`);
        budget[key] = number;
      }
      const fingerprint = JSON.stringify([input, budget]);
      if (submission.current?.fingerprint !== fingerprint) {
        submission.current = { fingerprint, key: crypto.randomUUID() };
      }
      inFlight.current = true;
      setBusy(true);
      await checkRunConnections(workspaceId, definition);
      const result = await api.startRun(workspaceId, workflowId, input, budget, {
        version,
        idempotencyKey: submission.current.key,
      });
      if (active.current) onRun(result.run.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause : new Error('Could not start the run.'));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  function updateField(name: string, value: string | undefined) {
    setFields((previous) => {
      const next = { ...previous };
      if (value === undefined) delete next[name];
      else
        Object.defineProperty(next, name, {
          value,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      return next;
    });
  }

  return (
    <form className="grid gap-4" onSubmit={(event) => void start(event)}>
      <ErrorBanner error={error} />
      <button type="button" className="btn justify-self-start" onClick={toggleJson} disabled={busy}>
        {json === null ? 'Advanced JSON input' : 'Use input form'}
      </button>
      {json === null ? (
        (definition.inputs ?? []).map(({ name, type, required, default: fallback }, index) => {
          const hasValue = Object.hasOwn(fields, name);
          const value = hasValue ? fields[name]! : '';
          const label = `${name} (${type}${required !== false && fallback === undefined ? ', required' : ''})`;
          const fieldId = `${id}-input-${index}`;
          return (
            <div className="grid gap-1" key={name}>
              <label className="label" htmlFor={fieldId}>
                {label}
              </label>
              {type === 'boolean' ? (
                <select
                  className="input"
                  id={fieldId}
                  value={value}
                  onChange={(event) => updateField(name, event.target.value || undefined)}
                >
                  <option value="">Omit input</option>
                  <option value="true">True</option>
                  <option value="false">False</option>
                </select>
              ) : type === 'json' || type === 'string' ? (
                <textarea
                  className="input"
                  id={fieldId}
                  rows={type === 'string' ? 3 : 2}
                  value={value}
                  onChange={(event) => updateField(name, event.target.value)}
                />
              ) : (
                <input
                  className="input"
                  id={fieldId}
                  type="number"
                  step="any"
                  value={value}
                  onChange={(event) => updateField(name, event.target.value || undefined)}
                />
              )}
              {fallback !== undefined && (
                <span className="muted text-xs">
                  Default when omitted: {JSON.stringify(fallback)}
                </span>
              )}
              {hasValue && type !== 'boolean' && (
                <button
                  type="button"
                  className="btn justify-self-start"
                  onClick={() => updateField(name, undefined)}
                >
                  Omit {name}
                </button>
              )}
            </div>
          );
        })
      ) : (
        <label className="label">
          Run input JSON
          <textarea
            className="input block w-full font-mono"
            rows={5}
            value={json}
            onChange={(event) => setJson(event.target.value)}
          />
        </label>
      )}
      <details>
        <summary>Execution budgets</summary>
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          {limits.map(([key, label]) => (
            <label className="label" key={key}>
              {label}
              <input
                className="input block"
                type="number"
                min={0}
                step={1}
                value={budgetFields[key] ?? ''}
                onChange={(event) =>
                  setBudgetFields({ ...budgetFields, [key]: event.target.value })
                }
              />
            </label>
          ))}
        </div>
      </details>
      <button type="submit" className="btn btn-primary justify-self-start" disabled={busy}>
        {busy ? 'Starting run…' : 'Start run'}
      </button>
    </form>
  );
}

export function RunInputForm(props: RunInputProps) {
  const { workspaceId, workflowId, version, onClose } = props;
  const result = useApiQuery(
    () => api.version(workspaceId, workflowId, version),
    [workspaceId, workflowId, version],
  );
  const detail =
    result.data?.workflowId === workflowId && result.data.version === version
      ? result.data
      : undefined;
  return (
    <Panel
      title={`Run published version ${version}`}
      actions={
        <button className="btn" onClick={onClose}>
          Close
        </button>
      }
    >
      <ErrorBanner error={result.error} />
      {detail ? (
        <VersionForm
          key={`${workspaceId}:${workflowId}:${version}`}
          {...props}
          definition={detail.definition}
        />
      ) : (
        result.loading && <Loading label="Loading version inputs…" />
      )}
    </Panel>
  );
}
