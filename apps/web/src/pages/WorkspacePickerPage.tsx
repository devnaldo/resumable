import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { api } from '../api/client';
import { ErrorBanner, PageHeader, Panel } from '../components/Common';

export function WorkspacePickerPage() {
  const { workspaces, refresh } = useAuth();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [error, setError] = useState<Error | undefined>(undefined);
  const [busy, setBusy] = useState(false);

  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setError(undefined);
    try {
      const workspace = await api.createWorkspace(name.trim());
      await refresh();
      navigate(`/w/${workspace.id}/overview`);
    } catch (reason) {
      setError(reason instanceof Error ? reason : new Error('Workspace creation failed.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="mx-auto max-w-5xl p-6 md:p-10">
      <PageHeader
        title="Choose a workspace"
        description="Workspaces isolate workflows, runs, approvals, API keys, and execution history."
      />
      <div className="grid gap-5 lg:grid-cols-[1.4fr_1fr]">
        <Panel title="Your workspaces">
          {workspaces.length === 0 ? (
            <p className="muted text-sm">No workspaces yet. Create one to begin.</p>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              {workspaces.map((workspace) => (
                <button
                  key={workspace.id}
                  className="panel-2 p-4 text-left hover:border-[var(--accent)]"
                  onClick={() => navigate(`/w/${workspace.id}/overview`)}
                >
                  <div className="font-semibold">{workspace.name}</div>
                  <div className="muted mt-1 text-xs">{workspace.role}</div>
                  <div className="faint mono mt-3 text-[11px]">{workspace.id}</div>
                </button>
              ))}
            </div>
          )}
        </Panel>
        <Panel title="Create workspace">
          <form className="flex flex-col gap-3" onSubmit={(event) => void create(event)}>
            <ErrorBanner error={error} />
            <label className="label" htmlFor="workspace-name">
              Name
            </label>
            <input
              id="workspace-name"
              className="input"
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={100}
              required
            />
            <button className="btn btn-primary" disabled={busy} type="submit">
              {busy ? 'Creating…' : 'Create workspace'}
            </button>
          </form>
        </Panel>
      </div>
    </main>
  );
}
