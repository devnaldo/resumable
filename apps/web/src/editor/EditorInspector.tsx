import { cloneElement, useEffect, useId, useState, type ReactElement } from 'react';
import { api } from '../api/client';
import { useApiQuery } from '../hooks/useApiQuery';
import type { WorkflowDefinition, WorkflowNode } from '../api/types';
import { duplicateNode, eligibleReferences, renameNode, type EditorDocument } from './editor-state';

type Issue = { path: (string | number)[]; message: string };
type Input = NonNullable<WorkflowDefinition['inputs']>[number];
const identifier = /^(?!__proto__$)[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
const providers = [
  ['simulated', 'Simulated (fixture)'],
  ['fixture-risk', 'PR risk (fixture)'],
  ['openai', 'OpenAI-compatible (worker configuration)'],
  ['gemini', 'Gemini (worker configuration)'],
] as const;
const agentTools = [
  'calculator',
  'text_stats',
  'http_get',
  'transform_data',
  'mock_lookup',
  'simulated_side_effect',
];

function Field({ label, children }: { label: string; children: ReactElement<{ id?: string }> }) {
  const id = useId();
  return (
    <div className="grid gap-1 text-sm">
      <label htmlFor={id}>{label}</label>
      {cloneElement(children, { id })}
    </div>
  );
}

function NameField({
  label,
  value,
  onCommit,
  disabled,
}: {
  label: string;
  value: string;
  onCommit: (value: string) => boolean;
  disabled?: boolean;
}) {
  const [pending, setPending] = useState<string>();
  return (
    <Field label={label}>
      <input
        className="input"
        disabled={disabled}
        value={pending ?? value}
        onChange={(event) => setPending(event.target.value)}
        onBlur={() => {
          if (pending !== undefined && pending !== value) onCommit(pending);
          setPending(undefined);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            event.currentTarget.blur();
          }
        }}
      />
    </Field>
  );
}

function ValueEditor({
  label,
  value,
  onChange,
  onError,
  type = 'json',
}: {
  label: string;
  value: unknown;
  onChange: (value: unknown) => void;
  onError: (message: string) => void;
  type?: string;
}) {
  const [pending, setPending] = useState<string>();
  if (type === 'boolean') {
    return (
      <Field label={label}>
        <select
          className="input"
          value={value === undefined ? '' : String(value)}
          onChange={(event) =>
            onChange(event.target.value === '' ? undefined : event.target.value === 'true')
          }
        >
          <option value="">None</option>
          <option value="true">True</option>
          <option value="false">False</option>
        </select>
      </Field>
    );
  }
  if (type === 'string' || type === 'number') {
    return (
      <Field label={label}>
        <input
          className="input"
          type={type === 'number' ? 'number' : 'text'}
          step={type === 'number' ? 'any' : undefined}
          value={value == null ? '' : String(value)}
          onChange={(event) =>
            onChange(
              type === 'number'
                ? event.target.value === ''
                  ? undefined
                  : event.target.valueAsNumber
                : event.target.value,
            )
          }
        />
      </Field>
    );
  }
  return (
    <Field label={label}>
      <textarea
        className="input mono"
        rows={3}
        value={pending ?? (value === undefined ? '' : JSON.stringify(value, null, 2))}
        onChange={(event) => setPending(event.target.value)}
        onBlur={() => {
          if (pending === undefined) return;
          try {
            onChange(pending.trim() ? JSON.parse(pending) : undefined);
            setPending(undefined);
          } catch {
            onError(`${label} must be valid JSON.`);
          }
        }}
      />
    </Field>
  );
}

function nextName(prefix: string, names: readonly string[]): string {
  let candidate = prefix;
  for (let suffix = 2; names.includes(candidate); suffix++) candidate = `${prefix}_${suffix}`;
  return candidate;
}

function replaceReference(
  definition: WorkflowDefinition,
  oldRef: string,
  newRef?: string,
): WorkflowNode[] {
  return definition.nodes.map((node) => {
    if (!node.inputs || !Object.values(node.inputs).includes(oldRef)) return node;
    return {
      ...node,
      inputs: Object.fromEntries(
        Object.entries(node.inputs).flatMap(([alias, ref]) =>
          ref !== oldRef ? [[alias, ref]] : newRef ? [[alias, newRef]] : [],
        ),
      ),
    };
  });
}

