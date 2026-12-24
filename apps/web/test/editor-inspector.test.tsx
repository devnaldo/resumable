import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { EditorInspector } from '../src/editor/EditorInspector';
import type { EditorDocument } from '../src/editor/editor-state';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
function setup(initial: EditorDocument, selectedId?: string, workspaceId?: string) {
  const changed = vi.fn();
  const onError = vi.fn();
  function Harness() {
    const [document, setDocument] = useState(initial);
    const [selection, select] = useState(selectedId);
    return (
      <EditorInspector
        selectedId={selection}
        {...(workspaceId ? { workspaceId } : {})}
        onSelect={select}
        document={document}
        onChange={(next) => {
          changed(next.definition);
          setDocument(next);
        }}
        onError={onError}
      />
    );
  }
  render(<Harness />);
  return { user: userEvent.setup(), changed, onError };
}

it('creates a required text input without materializing defaults', async () => {
  const { user, changed } = setup({ definition: { schemaVersion: '1', nodes: [] }, layout: {} });
  await user.click(screen.getByRole('button', { name: 'Add workflow input' }));
  const name = screen.getByLabelText('Input name');
  await user.clear(name);
  await user.type(name, 'article');
  await user.tab();
  expect(changed).toHaveBeenLastCalledWith({
    schemaVersion: '1',
    nodes: [],
    inputs: [{ name: 'article', type: 'string' }],
  });
  expect(screen.getByLabelText('Required')).toBeChecked();
});

it('maps an ancestor output through a selector and excludes descendants and siblings', async () => {
  const { user, changed } = setup(
    {
      layout: {},
      definition: {
        schemaVersion: '1',
        inputs: [{ name: 'article', type: 'string' }],
        nodes: [
          {
            id: 'review',
            type: 'llm',
            config: { model: 'mock', prompt: 'Review' },
            outputs: ['feedback'],
          },
          {
            id: 'rewrite',
            type: 'llm',
            config: { model: 'mock', prompt: 'Rewrite' },
            dependencies: ['review'],
          },
          { id: 'other', type: 'transform', config: {}, outputs: ['result'] },
        ],
      },
    },
    'rewrite',
  );
  await user.click(screen.getByRole('button', { name: 'Add mapping' }));
  expect(screen.getByRole('option', { name: /workflow input.*article/i })).toBeVisible();
  expect(screen.queryByRole('option', { name: /other.*result/i })).not.toBeInTheDocument();
  await user.selectOptions(
    screen.getByLabelText('Source for input'),
    '$nodes.review.outputs.feedback',
  );
  expect(changed.mock.lastCall?.[0].nodes[1].inputs).toEqual({
    input: '$nodes.review.outputs.feedback',
  });
});

it('selects an agent tool and preserves other imported agent settings', async () => {
  const { user, changed } = setup(
    {
      layout: {},
      definition: {
        schemaVersion: '1',
        nodes: [
          { id: 'agent', type: 'agent', config: { agent: 'analyst', maxContextBytes: 2700 } },
        ],
      },
    },
    'agent',
  );
  await user.click(screen.getByRole('checkbox', { name: 'calculator' }));
  expect(screen.getByText(/standard simulator returns one fixture response/i)).toBeVisible();
  expect(changed.mock.lastCall?.[0].nodes[0].config).toEqual({
    agent: 'analyst',
    maxContextBytes: 2700,
    tools: ['calculator'],
  });
});

it('renames and duplicates the selected node and reports identifier conflicts', async () => {
  const { user, changed, onError } = setup(
    {
      layout: {},
      definition: {
        schemaVersion: '1',
        nodes: [
          { id: 'source', type: 'transform', config: {}, outputs: ['result'] },
          {
            id: 'consumer',
            type: 'transform',
            config: {},
            dependencies: ['source'],
            inputs: { result: '$nodes.source.outputs.result' },
          },
        ],
      },
    },
    'source',
  );
  const identifier = screen.getByLabelText('Node ID');
  await user.clear(identifier);
  await user.type(identifier, 'consumer{Enter}');
  expect(onError).toHaveBeenCalledWith('A node already uses this identifier.');
  expect(changed).not.toHaveBeenCalled();

  await user.clear(identifier);
  await user.type(identifier, 'renamed{Enter}');
  expect(screen.getByLabelText('Node ID')).toHaveValue('renamed');
  await user.click(screen.getByRole('button', { name: 'Duplicate node' }));
  expect(screen.getByLabelText('Node ID')).toHaveValue('renamed_copy');
  expect(changed.mock.lastCall?.[0].nodes).toEqual([
    { id: 'renamed', type: 'transform', config: {}, outputs: ['result'] },
    {
      id: 'consumer',
      type: 'transform',
      config: {},
      dependencies: ['renamed'],
      inputs: { result: '$nodes.renamed.outputs.result' },
    },
    { id: 'renamed_copy', type: 'transform', config: {}, outputs: ['result'] },
  ]);
});

it('configures the real read-only tool and clearly identifies the fixture switch', async () => {
  const { user, changed } = setup(
    {
      layout: {},
      definition: { schemaVersion: '1', nodes: [{ id: 'fetch', type: 'tool', config: {} }] },
    },
    'fetch',
  );
  await user.selectOptions(screen.getByLabelText('Tool'), 'github_pr_fetch');
  await user.click(screen.getByLabelText('Use GitHub fixture'));
  expect(changed.mock.lastCall?.[0].nodes[0].config).toEqual({
    tool: 'github_pr_fetch',
    parameters: { fixture: true },
  });
});

it('selects a managed provider atomically and uses its discovered model', async () => {
  const connection = 'a037b6fa-9fd5-4ce5-a00f-eda86aaed57a';
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) =>
      Response.json(
        url.endsWith('/models')
          ? [{ id: 'fixture-model', label: 'Fixture model' }]
          : [
              {
                id: connection,
                name: 'Workspace Gemini',
                provider: 'gemini',
                state: 'enabled',
                revision: 1,
              },
            ],
      ),
    ),
  );
  const { user, changed } = setup(
    {
      layout: {},
      definition: {
        schemaVersion: '1',
        nodes: [{ id: 'model', type: 'llm', config: { model: 'mock', prompt: 'Review' } }],
      },
    },
    'model',
    'workspace',
  );
  await screen.findByRole('option', { name: 'Workspace Gemini · gemini' });
  const provider = screen.getByLabelText('Provider');
  await user.selectOptions(provider, `connection:${connection}`);
  expect(changed).toHaveBeenCalledTimes(1);
  expect(changed.mock.lastCall?.[0].nodes[0].config).toEqual({
    connectionId: connection,
    provider: 'gemini',
    prompt: 'Review',
  });
  await user.selectOptions(await screen.findByLabelText('Discovered model'), 'fixture-model');
  expect(screen.getByLabelText('Model')).toHaveValue('fixture-model');
  expect(screen.getByRole('link', { name: /Manage connections/ })).toHaveAttribute(
    'target',
    '_blank',
  );
  await user.selectOptions(provider, 'simulated');
  expect(changed.mock.lastCall?.[0].nodes[0].config).not.toHaveProperty('connectionId');
});
