import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { api } from '../src/api/client';
import { RunInputForm } from '../src/components/RunInputForm';

it('runs the selected version with typed input and reuses the key after an ambiguous failure', async () => {
  const load = vi.spyOn(api, 'version').mockResolvedValue({
    id: 'immutable',
    workflowId: 'workflow',
    version: 2,
    definitionHash: 'hash',
    createdAt: '',
    createdBy: '',
    definition: {
      schemaVersion: '1',
      inputs: [
        { name: 'article', type: 'string' },
        { name: 'draft', type: 'boolean', default: false },
      ],
      nodes: [{ id: 'transform', type: 'transform', config: {} }],
    },
  });
  const start = vi
    .spyOn(api, 'startRun')
    .mockRejectedValueOnce(new Error('Connection lost'))
    .mockResolvedValue({
      run: {
        id: 'run',
        workspaceId: 'workspace',
        workflowId: 'workflow',
        workflowVersionId: 'immutable',
        workflowVersion: 2,
        status: 'pending',
        input: {},
        output: null,
        error: null,
        createdAt: '',
        startedAt: null,
        finishedAt: null,
        cancelRequestedAt: null,
      },
      created: true,
    });
  const onRun = vi.fn();
  try {
    render(
      <RunInputForm
        workspaceId="workspace"
        workflowId="workflow"
        version={2}
        onClose={vi.fn()}
        onRun={onRun}
      />,
    );
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('article (string, required)'), 'Example article');
    await user.click(screen.getByRole('button', { name: 'Start run' }));
    await screen.findByText('Connection lost');
    await user.click(screen.getByRole('button', { name: 'Start run' }));
    await waitFor(() => expect(onRun).toHaveBeenCalledWith('run'));
    expect(load).toHaveBeenCalledWith('workspace', 'workflow', 2);
    expect(start).toHaveBeenCalledTimes(2);
    expect(start.mock.calls[0]).toEqual([
      'workspace',
      'workflow',
      { article: 'Example article' },
      {},
      { version: 2, idempotencyKey: expect.any(String) },
    ]);
    expect(start.mock.calls[0]).toEqual(start.mock.calls[1]);
  } finally {
    load.mockRestore();
    start.mockRestore();
  }
});
