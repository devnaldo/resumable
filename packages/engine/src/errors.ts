import type { WorkflowValidationIssue } from './types.js';

/** Raised by {@link assertValidWorkflowDefinition} when validation fails. */
export class WorkflowValidationError extends Error {
  readonly issues: WorkflowValidationIssue[];

  constructor(issues: readonly WorkflowValidationIssue[]) {
    super(
      `Workflow definition is invalid (${issues.length} ${
        issues.length === 1 ? 'issue' : 'issues'
      }).`,
    );
    this.name = 'WorkflowValidationError';
    this.issues = issues.map((issue) => ({ path: [...issue.path], message: issue.message }));
  }
}
