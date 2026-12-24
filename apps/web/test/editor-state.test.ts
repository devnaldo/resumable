import { describe, expect, it } from 'vitest';
import { validateWorkflowDefinition } from '@resumable/engine/browser';
import {
  connectNodes,
  disconnectNodes,
  duplicateNode,
  editorReducer,
  eligibleReferences,
  layoutNodes,
  removeNode,
  renameNode,
  type EditorDocument,
} from '../src/editor/editor-state';

function sample(): EditorDocument {
  return {
    definition: {
      schemaVersion: '1',
      nodes: [
        { id: 'source', type: 'transform', config: {}, outputs: ['value'] },
        { id: 'middle', type: 'transform', config: {}, dependencies: ['source'] },
        {
          id: 'end',
          type: 'transform',
          config: {},
          dependencies: ['middle'],
          inputs: { value: '$nodes.source.outputs.value' },
        },
      ],
    },
    layout: { source: { x: 12, y: 34 } },
  };
}

describe('canonical editor state', () => {
  it('projects positions without altering definitions or materializing defaults', () => {
    const doc = sample();
    const before = JSON.stringify(doc.definition);
    expect(layoutNodes(doc.definition, doc.layout)).toHaveProperty('source', { x: 12, y: 34 });
    expect(JSON.stringify(doc.definition)).toBe(before);
    expect(JSON.parse(before)).toEqual(doc.definition);
    expect(validateWorkflowDefinition(doc.definition).valid).toBe(true);
  });

  it('lists transitive sources and rejects cycles without silently adding mappings', () => {
    const doc = sample();
    expect(eligibleReferences(doc.definition, 'end').map(({ value }) => value)).toEqual([
      '$nodes.source.outputs.value',
    ]);
    expect(() => connectNodes(doc, 'end', 'source')).toThrow('cycle');
    expect(connectNodes(doc, 'source', 'end').definition.nodes.at(-1)?.inputs).toEqual({
      value: '$nodes.source.outputs.value',
    });
  });

  it('preserves usable mappings when an alternate dependency path remains', () => {
    const connected = connectNodes(sample(), 'source', 'end');
    expect(disconnectNodes(connected, 'middle', 'end').definition.nodes.at(-1)?.inputs).toEqual({
      value: '$nodes.source.outputs.value',
    });
    expect(removeNode(connected, 'source').definition.nodes.at(-1)?.inputs).toEqual({});
  });

  it('renames node references and positions and undoes the operation together', () => {
    const doc = sample();
    const renamed = renameNode(doc, 'source', 'new-source');
    expect(renamed.layout['new-source']).toEqual({ x: 12, y: 34 });
    expect(renamed.layout).not.toHaveProperty('source');
    expect(renamed.definition.nodes[1]?.dependencies).toEqual(['new-source']);
    expect(renamed.definition.nodes.at(-1)?.inputs).toEqual({
      value: '$nodes.new-source.outputs.value',
    });
    expect(validateWorkflowDefinition(renamed.definition).valid).toBe(true);
    for (const id of ['__proto__', 'bad.id', '1node', 'a'.repeat(65)]) {
      expect(() => renameNode(doc, 'source', id)).toThrow('valid node identifier');
    }
    expect(() => renameNode(doc, 'source', 'middle')).toThrow('already uses');
    const edited = editorReducer(
      { past: [], present: doc, future: [] },
      { type: 'change', document: renamed },
    );
    const undone = editorReducer(edited, { type: 'undo' });
    expect(undone.present).toBe(doc);
    expect(editorReducer(undone, { type: 'redo' }).present).toBe(renamed);
  });

  it('copies incoming edges and mappings without redirecting dependents or overlapping copies', () => {
    const doc = sample();
    const connected = connectNodes(doc, 'source', 'end');
    const copy = duplicateNode(connected, 'end');
    const second = duplicateNode(copy, 'end');
    const original = connected.definition.nodes.at(-1)!;
    expect(second.definition.nodes.slice(0, 3)).toEqual(connected.definition.nodes);
    expect(second.definition.nodes.slice(3)).toEqual([
      { ...original, id: 'end_copy' },
      { ...original, id: 'end_copy_2' },
    ]);
    expect(copy.layout['end_copy']).toBeDefined();
    expect(second.layout['end_copy_2']).not.toEqual(copy.layout['end_copy']);
    expect(validateWorkflowDefinition(second.definition).valid).toBe(true);
  });

  it('preserves implicit layout on rename and bounds a duplicate near the canvas limit', () => {
    const doc = sample();
    doc.layout = {
      source: { x: 1_000_000, y: 1_000_000 },
      'old-import-layout': { x: 1000, y: 1000 },
    };
    const middlePosition = layoutNodes(doc.definition, doc.layout)['middle'];
    const renamed = renameNode(doc, 'middle', 'old-import-layout');
    expect(layoutNodes(renamed.definition, renamed.layout)['old-import-layout']).toEqual(
      middlePosition,
    );
    const duplicated = duplicateNode(doc, 'source');
    expect(duplicated.layout['source_copy']).toEqual({ x: 999_960, y: 999_900 });
    expect(duplicated.layout).not.toHaveProperty('old-import-layout');
  });
});
