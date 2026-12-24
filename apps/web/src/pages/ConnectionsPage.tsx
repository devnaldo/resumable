import { useEffect, useState, type FormEvent } from 'react';
import { useParams } from 'react-router';
import { api, ApiError } from '../api/client';
import type { ProviderConnection, ProviderCheck } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { ErrorBanner, Loading, PageHeader, Panel } from '../components/Common';
import { useApiQuery } from '../hooks/useApiQuery';

const providerNames = { gemini: 'Gemini', openai: 'OpenAI' };

function connectionError(error: unknown): Error {
  if (error instanceof ApiError) {
    if (error.status === 409) return new Error('This connection changed. Refresh and try again.');
    if (error.status === 403) return new Error('A workspace owner must manage this connection.');
    if (error.status === 503)
      return new Error('Ask the installation operator to check the credential keyring.');
    if (error.status === 429)
      return new Error('Too many connection checks. Wait a moment and retry.');
  }
  return new Error(
    'Could not complete the connection request. Check the connection details and try again.',
  );
}

function diagnostic(check?: ProviderCheck | null) {
  if (!check) return 'Metadata access has not been checked.';
  if (check.state === 'queued' || check.state === 'pending' || check.state === 'running')
    return 'Checking metadata access…';
  const code = check.resultCode?.toLowerCase();
  if (check.state === 'succeeded' || code === 'ok')
    return 'Metadata access succeeded. Inference was not tested.';
  switch (code) {
    case 'authentication':
    case 'invalid_credentials':
      return 'Credentials were rejected. Rotate the API key.';
    case 'permission_denied':
    case 'insufficient_permission':
    case 'insufficient_permissions':
      return 'The provider denied access. Check API key permissions.';
    case 'rate_limit':
      return 'The provider limited requests. Check your quota or retry later.';
    case 'timeout':
      return 'The provider timed out. Try again.';
    case 'network':
    case 'network_error':
      return 'The worker could not reach the provider. Ask the installation operator to check connectivity.';
    case 'model_discovery_unavailable':
      return 'This provider could not list models. Enter a model ID in the editor.';
    case 'provider_unavailable':
      return 'The provider is unavailable. Try again later.';
    case 'credential_unavailable':
    case 'keyring_unavailable':
      return 'The worker could not unlock the credential. Ask the installation operator to check the keyring.';
    default:
      return 'Metadata access could not be confirmed. Check the credential and try again.';
  }
}

export function ConnectionsPage() {
  const { workspaceId = '' } = useParams();
  const { workspaces } = useAuth();
  const owner = workspaces.some((item) => item.id === workspaceId && item.role === 'owner');
  const connections = useApiQuery((signal) => api.connections(workspaceId, signal), [workspaceId]);
  const [error, setError] = useState<Error>();
  const [creating, setCreating] = useState(false);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const body = {
      name: String(fields.get('name') ?? ''),
      provider: fields.get('provider') === 'openai' ? ('openai' as const) : ('gemini' as const),
      apiKey: String(fields.get('apiKey') ?? ''),
    };
    const credential = form.elements.namedItem('apiKey');
    if (credential instanceof HTMLInputElement) credential.value = '';
    setCreating(true);
    setError(undefined);
    try {
      await api.createConnection(workspaceId, body);
      form.reset();
      connections.refresh();
    } catch (reason) {
      setError(connectionError(reason));
    } finally {
      setCreating(false);
    }
  }

  return (
    <>
      <PageHeader
        title="Connections"
        description="Connect a model provider and choose it in an LLM or AI agent node."
      />
      <ErrorBanner
        error={error ?? (connections.error ? connectionError(connections.error) : undefined)}
      />
      {owner && (
        <Panel title="Add a connection" className="mb-4">
          <form onSubmit={(event) => void create(event)} className="grid gap-3 sm:grid-cols-2">
            <label className="label">
              Connection name
              <input className="input" name="name" maxLength={100} required />
            </label>
            <label className="label">
              Provider
              <select className="input" name="provider">
                <option value="gemini">Gemini</option>
                <option value="openai">OpenAI</option>
              </select>
            </label>
            <label className="label">
              API key
              <input
                className="input"
                name="apiKey"
                type="password"
                autoComplete="off"
                maxLength={2048}
                required
              />
            </label>
            <button className="btn btn-primary self-end" disabled={creating}>
              Add connection
            </button>
          </form>
        </Panel>
      )}
      {connections.loading && !connections.data && <Loading label="Loading connections…" />}
      {connections.data?.length === 0 && (
        <p className="muted">
          No connections yet.{' '}
          {owner
            ? 'Add a Gemini or OpenAI connection to get started.'
            : 'Ask a workspace owner to add one.'}
        </p>
      )}
      <div className="grid gap-4">
        {connections.data?.map((connection) => (
          <ConnectionCard
            key={connection.id}
            connection={connection}
            owner={owner}
            workspace={workspaceId}
            refresh={connections.refresh}
          />
        ))}
      </div>
    </>
  );
}

