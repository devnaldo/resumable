import { useState, type FormEvent } from 'react';
import { useParams } from 'react-router';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { useApiQuery } from '../hooks/useApiQuery';
import { ErrorBanner, PageHeader, Panel } from '../components/Common';

export function SettingsPage() {
  const { workspaceId = '' } = useParams();
  const { workspaces } = useAuth();
  const role = workspaces.find((workspace) => workspace.id === workspaceId)?.role;
  const members = useApiQuery(() => api.members(workspaceId), [workspaceId]);
  const [email, setEmail] = useState('');
  const [memberRole, setMemberRole] = useState<'owner' | 'member'>('member');
  const [error, setError] = useState<Error | undefined>(undefined);
  const [busy, setBusy] = useState(false);

  const add = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      await api.addMember(workspaceId, email.trim(), memberRole);
      setEmail('');
      members.refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason : new Error('Member could not be added.'));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (userId: string) => {
    setError(undefined);
    try {
      await api.removeMember(workspaceId, userId);
      members.refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason : new Error('Member could not be removed.'));
    }
  };

  return (
    <>
      <PageHeader
        title="Workspace settings"
        description="Membership and authorization boundaries for this workspace."
      />
      <ErrorBanner error={members.error ?? error} />
      <div className="grid gap-5 grid-cols-[minmax(0,1fr)] lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <Panel
          title="Members"
          description="Owners manage membership and API keys. Owners and members can approve human decisions."
        >
          <div className="overflow-x-auto">
            <table className="table">
              <thead>
                <tr>
                  <th>Member</th>
                  <th>Email</th>
                  <th>Role</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {members.data?.map((member) => (
                  <tr key={member.userId}>
                    <td className="font-semibold">{member.displayName}</td>
                    <td className="muted">{member.email}</td>
                    <td>
                      <span className="badge">{member.role}</span>
                    </td>
                    <td className="text-right">
                      {role === 'owner' && member.role !== 'owner' ? (
                        <button
                          className="btn btn-danger px-2 py-1 text-xs"
                          onClick={() => void remove(member.userId)}
                        >
                          Remove
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="faint mono mt-3 text-[11px]">workspace {workspaceId}</div>
        </Panel>
        {role === 'owner' ? (
          <Panel
            title="Add member"
            description="The user must already have a local Resumable account."
          >
            <form className="flex flex-col gap-3" onSubmit={(event) => void add(event)}>
              <div>
                <label className="label" htmlFor="member-email">
                  Email
                </label>
                <input
                  id="member-email"
                  className="input"
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  required
                />
              </div>
              <div>
                <label className="label" htmlFor="member-role">
                  Role
                </label>
                <select
                  id="member-role"
                  className="input"
                  value={memberRole}
                  onChange={(event) => setMemberRole(event.target.value as 'owner' | 'member')}
                >
                  <option value="member">Member</option>
                  <option value="owner">Owner</option>
                </select>
              </div>
              <button className="btn btn-primary" disabled={busy} type="submit">
                {busy ? 'Adding…' : 'Add member'}
              </button>
            </form>
          </Panel>
        ) : (
          <Panel title="Member access" description="Only workspace owners can manage membership.">
            <p className="muted text-sm">Your role is member.</p>
          </Panel>
        )}
      </div>
    </>
  );
}
