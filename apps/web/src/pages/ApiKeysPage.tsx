import { useState, type FormEvent } from 'react';
import { useParams } from 'react-router';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { useApiQuery } from '../hooks/useApiQuery';
import { EmptyState, ErrorBanner, PageHeader, Panel, Time } from '../components/Common';

const SCOPES = [
  'workflows:read',
  'workflows:write',
  'runs:read',
  'runs:write',
  'runs:resolve',
  'approvals:read',
  'approvals:write',
] as const;

export function ApiKeysPage() {
  const { workspaceId = '' } = useParams();
  const { workspaces } = useAuth();
  const owner = workspaces.some(
    (workspace) => workspace.id === workspaceId && workspace.role === 'owner',
  );
  return owner ? (
    <ApiKeyManagement key={workspaceId} workspaceId={workspaceId} />
  ) : (
    <PageHeader title="API keys" description="Only workspace owners can manage API keys." />
  );
}

function ApiKeyManagement({ workspaceId }: { workspaceId: string }) {
  const keys = useApiQuery((signal) => api.apiKeys(workspaceId, signal), [workspaceId]);
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<string[]>(['runs:read']);
  const [secret, setSecret] = useState<string | undefined>(undefined);
  const [error, setError] = useState<Error | undefined>(undefined);
  const [busy, setBusy] = useState(false);

  const [revoking, setRevoking] = useState<string>();
  const [revoked, setRevoked] = useState<Set<string>>(() => new Set());

  const create = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      const created = await api.createApiKey(workspaceId, name.trim(), scopes);
      setSecret(created.secret);
      setName('');
      keys.refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason : new Error('API key could not be created.'));
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (keyId: string) => {
    setRevoking(keyId);
    setError(undefined);
    try {
      await api.revokeApiKey(workspaceId, keyId);
      setRevoked((current) => new Set(current).add(keyId));
      keys.refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason : new Error('API key could not be revoked.'));
    } finally {
      setRevoking(undefined);
    }
  };

  return (
    <>
      <PageHeader
        title="API keys"
        description="Workspace-scoped, least-privilege credentials. Raw secrets are shown once and never stored in browser storage."
      />
      <ErrorBanner error={keys.error ?? error} />
      {secret ? (
        <Panel
          title="Copy this secret now"
          description="It will not be shown again. Store it in a local secret manager or environment file."
          className="mb-5"
        >
          <div className="mono break-all rounded border border-[var(--amber)] bg-[var(--panel-2)] p-3 text-sm">
            {secret}
          </div>
          <button className="btn mt-3" onClick={() => void navigator.clipboard?.writeText(secret)}>
            Copy secret
          </button>
        </Panel>
      ) : null}
      <div className="grid gap-5 grid-cols-[minmax(0,1fr)] lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <Panel title="Workspace keys" className="min-w-0">
          {keys.data?.length === 0 ? (
            <EmptyState
              title="No API keys"
              description="Create a scoped key for CI, scripts, or worker-adjacent automation."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Status</th>
                    <th aria-label="Actions" />
                    <th>Prefix</th>
                    <th>Scopes</th>
                    <th>Created</th>
                  </tr>
                </thead>
                <tbody>
                  {keys.data?.map((key) => (
                    <tr key={key.id}>
                      <td className="font-semibold">{key.name}</td>
                      <td>{key.revokedAt || revoked.has(key.id) ? 'Revoked' : 'Active'}</td>
                      <td className="text-right">
                        {key.revokedAt || revoked.has(key.id) ? null : (
                          <button
                            className="btn btn-danger px-2 py-1 text-xs"
                            disabled={revoking !== undefined}
                            onClick={() => void revoke(key.id)}
                          >
                            {revoking === key.id ? 'Revoking…' : 'Revoke'}
                          </button>
                        )}
                      </td>
                      <td className="mono text-xs">{key.prefix}</td>
                      <td className="mono text-[11px]">{key.scopes.join(', ')}</td>
                      <td>
                        <Time value={key.createdAt} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
        <Panel title="Create key">
          <form className="flex flex-col gap-3" onSubmit={(event) => void create(event)}>
            <div>
              <label className="label" htmlFor="key-name">
                Name
              </label>
              <input
                id="key-name"
                className="input"
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={100}
                required
              />
            </div>
            <fieldset>
              <legend className="label">Scopes</legend>
              <div className="grid grid-cols-1 gap-1">
                {SCOPES.map((scope) => (
                  <label key={scope} className="flex items-center gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={scopes.includes(scope)}
                      onChange={(event) =>
                        setScopes((current) =>
                          event.target.checked
                            ? [...current, scope]
                            : current.filter((entry) => entry !== scope),
                        )
                      }
                    />
                    <span className="mono">{scope}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            <button
              className="btn btn-primary"
              disabled={busy || scopes.length === 0}
              type="submit"
            >
              {busy ? 'Creating…' : 'Create key'}
            </button>
          </form>
        </Panel>
      </div>
    </>
  );
}