function ConnectionCard({
  connection,
  owner,
  workspace,
  refresh,
}: {
  connection: ProviderConnection;
  owner: boolean;
  workspace: string;
  refresh: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error>();
  const [checking, setChecking] = useState<string>();
  const [showModels, setShowModels] = useState(false);
  const models = useApiQuery(
    (signal) =>
      showModels ? api.connectionModels(workspace, connection.id, signal) : Promise.resolve([]),
    [workspace, connection.id, connection.revision, connection.lastCheck?.finishedAt, showModels],
  );

  useEffect(() => {
    if (!checking) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const deadline = Date.now() + 30_000;
    async function poll(id: string) {
      try {
        const check = await api.connectionCheck(workspace, connection.id, id, controller.signal);
        if (controller.signal.aborted) return;
        if (check.finishedAt || !['queued', 'pending', 'running'].includes(check.state)) {
          setChecking(undefined);
          refresh();
          return;
        }
        if (Date.now() >= deadline) throw new Error('Check timed out');
        timer = setTimeout(() => void poll(id), 750);
      } catch {
        if (!controller.signal.aborted) {
          setError(
            new Error('The check did not finish in time. Refresh to see its latest result.'),
          );
          setChecking(undefined);
        }
      }
    }
    void poll(checking);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [workspace, connection.id, checking, refresh]);

  async function perform(
    action: 'rotate' | 'enable' | 'disable' | 'revoke' | 'delete' | 'check' | 'rename',
    value?: string,
  ) {
    if (
      action === 'delete' &&
      !window.confirm(
        'Delete this connection? Published workflows that use it will need a replacement connection.',
      )
    )
      return;
    if (
      action === 'revoke' &&
      !window.confirm(
        'Revoke the stored credential? Add a replacement key before enabling this connection again.',
      )
    )
      return;
    setBusy(true);
    setError(undefined);
    try {
      if (action === 'check') {
        const check = await api.checkConnection(workspace, connection.id);
        setChecking(check.id);
      } else if (action === 'rename' && value !== undefined) {
        await api.renameConnection(workspace, connection.id, connection.revision, value);
        refresh();
      } else if (action !== 'rename') {
        await api.connectionAction(workspace, connection.id, action, connection.revision, value);
        refresh();
      }
    } catch (reason) {
      setError(connectionError(reason));
      refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel title={connection.name}>
      <p className="muted">
        {providerNames[connection.provider]} · {connection.state}
      </p>
      <p role="status" className="mt-2">
        {checking ? 'Checking metadata access…' : diagnostic(connection.lastCheck)}
      </p>
      <ErrorBanner error={error} />
      <button className="btn mt-2" onClick={() => setShowModels(!showModels)}>
        {showModels ? 'Hide models' : 'Show models'}
      </button>
      {showModels &&
        (models.loading ? (
          <Loading label="Loading models…" />
        ) : models.error ? (
          <p className="muted">Could not load models. You can enter a model ID in the editor.</p>
        ) : models.data?.length ? (
          <ul className="mt-2 list-disc pl-5">
            {models.data.map((model) => (
              <li key={model.id}>
                {model.label} <code>{model.id}</code>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted mt-2">
            No models discovered. Test the connection or enter a model ID in the editor.
          </p>
        ))}
      {owner && connection.state !== 'deleted' && (
        <>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              className="btn"
              disabled={busy || Boolean(checking) || connection.state !== 'enabled'}
              onClick={() => void perform('check')}
            >
              Test connection
            </button>
            {(connection.state === 'enabled' || connection.state === 'disabled') && (
              <button
                className="btn"
                disabled={busy}
                onClick={() => void perform(connection.state === 'enabled' ? 'disable' : 'enable')}
              >
                {connection.state === 'enabled' ? 'Disable' : 'Enable'}
              </button>
            )}
            {connection.state !== 'revoked' && (
              <button className="btn" disabled={busy} onClick={() => void perform('revoke')}>
                Revoke credential
              </button>
            )}
            <button className="btn" disabled={busy} onClick={() => void perform('delete')}>
              Delete connection
            </button>
          </div>
          <form
            key={connection.name}
            className="mt-3 flex flex-wrap items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              const name = String(
                new FormData(event.currentTarget).get('connectionName') ?? '',
              ).trim();
              if (name && name !== connection.name) void perform('rename', name);
            }}
          >
            <label className="label flex-1">
              New connection name
              <input
                className="input"
                name="connectionName"
                defaultValue={connection.name}
                maxLength={100}
                required
              />
            </label>
            <button className="btn" disabled={busy}>
              Rename connection
            </button>
          </form>
          <form
            className="mt-3 flex flex-wrap items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              const field = event.currentTarget.elements.namedItem('replacement');
              if (!(field instanceof HTMLInputElement)) return;
              const secret = field.value;
              field.value = '';
              void perform('rotate', secret);
            }}
          >
            <label className="label flex-1">
              Replacement API key
              <input
                className="input"
                name="replacement"
                type="password"
                autoComplete="off"
                maxLength={2048}
                required
              />
            </label>
            <button className="btn" disabled={busy}>
              Rotate credential
            </button>
          </form>
        </>
      )}
    </Panel>
  );
}