function assign<T extends object>(record: T, key: string, value: unknown): T {
  const result = { ...record, [key]: value };
  if (value === undefined) delete (result as Record<string, unknown>)[key];
  return result;
}

export function EditorInspector({
  document,
  selectedId,
  onChange,
  onSelect,
  onError,
  issues = [],
  frozen = false,
  workspaceId,
}: {
  document: EditorDocument;
  selectedId?: string | undefined;
  onChange: (document: EditorDocument) => void;
  onSelect: (id: string) => void;
  onError: (message: string) => void;
  issues?: Issue[];
  frozen?: boolean;
  workspaceId?: string;
}) {
  const { definition } = document;
  const index = definition.nodes.findIndex((node) => node.id === selectedId);
  const node = definition.nodes[index];
  const connectionId =
    typeof node?.config?.['connectionId'] === 'string' ? node.config['connectionId'] : undefined;
  const modelNode = node?.type === 'llm' || node?.type === 'agent';
  const connections = useApiQuery(
    (signal) =>
      workspaceId && modelNode ? api.connections(workspaceId, signal) : Promise.resolve([]),
    [workspaceId, modelNode],
  );
  const connection = connections.data?.find((item) => item.id === connectionId);
  const enabledConnection = connection?.state === 'enabled' ? connection : undefined;
  const models = useApiQuery(
    (signal) =>
      workspaceId && enabledConnection
        ? api.connectionModels(workspaceId, enabledConnection.id, signal)
        : Promise.resolve([]),
    [
      workspaceId,
      enabledConnection?.id,
      enabledConnection?.revision,
      enabledConnection?.lastCheck?.finishedAt,
    ],
  );
  const refresh = connections.refresh;
  useEffect(() => {
    if (!workspaceId || !modelNode) return;
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [workspaceId, modelNode, refresh]);
  const setDefinition = (next: WorkflowDefinition) => onChange({ ...document, definition: next });
  const inputs = definition.inputs ?? [];
  const inputNames = inputs.map(({ name }) => name);
  const report = (message: string) => {
    onError(message);
    return false;
  };
  const errorList = (prefix: (string | number)[]) => {
    const matches = issues.filter((issue) =>
      prefix.every((part, position) => part === issue.path[position]),
    );
    return matches.length > 0 ? (
      <ul aria-label="Configuration issues" className="text-sm text-red-300">
        {matches.map((issue, i) => (
          <li key={i}>
            {issue.path.slice(prefix.length).join('.') || 'Configuration'} · {issue.message}
          </li>
        ))}
      </ul>
    ) : null;
  };

  if (!node) {
    function updateInput(position: number, updated: Input) {
      const original = inputs[position]!;
      const nodes =
        original.name === updated.name
          ? definition.nodes
          : replaceReference(definition, `$inputs.${original.name}`, `$inputs.${updated.name}`);
      setDefinition({
        ...definition,
        nodes,
        inputs: inputs.map((input, i) => (i === position ? updated : input)),
      });
    }
    return (
      <section className="grid gap-3" aria-label="Workflow inputs">
        <h2 className="font-semibold">Workflow inputs</h2>
        <p className="muted text-sm">
          These fields appear when starting a published run. Map them to any node in its inspector.
        </p>
        {inputs.map((input, i) => (
          <fieldset key={i} className="grid gap-2 border p-2">
            <legend>{input.name}</legend>
            <NameField
              label="Input name"
              value={input.name}
              onCommit={(name) => {
                if (!identifier.test(name) || inputNames.includes(name))
                  return report('Use a unique input name starting with a letter or underscore.');
                updateInput(i, { ...input, name });
                return true;
              }}
            />
            <Field label="Input type">
              <select
                className="input"
                value={input.type}
                onChange={(event) => {
                  if (
                    input.default !== undefined &&
                    !window.confirm('Changing type clears the default value. Continue?')
                  )
                    return;
                  updateInput(
                    i,
                    assign({ ...input, type: event.target.value }, 'default', undefined),
                  );
                }}
              >
                <option value="string">Text</option>
                <option value="number">Number</option>
                <option value="boolean">Boolean</option>
                <option value="json">JSON</option>
              </select>
            </Field>
            <label className="text-sm">
              <input
                type="checkbox"
                checked={input.required !== false}
                onChange={(event) => updateInput(i, { ...input, required: event.target.checked })}
              />{' '}
              Required
            </label>
            <ValueEditor
              key={input.type}
              label="Default value"
              type={input.type}
              value={input.default}
              onChange={(value) => updateInput(i, assign(input, 'default', value))}
              onError={onError}
            />
            {input.default !== undefined && (
              <button
                className="btn"
                type="button"
                onClick={() => updateInput(i, assign(input, 'default', undefined))}
              >
                Clear default
              </button>
            )}
            <button
              className="btn"
              type="button"
              onClick={() => {
                const ref = `$inputs.${input.name}`;
                if (
                  definition.nodes.some((item) => Object.values(item.inputs ?? {}).includes(ref)) &&
                  !window.confirm('Removing this input clears its mappings. Continue?')
                )
                  return;
                setDefinition({
                  ...definition,
                  inputs: inputs.filter((_, position) => position !== i),
                  nodes: replaceReference(definition, ref),
                });
              }}
            >
              Remove input
            </button>
          </fieldset>
        ))}
        <button
          className="btn"
          type="button"
          onClick={() =>
            setDefinition({
              ...definition,
              inputs: [...inputs, { name: nextName('input', inputNames), type: 'string' }],
            })
          }
        >
          Add workflow input
        </button>
        {errorList(['inputs'])}
      </section>
    );
  }

  const update = (next: WorkflowNode) =>
    setDefinition({
      ...definition,
      nodes: definition.nodes.map((item, i) => (i === index ? next : item)),
    });
  const config = node.config ?? {};
  const changeConfig = (key: string, value: unknown) =>
    update({ ...node, config: assign(config, key, value) });
  const controls = {
    text: (label: string, key: string, placeholder?: string) => (
      <Field label={label}>
        <input
          className="input"
          value={String(config[key] ?? '')}
          placeholder={placeholder}
          onChange={(event) => changeConfig(key, event.target.value || undefined)}
        />
      </Field>
    ),
    area: (label: string, key: string) => (
      <Field label={label}>
        <textarea
          className="input"
          rows={3}
          value={String(config[key] ?? '')}
          onChange={(event) => changeConfig(key, event.target.value || undefined)}
        />
      </Field>
    ),
    number: (label: string, key: string, min: number, max: number, step = 1, fallback?: number) => (
      <Field label={label}>
        <input
          className="input"
          type="number"
          min={min}
          max={max}
          step={step}
          value={String(config[key] ?? '')}
          placeholder={fallback?.toString()}
          onChange={(event) =>
            changeConfig(key, event.target.value === '' ? undefined : event.target.valueAsNumber)
          }
        />
      </Field>
    ),
  };
  const choices = eligibleReferences(definition, node.id);
  const mappings = node.inputs ?? {};
  const outputs = node.outputs ?? [];
  const response = (config['responseFormat'] ?? {}) as Record<string, unknown>;
  const provider = typeof config['provider'] === 'string' ? config['provider'] : 'simulated';
  const tool = typeof config['tool'] === 'string' ? config['tool'] : '';
  const parameters = (config['parameters'] ?? {}) as Record<string, unknown>;
  return (
    <section key={node.id} className="grid gap-3" aria-label="Node configuration">
      <h2 className="break-all font-semibold">{node.id}</h2>
      {errorList(['nodes', index])}
      <NameField
        label="Node ID"
        value={node.id}
        disabled={frozen}
        onCommit={(id) => {
          try {
            onChange(renameNode(document, node.id, id));
            onSelect(id);
            return true;
          } catch (error) {
            return report(error instanceof Error ? error.message : 'Could not rename node.');
          }
        }}
      />
      <button
        className="btn"
        type="button"
        disabled={frozen}
        onClick={() => {
          try {
            const next = duplicateNode(document, node.id);
            onChange(next);
            onSelect(next.definition.nodes.at(-1)!.id);
          } catch (error) {
            onError(error instanceof Error ? error.message : 'Could not duplicate node.');
          }
        }}
      >
        Duplicate node
      </button>
      {(node.type === 'llm' || node.type === 'agent') && (
        <>
          <Field label="Provider">
            <select
              className="input"
              value={connectionId ? `connection:${connectionId}` : provider}
              onChange={(event) => {
                const value = event.target.value;
                const selected = connections.data?.find(
                  (item) => `connection:${item.id}` === value,
                );
                const next = { ...config };
                delete next['connectionId'];
                if (selected) {
                  next['connectionId'] = selected.id;
                  next['provider'] = selected.provider;
                  delete next['model'];
                } else {
                  next['provider'] = value;
                }
                update({ ...node, config: next });
              }}
            >
              {connectionId && !connection && (
                <option value={`connection:${connectionId}`}>
                  {connections.loading ? 'Loading connection…' : 'Unavailable connection'}
                </option>
              )}
              {connections.data
                ?.filter((item) => item.state === 'enabled' || item.id === connectionId)
                .map((item) => (
                  <option
                    key={item.id}
                    value={`connection:${item.id}`}
                    disabled={item.state !== 'enabled'}
                  >
                    {item.name} · {item.provider}
                    {item.state === 'enabled' ? '' : ` · ${item.state}`}
                  </option>
                ))}
              {!connectionId && !providers.some(([name]) => name === provider) && (
                <option value={provider}>{provider} (imported)</option>
              )}
              {providers.map(([name, label]) => (
                <option value={name} key={name}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
          <p className="muted text-xs">
            {connectionId
              ? enabledConnection
                ? 'Model availability depends on your provider account. You can also enter a model ID.'
                : connections.loading
                  ? 'Checking connection availability…'
                  : 'This connection is unavailable. Choose an enabled connection before running.'
              : provider === 'simulated' && node.type === 'agent'
                ? 'The standard simulator returns one fixture response. It does not request tools.'
                : provider === 'openai' || provider === 'gemini'
                  ? `Configure ${provider === 'openai' ? 'OPENAI_API_KEY' : 'GEMINI_API_KEY'} on the worker and grant this workspace access through LLM_CREDENTIAL_WORKSPACE_IDS. Availability is checked during execution.`
                  : 'Fixture providers return deterministic responses for local testing.'}
          </p>
          {workspaceId && (
            <a
              className="text-sm underline"
              href={`/w/${workspaceId}/connections`}
              target="_blank"
              rel="noreferrer"
            >
              Manage connections (opens in a new tab)
            </a>
          )}
          {enabledConnection && Boolean(models.data?.length) && (
            <Field label="Discovered model">
              <select
                className="input"
                value={
                  models.data?.some(({ id }) => id === config['model'])
                    ? String(config['model'])
                    : ''
                }
                onChange={(event) => {
                  if (event.target.value) changeConfig('model', event.target.value);
                }}
              >
                <option value="">Select a discovered model</option>
                {models.data?.map(({ id, label }) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
          )}
          {controls.text('Model', 'model', node.type === 'agent' ? 'mock-model' : undefined)}
          {controls.area('System instructions', 'systemPrompt')}
          {node.type === 'llm' && (
            <>
              {controls.area('Prompt', 'prompt')}
              {controls.number('Temperature', 'temperature', 0, 2, 0.1)}
              {controls.number('Output token limit', 'maxOutputTokens', 1, 200_000)}
            </>
          )}
          {node.type === 'agent' && (
            <>
              {controls.text('Agent name', 'agent')}
              {controls.area('Instructions', 'instructions')}
              <fieldset className="grid gap-1">
                <legend>Allowed agent tools</legend>
                {agentTools.map((name) => {
                  const tools = Array.isArray(config['tools']) ? config['tools'] : [];
                  return (
                    <label key={name}>
                      <input
                        type="checkbox"
                        checked={tools.includes(name)}
                        onChange={(event) =>
                          changeConfig(
                            'tools',
                            event.target.checked
                              ? [...tools, name]
                              : tools.filter((item) => item !== name),
                          )
                        }
                      />{' '}
                      {name}
                      {name === 'http_get'
                        ? ' · GitHub stars and forks (sends owner/name to GitHub)'
                        : name === 'text_stats'
                          ? ' · Words and characters'
                          : ''}
                      {name === 'mock_lookup' || name === 'simulated_side_effect'
                        ? ' (fixture)'
                        : ''}
                    </label>
                  );
                })}
              </fieldset>
              {controls.number('Iteration limit', 'maxIterations', 1, 64, 1, 8)}
              {controls.number('Model call limit', 'maxModelCalls', 1, 64, 1, 8)}
              {controls.number('Tool call limit', 'maxToolCalls', 0, 64, 1, 16)}
              {controls.number('Duration limit (seconds)', 'maxDurationSeconds', 1, 3600, 1, 300)}
              {controls.number(
                'Context limit (bytes)',
                'maxContextBytes',
                1024,
                120_000,
                1,
                120_000,
              )}
            </>
          )}
          <Field label="Response format">
            <select
              className="input"
              value={String(response['type'] ?? '')}
              onChange={(event) => {
                const type = event.target.value;
                changeConfig(
                  'responseFormat',
                  type === ''
                    ? undefined
                    : type === 'json_schema'
                      ? { type, name: 'result', schema: { type: 'object', properties: {} } }
                      : { type },
                );
              }}
            >
              <option value="">Default</option>
              <option value="text">Text</option>
              <option value="json_object">JSON object</option>
              <option value="json_schema">JSON Schema</option>
            </select>
          </Field>
          {response['type'] === 'json_schema' && (
            <SchemaEditor
              response={response}
              onChange={(value) => changeConfig('responseFormat', value)}
              onError={onError}
            />
          )}
        </>
      )}
      {node.type === 'tool' && (
        <>
          <Field label="Tool">
            <select
              className="input"
              value={tool}
              onChange={(event) => {
                const value = event.target.value;
                if (!value) return changeConfig('tool', undefined);
                update({
                  ...node,
                  config: { tool: value },
                  outputs:
                    value === 'github_stats_v1'
                      ? ['stars', 'forks']
                      : value === 'text_stats_v1'
                        ? ['words', 'characters']
                        : ['pullRequest'],
                });
              }}
            >
              <option value="">Select a tool</option>
              <option value="github_pr_fetch">GitHub pull request (read only)</option>
              <option value="github_stats_v1">HTTP GET · GitHub statistics</option>
              <option value="text_stats_v1">Text statistics</option>
              {tool && !['github_pr_fetch', 'github_stats_v1', 'text_stats_v1'].includes(tool) && (
                <option value={tool}>{tool} (imported; simulated fallback)</option>
              )}
            </select>
          </Field>
          {tool === 'github_stats_v1' && (
            <p className="muted text-sm">
              Map repository to a public owner/name. This sends the name to GitHub. Returns stars,
              forks and repository. No token needed.
            </p>
          )}
          {tool === 'text_stats_v1' && (
            <p className="muted text-sm">
              Map text to a string. Returns words and characters. Counts Unicode code points,
              including spaces.
            </p>
          )}
          {tool === 'github_pr_fetch' && (
            <>
              <label>
                <input
                  type="checkbox"
                  checked={parameters['fixture'] === true}
                  onChange={(event) =>
                    changeConfig('parameters', { ...parameters, fixture: event.target.checked })
                  }
                />{' '}
                Use GitHub fixture
              </label>
              <p className="muted text-sm">
                Map repository text and an integer pullNumber below. An optional fixture mapping can
                also enable fixture mode. Recognized outputs include repository, pullRequest, files,
                truncated, and limits.
              </p>
            </>
          )}
        </>
      )}
      {node.type === 'human_approval' && (
        <>
          {controls.area('Approval instructions', 'instructions')}
          {controls.area('Request reason', 'reason')}
          {controls.number('Expiration (seconds)', 'expiresInSeconds', 60, 604_800)}
          <p className="muted text-sm">
            Mapped inputs are shown as review context. Result fields include decision, approvalId,
            decidedAt, decidedBy, and reason.
          </p>
        </>
      )}
      {node.type === 'transform' && (
        <>
          {controls.area('Description', 'description')}
          <p className="muted text-sm">
            An output with the same name as a mapped input passes that value through. Other outputs
            contain the transform result envelope.
          </p>
        </>
      )}

      <fieldset className="grid gap-2">
        <legend>Data mappings</legend>
        <p className="muted text-sm">
          Dependencies set execution order. Choose values independently from workflow inputs or
          upstream outputs.
        </p>
        {Object.entries(mappings).map(([alias, reference]) => (
          <div className="grid gap-1" key={alias}>
            <NameField
              label="Input alias"
              value={alias}
              onCommit={(next) => {
                if (!identifier.test(next) || Object.hasOwn(mappings, next))
                  return report('Use a unique input alias starting with a letter or underscore.');
                update({
                  ...node,
                  inputs: Object.fromEntries(
                    Object.entries(mappings).map(([key, value]) => [
                      key === alias ? next : key,
                      value,
                    ]),
                  ),
                });
                return true;
              }}
            />
            <Field label={`Source for ${alias}`}>
              <select
                className="input"
                value={reference}
                onChange={(event) =>
                  update({ ...node, inputs: { ...mappings, [alias]: event.target.value } })
                }
              >
                <option value="">Choose a source</option>
                {reference && !choices.some((choice) => choice.value === reference) && (
                  <option value={reference}>Unavailable · {reference}</option>
                )}
                {choices.map((choice) => (
                  <option key={choice.value} value={choice.value}>
                    {choice.label}
                  </option>
                ))}
              </select>
            </Field>
            <button
              className="btn"
              type="button"
              onClick={() => update({ ...node, inputs: assign(mappings, alias, undefined) })}
            >
              Remove mapping
            </button>
          </div>
        ))}
        <button
          className="btn"
          type="button"
          onClick={() =>
            update({
              ...node,
              inputs: { ...mappings, [nextName('input', Object.keys(mappings))]: '' },
            })
          }
        >
          Add mapping
        </button>
      </fieldset>
      <fieldset className="grid gap-2">
        <legend>Outputs</legend>
        {(node.type === 'llm' || node.type === 'agent') && (
          <p className="muted text-sm">
            Use one output for the whole response, or output names that match returned fields.
          </p>
        )}
        {outputs.map((output, i) => (
          <div className="grid gap-1" key={i}>
            <NameField
              label="Output name"
              value={output}
              onCommit={(name) => {
                if (!identifier.test(name) || outputs.includes(name))
                  return report('Use a unique output name starting with a letter or underscore.');
                const nodes = replaceReference(
                  definition,
                  `$nodes.${node.id}.outputs.${output}`,
                  `$nodes.${node.id}.outputs.${name}`,
                );
                setDefinition({
                  ...definition,
                  nodes: nodes.map((item, position) =>
                    position !== index
                      ? item
                      : {
                          ...item,
                          outputs: outputs.map((value, outputIndex) =>
                            outputIndex === i ? name : value,
                          ),
                        },
                  ),
                });
                return true;
              }}
            />
            <button
              className="btn"
              type="button"
              onClick={() => {
                const ref = `$nodes.${node.id}.outputs.${output}`;
                if (
                  definition.nodes.some((item) => Object.values(item.inputs ?? {}).includes(ref)) &&
                  !window.confirm('Removing this output clears its downstream mappings. Continue?')
                )
                  return;
                const nodes = replaceReference(definition, ref);
                setDefinition({
                  ...definition,
                  nodes: nodes.map((item, position) =>
                    position !== index
                      ? item
                      : { ...item, outputs: outputs.filter((_, outputIndex) => outputIndex !== i) },
                  ),
                });
              }}
            >
              Remove output
            </button>
          </div>
        ))}
        <button
          className="btn"
          type="button"
          onClick={() =>
            update({
              ...node,
              outputs: [
                ...outputs,
                nextName(node.type === 'human_approval' ? 'decision' : 'result', outputs),
              ],
            })
          }
        >
          Add output
        </button>
      </fieldset>
      <ExecutionSettings node={node} onChange={update} />
    </section>
  );
}

function SchemaEditor({
  response,
  onChange,
  onError,
}: {
  response: Record<string, unknown>;
  onChange: (value: Record<string, unknown>) => void;
  onError: (message: string) => void;
}) {
  const current = response['schema'];
  const schema =
    current && typeof current === 'object' && !Array.isArray(current)
      ? (current as Record<string, unknown>)
      : undefined;
  const properties = schema?.['properties'];
  const required = schema?.['required'];
  const simple =
    schema?.['type'] === 'object' &&
    properties &&
    typeof properties === 'object' &&
    !Array.isArray(properties) &&
    Object.keys(schema).every((key) => ['type', 'properties', 'required'].includes(key)) &&
    (required === undefined ||
      (Array.isArray(required) &&
        required.every((name) => typeof name === 'string' && Object.hasOwn(properties, name)))) &&
    Object.values(properties).every(
      (value: unknown) =>
        value !== null &&
        typeof value === 'object' &&
        Object.keys(value).length === 1 &&
        ['string', 'integer', 'number', 'boolean'].includes(
          String((value as { type?: string }).type),
        ),
    );
  const fields = simple ? (properties as Record<string, { type: string }>) : {};
  const requiredFields = Array.isArray(required) ? required : [];
  const update = (nextFields: typeof fields, nextRequired = requiredFields) => {
    const next = { ...schema, properties: nextFields };
    onChange({
      ...response,
      schema:
        nextRequired.length || required !== undefined ? { ...next, required: nextRequired } : next,
    });
  };
  return (
    <>
      <Field label="Schema name">
        <input
          className="input"
          value={String(response['name'] ?? '')}
          onChange={(event) => onChange({ ...response, name: event.target.value })}
        />
      </Field>
      <Field label="Strict schema">
        <select
          className="input"
          value={String(response['strict'] ?? '')}
          onChange={(event) =>
            onChange(
              assign(
                response,
                'strict',
                event.target.value === '' ? undefined : event.target.value === 'true',
              ),
            )
          }
        >
          <option value="">Default</option>
          <option value="true">On</option>
          <option value="false">Off</option>
        </select>
      </Field>
      {simple && (
        <fieldset className="grid gap-2">
          <legend>Object properties</legend>
          {Object.entries(fields).map(([name, shape]) => (
            <div className="grid gap-1" key={name}>
              <NameField
                label="Property name"
                value={name}
                onCommit={(next) => {
                  if (!identifier.test(next) || Object.hasOwn(fields, next)) {
                    onError('Use a unique property name.');
                    return false;
                  }
                  update(
                    Object.fromEntries(
                      Object.entries(fields).map(([key, value]) => [
                        key === name ? next : key,
                        value,
                      ]),
                    ),
                    requiredFields.map((key) => (key === name ? next : key)),
                  );
                  return true;
                }}
              />
              <Field label={`Type for ${name}`}>
                <select
                  className="input"
                  value={shape.type}
                  onChange={(event) => update({ ...fields, [name]: { type: event.target.value } })}
                >
                  <option value="string">Text</option>
                  <option value="integer">Integer</option>
                  <option value="number">Number</option>
                  <option value="boolean">Boolean</option>
                </select>
              </Field>
              <label>
                <input
                  type="checkbox"
                  checked={requiredFields.includes(name)}
                  onChange={(event) =>
                    update(
                      fields,
                      event.target.checked
                        ? [...requiredFields, name]
                        : requiredFields.filter((key) => key !== name),
                    )
                  }
                />{' '}
                Required property
              </label>
              <button
                className="btn"
                type="button"
                onClick={() =>
                  update(
                    assign(fields, name, undefined),
                    requiredFields.filter((key) => key !== name),
                  )
                }
              >
                Remove property
              </button>
            </div>
          ))}
          <button
            className="btn"
            type="button"
            onClick={() =>
              update({ ...fields, [nextName('property', Object.keys(fields))]: { type: 'string' } })
            }
          >
            Add property
          </button>
        </fieldset>
      )}
      <details>
        <summary>Advanced response schema</summary>
        <ValueEditor
          label="Response schema JSON"
          value={current}
          onChange={(value) => onChange(assign(response, 'schema', value))}
          onError={onError}
        />
      </details>
    </>
  );
}

function ExecutionSettings({
  node,
  onChange,
}: {
  node: WorkflowNode;
  onChange: (node: WorkflowNode) => void;
}) {
  if (node.type === 'human_approval') return null;
  const number = (value: string) => (value === '' ? undefined : Number(value));
  return (
    <details>
      <summary>Execution settings</summary>
      <div className="grid gap-2">
        <Field label="Timeout (seconds)">
          <input
            className="input"
            type="number"
            min={1}
            max={86400}
            value={node.timeoutSeconds ?? ''}
            onChange={(event) =>
              onChange(assign(node, 'timeoutSeconds', number(event.target.value)))
            }
          />
        </Field>
        <Field label="Maximum attempts">
          <input
            className="input"
            type="number"
            min={1}
            max={10}
            placeholder="1"
            value={node.retry?.maxAttempts ?? ''}
            onChange={(event) => {
              const value = number(event.target.value);
              const retry = assign(node.retry ?? {}, 'maxAttempts', value);
              onChange(assign(node, 'retry', Object.keys(retry).length ? retry : undefined));
            }}
          />
        </Field>
        <Field label="Retry backoff (seconds)">
          <input
            className="input"
            type="number"
            min={0}
            max={3600}
            step="any"
            placeholder="0"
            value={node.retry?.backoffSeconds ?? ''}
            onChange={(event) => {
              const value = number(event.target.value);
              const retry = assign(node.retry ?? {}, 'backoffSeconds', value);
              onChange(assign(node, 'retry', Object.keys(retry).length ? retry : undefined));
            }}
          />
        </Field>
        <p className="muted text-xs">Retries are subject to the engine’s effect-safety rules.</p>
      </div>
    </details>
  );
}
