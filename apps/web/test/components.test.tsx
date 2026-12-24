import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../src/auth/AuthContext';
import { ApprovalDecisionForm } from '../src/components/ApprovalDecisionForm';
import { BudgetPanel } from '../src/components/BudgetPanel';
import { DagView } from '../src/components/DagView';
import { JsonBlock } from '../src/components/Common';
import { StatusBadge } from '../src/components/StatusBadge';
import { AuthPage } from '../src/pages/AuthPage';

describe('frontend primitives', () => {
  it('renders status and budget estimates with explicit labels', () => {
    render(<StatusBadge status="waiting_approval" />);
    expect(screen.getByText(/waiting approval/i)).toBeInTheDocument();
    render(
      <BudgetPanel
        budget={{
          runId: 'run',
          tokenLimit: 100,
          costLimitMicros: '500',
          modelCallLimit: 2,
          toolCallLimit: 1,
          reservedTokens: 10,
          reservedCostMicros: '0',
          usedTokens: 40,
          usedCostMicros: '20',
          modelCalls: 1,
          toolCalls: 0,
          createdAt: '',
          updatedAt: '',
        }}
      />,
    );
    expect(screen.getByText(/pricing estimate, not a provider invoice/i)).toBeInTheDocument();
    expect(screen.getByText(/estimated cost/i)).toBeInTheDocument();
  });

  it('renders structured JSON as text, never executable HTML', () => {
    render(<JsonBlock value={{ html: '<script>alert(1)</script>' }} label="Evidence" sensitive />);
    expect(screen.getByText(/evidence/i)).toBeInTheDocument();
    expect(screen.getByText(/sensitive/i)).toBeInTheDocument();
    expect(screen.getByText(/<script>alert\(1\)<\/script>/)).toBeInTheDocument();
  });

  it('renders a read-only DAG with task status', () => {
    render(
      <DagView
        definition={{
          schemaVersion: '1',
          nodes: [
            { id: 'fetch', type: 'tool' },
            { id: 'analyze', type: 'llm', dependencies: ['fetch'] },
          ],
        }}
        tasks={[
          {
            id: 't1',
            runId: 'run',
            nodeId: 'fetch',
            nodeType: 'tool',
            status: 'succeeded',
            attemptCount: 1,
            maxAttempts: 1,
            effectSafety: 'pure',
            nextAttemptAt: null,
            outputs: {},
            error: null,
            createdAt: '',
            startedAt: null,
            finishedAt: null,
          },
        ]}
      />,
    );
    expect(screen.getByText('fetch')).toBeInTheDocument();
    expect(screen.getByText('analyze')).toBeInTheDocument();
    expect(screen.getByText(/succeeded · 1 attempt/i)).toBeInTheDocument();
  });

  it('validates authentication before calling the API', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ message: 'unauthorized' }), { status: 401 })),
    );
    render(
      <MemoryRouter>
        <AuthProvider>
          <AuthPage mode="login" />
        </AuthProvider>
      </MemoryRouter>,
    );
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText(/email/i), 'user@example.com');
    await user.type(screen.getByLabelText(/password/i), 'short');
    await user.click(screen.getByRole('button', { name: /sign in/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/12 characters/i);
    vi.unstubAllGlobals();
  });

  it('requires a reason before an approval decision is submitted', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    render(
      <ApprovalDecisionForm
        workspaceId="workspace"
        approval={{
          id: 'approval',
          workspaceId: 'workspace',
          runId: 'run',
          taskId: 'task',
          status: 'pending',
          instructions: 'Review',
          reason: 'Needed',
          context: {},
          requestedBy: null,
          expiresAt: null,
          decidedBy: null,
          decisionReason: null,
          decidedAt: null,
          createdAt: '',
          updatedAt: '',
        }}
        onDecided={() => undefined}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /approve/i }));
    expect(await screen.findByText(/reason is required/i)).toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
