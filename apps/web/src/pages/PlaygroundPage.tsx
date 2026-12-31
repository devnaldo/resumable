import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import { api } from '../api/client';
import type { WorkflowDefinition } from '../api/types';
import { ErrorBanner, PageHeader, Panel } from '../components/Common';
import {
  APPROVAL_WORKFLOW,
  BUDGET_WORKFLOW,
  CRASH_RECOVERY_WORKFLOW,
  RETRY_WORKFLOW,
  SIMPLE_WORKFLOW,
  UNKNOWN_OUTCOME_WORKFLOW,
} from '../lib/examples';

interface Scenario {
  id: string;
  title: string;
  description: string;
  definition: WorkflowDefinition;
  input?: unknown;
  budget?: { tokenLimit?: number };
  note: string;
}

const SCENARIOS: Scenario[] = [
  {
    id: 'success',
    title: 'Normal success',
    description: 'A deterministic transform node completes successfully.',
    definition: SIMPLE_WORKFLOW,
    note: 'Open the run to inspect the DAG, budget, and flight recorder.',
  },
  {
    id: 'stats',
    title: 'Text statistics',
    description: 'Count words locally without a model call.',
    input: { text: 'Resume from the last saved step.' },
    definition: {
      schemaVersion: '1',
      inputs: [{ name: 'text', type: 'string', required: true }],
      nodes: [
        {
          id: 'count',
          type: 'tool',
          inputs: { text: '$inputs.text' },
          config: { tool: 'text_stats_v1' },
          outputs: ['words', 'characters'],
        },
      ],
    },
    note: 'Open the completed task to verify six words.',
  },
  {
    id: 'retry',
    title: 'Retryable failure',
    description: 'A tool fails retryably and exhausts a two-attempt policy.',
    definition: RETRY_WORKFLOW,
    note: 'Inspect attempt counts and retry scheduling in the timeline.',
  },
  {
    id: 'crash',
    title: 'Worker crash / recovery',
    description: 'A slow tool runs long enough for a local worker to be killed.',
    definition: CRASH_RECOVERY_WORKFLOW,
    note: 'On a hosted demo this finishes normally. To test recovery, stop and restart a local worker during the slow step.',
  },
  {
    id: 'approval',
    title: 'Human approval pause',
    description: 'A workflow pauses without holding a worker slot or lease.',
    definition: APPROVAL_WORKFLOW,
    note: 'Open the approval inbox, decide, then the dependent task resumes.',
  },
  {
    id: 'budget',
    title: 'Budget exhaustion',
    description: 'A one-token run budget rejects the first model call before provider invocation.',
    definition: BUDGET_WORKFLOW,
    budget: { tokenLimit: 1 },
    note: 'The task fails with BUDGET_EXHAUSTED; no provider request is made.',
  },
  {
    id: 'unknown',
    title: 'Uncertain external outcome',
    description: 'A simulated external effect returns an unknown outcome.',
    definition: UNKNOWN_OUTCOME_WORKFLOW,
    note: 'The run becomes needs_attention. An owner can terminate, attest, or safely resume pure/idempotent work.',
  },
];

export function PlaygroundPage() {
  const { workspaceId = '' } = useParams();
  const [error, setError] = useState<Error | undefined>(undefined);
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const [created, setCreated] = useState<Record<string, string>>({});
  const pending = useRef(new Map<string, { id: string; version: number; key: string }>());
  const creating = useRef(false);
  const workspaceRef = useRef(workspaceId);
  workspaceRef.current = workspaceId;

  useEffect(() => {
    setCreated({});
    setError(undefined);
    setBusy(undefined);
  }, [workspaceId]);

  const create = async (scenario: Scenario) => {
    if (creating.current) return;
    creating.current = true;
    const intent = workspaceId + ':' + scenario.id;
    const requestedWorkspace = workspaceId;
    setBusy(scenario.id);
    setError(undefined);
    try {
      let saved = pending.current.get(intent);
      if (!saved) {
        const workflow = await api.createWorkflow(
          workspaceId,
          `Playground ${scenario.title} ${new Date().toLocaleTimeString()}`,
          scenario.description,
        );
        const published = await api.createVersion(workspaceId, workflow.id, scenario.definition);
        saved = { id: workflow.id, version: published.version.version, key: crypto.randomUUID() };
        pending.current.set(intent, saved);
      }
      const run = await api.startRun(workspaceId, saved.id, scenario.input ?? {}, scenario.budget, {
        version: saved.version,
        idempotencyKey: saved.key,
      });
      pending.current.delete(intent);
      if (workspaceRef.current === requestedWorkspace) {
        setCreated((current) => ({ ...current, [scenario.id]: run.run.id }));
      }
    } catch (reason) {
      if (workspaceRef.current === requestedWorkspace) {
        setError(reason instanceof Error ? reason : new Error('Scenario could not be created.'));
      }
    } finally {
      creating.current = false;
      if (workspaceRef.current === requestedWorkspace) setBusy(undefined);
    }
  };

  return (
    <>
      <PageHeader
        title="Failure playground"
        description="Each scenario creates a workflow and run in this workspace using simulated data."
      />
      <ErrorBanner error={error} />
      <section className="stage mb-5 p-5">
        <h2 className="display mb-4 text-2xl">Is it safe to try again?</h2>
        <div className="grid gap-4 text-sm sm:grid-cols-2">
          {[
            ['Pure', 'Compute again. Repeating a calculation has no external effect.'],
            ['Idempotent', 'Repeat under the same contract. A read can return newer data.'],
            ['Non-idempotent', 'A second send could deliver twice. Check for a receipt first.'],
            ['Unknown', 'No safety guarantee. Pause on uncertainty and verify the outcome.'],
          ].map(([label, copy]) => (
            <div key={label}>
              <strong className="accent">{label}</strong>
              <p className="muted">{copy}</p>
            </div>
          ))}
        </div>
      </section>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {SCENARIOS.map((scenario) => (
          <Panel key={scenario.id} title={scenario.title} description={scenario.description}>
            <p className="muted text-xs">{scenario.note}</p>
            <div className="mt-4 flex flex-wrap gap-2">
              <button
                className="btn btn-primary"
                disabled={busy !== undefined}
                onClick={() => void create(scenario)}
              >
                {busy === scenario.id ? 'Creating…' : 'Create run'}
              </button>
              {created[scenario.id] ? (
                <Link className="btn" to={`/w/${workspaceId}/runs/${created[scenario.id]}`}>
                  Open run
                </Link>
              ) : null}
              {scenario.id === 'approval' ? (
                <Link className="btn" to={`/w/${workspaceId}/approvals`}>
                  Approvals
                </Link>
              ) : null}
            </div>
          </Panel>
        ))}
      </div>
    </>
  );
}
