import { Navigate, Route, Routes, useLocation, useParams } from 'react-router';
import { useAuth } from './auth/AuthContext';
import { Layout } from './components/Layout';
import { Loading } from './components/Common';
import { ConnectionsPage } from './pages/ConnectionsPage';
import { ApiKeysPage } from './pages/ApiKeysPage';
import { ApprovalsPage } from './pages/ApprovalsPage';
import { AuthPage } from './pages/AuthPage';
import { OverviewPage } from './pages/OverviewPage';
import { PlaygroundPage } from './pages/PlaygroundPage';
import { PrRiskPage } from './pages/PrRiskPage';
import { RunDetailPage } from './pages/RunDetailPage';
import { RunsPage } from './pages/RunsPage';
import { SettingsPage } from './pages/SettingsPage';
import { WorkflowEditorPage } from './pages/WorkflowEditorPage';
import { WorkflowDetailPage } from './pages/WorkflowDetailPage';
import { WorkflowsPage } from './pages/WorkflowsPage';
import { WorkspacePickerPage } from './pages/WorkspacePickerPage';

function WorkspaceLayout() {
  const { workspaceId } = useParams();
  return <Layout key={workspaceId} />;
}

export function App() {
  const { user, loading } = useAuth();
  const location = useLocation();
  const isAuthPage = location.pathname === '/login' || location.pathname === '/register';
  if (loading) return <Loading label="Starting Resumable…" />;
  if (!user && !isAuthPage) {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  }
  if (user && isAuthPage) return <Navigate to="/workspaces" replace />;

  return (
    <Routes>
      <Route path="/login" element={<AuthPage mode="login" />} />
      <Route path="/register" element={<AuthPage mode="register" />} />
      <Route path="/workspaces" element={<WorkspacePickerPage />} />
      <Route path="/w/:workspaceId" element={<WorkspaceLayout />}>
        <Route index element={<Navigate to="overview" replace />} />
        <Route path="overview" element={<OverviewPage />} />
        <Route path="workflows" element={<WorkflowsPage />} />
        <Route path="workflows/:workflowId/edit" element={<WorkflowEditorPage />} />
        <Route path="workflows/:workflowId" element={<WorkflowDetailPage />} />
        <Route path="runs" element={<RunsPage />} />
        <Route path="runs/:runId" element={<RunDetailPage />} />
        <Route path="approvals" element={<ApprovalsPage />} />
        <Route path="pr-risk" element={<PrRiskPage />} />
        <Route path="playground" element={<PlaygroundPage />} />
        <Route path="connections" element={<ConnectionsPage />} />
        <Route path="api-keys" element={<ApiKeysPage />} />
        <Route path="settings" element={<SettingsPage />} />
      </Route>
      <Route path="/" element={<Navigate to={user ? '/workspaces' : '/login'} replace />} />
      <Route path="*" element={<Navigate to={user ? '/workspaces' : '/login'} replace />} />
    </Routes>
  );
}
