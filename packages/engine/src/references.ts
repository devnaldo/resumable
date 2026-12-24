const INPUT_REFERENCE_PATTERN = /^\$inputs\.([A-Za-z_][A-Za-z0-9_-]*)$/;
const NODE_OUTPUT_REFERENCE_PATTERN =
  /^\$nodes\.([A-Za-z_][A-Za-z0-9_-]*)\.outputs\.([A-Za-z_][A-Za-z0-9_-]*)$/;

type NodeInputReference =
  | { kind: 'workflow_input'; name: string }
  | { kind: 'node_output'; nodeId: string; outputName: string };

export function parseNodeInputReference(value: string): NodeInputReference | null {
  const inputMatch = INPUT_REFERENCE_PATTERN.exec(value);
  if (inputMatch !== null) {
    const name = inputMatch[1];
    if (name !== undefined) {
      return { kind: 'workflow_input', name };
    }
  }

  const nodeMatch = NODE_OUTPUT_REFERENCE_PATTERN.exec(value);
  if (nodeMatch !== null) {
    const nodeId = nodeMatch[1];
    const outputName = nodeMatch[2];
    if (nodeId !== undefined && outputName !== undefined) {
      return { kind: 'node_output', nodeId, outputName };
    }
  }

  return null;
}
