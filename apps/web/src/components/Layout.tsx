import { useEffect, useState } from 'react';
import { NavLink, Outlet, useNavigate, useParams } from 'react-router';
import { useAuth } from '../auth/AuthContext';

const NAV = [
  ['Overview', 'overview'],
  ['Workflows', 'workflows'],
  ['Runs', 'runs'],
  ['Approvals', 'approvals'],
  ['PR risk', 'pr-risk'],
  ['Playground', 'playground'],
  ['Connections', 'connections'],
  ['API keys', 'api-keys'],
  ['Settings', 'settings'],
] as const;

export function Layout() {
  const { workspaces, user, logout } = useAuth();
  const { workspaceId } = useParams();
  const navigate = useNavigate();
  const workspace = workspaces.find((entry) => entry.id === workspaceId);
  const [theme, setTheme] = useState<'dark' | 'light'>(() =>
    sessionStorage.getItem('resumable-theme') === 'light' ? 'light' : 'dark',
  );

  useEffect(() => {
    document.documentElement.classList.toggle('light', theme === 'light');
    sessionStorage.setItem('resumable-theme', theme);
  }, [theme]);

  if (!workspace) {
    return (
      <div className="p-8">
        <h1 className="text-lg font-semibold">Workspace unavailable</h1>
        <p className="muted mt-2 text-sm">You do not have access to this workspace.</p>
        <button className="btn mt-4" onClick={() => navigate('/workspaces')}>
          Choose workspace
        </button>
      </div>
    );
  }

  const links = NAV.filter(([, slug]) => slug !== 'api-keys' || workspace.role === 'owner');
  const signOut = () => void logout().then(() => navigate('/login'));

  return (
    <div className="flex min-h-screen">
      <aside
        className="surface hidden w-60 shrink-0 flex-col border-r p-4 md:flex"
        style={{ borderColor: 'var(--border)' }}
      >
        <div className="mb-6">
          <div className="brand">Resumable</div>
          <div className="faint mono mt-1 text-[11px]">Workflow studio</div>
        </div>
        <div className="panel-2 mb-5 p-3">
          <div className="muted text-[10px] uppercase tracking-wider">Workspace</div>
          <div className="mt-1 truncate text-sm font-semibold">{workspace.name}</div>
          <div className="faint mt-1 text-xs">{workspace.role}</div>
        </div>
        <nav className="flex flex-col gap-1" aria-label="Workspace">
          {links.map(([label, slug]) => (
            <NavLink
              key={slug}
              to={`/w/${workspace.id}/${slug}`}
              className={({ isActive }) => `nav-link${isActive ? ' active' : ''}`}
            >
              <span aria-hidden="true" className="mono faint text-xs">
                {String(NAV.findIndex((item) => item[1] === slug) + 1).padStart(2, '0')}
              </span>
              {label}
            </NavLink>
          ))}
        </nav>
        <div className="mt-auto border-t pt-3" style={{ borderColor: 'var(--border)' }}>
          <div className="truncate text-xs">{user?.displayName}</div>
          <div className="faint truncate text-[11px]">{user?.email}</div>
          <div className="mt-3 flex gap-2">
            <button
              className="btn btn-ghost px-2 py-1 text-xs"
              onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
            >
              {theme === 'dark' ? 'Light theme' : 'Dark theme'}
            </button>
            <button className="btn btn-ghost px-2 py-1 text-xs" onClick={signOut}>
              Sign out
            </button>
          </div>
        </div>
      </aside>
      <main className="min-w-0 flex-1 p-4 md:p-8">
        <div className="mx-auto max-w-7xl">
          <div className="mb-4 flex items-center justify-between gap-3 md:hidden">
            <div className="font-semibold">Resumable</div>
            <select
              className="input min-w-0 max-w-[12rem]"
              value={workspace.id}
              onChange={(event) => navigate(`/w/${event.target.value}/overview`)}
              aria-label="Workspace"
            >
              {workspaces.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.name}
                </option>
              ))}
            </select>
          </div>
          <details key={workspace.id} className="panel mb-4 p-3 md:hidden">
            <summary className="cursor-pointer font-semibold">Workspace navigation</summary>
            <nav className="mt-2 grid grid-cols-2 gap-1" aria-label="Workspace">
              {links.map(([label, slug]) => (
                <NavLink
                  key={slug}
                  to={`/w/${workspace.id}/${slug}`}
                  className={({ isActive }) => `nav-link${isActive ? ' active' : ''}`}
                  onClick={(event) => {
                    const menu = event.currentTarget.closest('details');
                    if (menu) menu.open = false;
                  }}
                >
                  {label}
                </NavLink>
              ))}
            </nav>
            <button className="btn btn-ghost mt-2" onClick={signOut}>
              Sign out
            </button>
          </details>
          <Outlet />
        </div>
      </main>
    </div>
  );
}
