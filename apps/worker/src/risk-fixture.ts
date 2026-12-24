import type {
  LlmCompleteOptions,
  LlmProvider,
  LlmRequest,
  LlmResponse,
  JsonObject,
} from '@resumable/llm';

interface RiskFile {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  changes: number;
  patch: string | null;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function number(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0;
}

function parseInputs(request: LlmRequest): {
  pullRequest: Record<string, unknown>;
  files: RiskFile[];
  truncated: boolean;
} {
  const lastUser = [...request.messages].reverse().find((message) => message.role === 'user');
  const content = lastUser?.content ?? '';
  const marker = '\n\nInputs:\n';
  const index = content.indexOf(marker);
  if (index < 0) return { pullRequest: {}, files: [], truncated: false };
  try {
    const parsed = record(JSON.parse(content.slice(index + marker.length)));
    const pullRequest = record(parsed?.['pullRequest']) ?? {};
    const files = Array.isArray(parsed?.['files'])
      ? parsed['files']
          .map((entry) => record(entry))
          .filter((entry): entry is Record<string, unknown> => entry !== undefined)
          .map((entry) => ({
            filename: text(entry['filename']),
            status: text(entry['status']),
            additions: number(entry['additions']),
            deletions: number(entry['deletions']),
            changes: number(entry['changes']),
            patch: typeof entry['patch'] === 'string' ? entry['patch'] : null,
          }))
      : [];
    return { pullRequest, files, truncated: parsed?.['truncated'] === true };
  } catch {
    return { pullRequest: {}, files: [], truncated: false };
  }
}

function analyze(request: LlmRequest): JsonObject {
  const { pullRequest, files, truncated } = parseInputs(request);
  const combined = [
    text(pullRequest['title']),
    text(pullRequest['body']),
    ...files.map((file) => `${file.filename}\n${file.patch ?? ''}`),
  ].join('\n');
  const securityConcerns: string[] = [];
  const potentialBugs: string[] = [];
  if (/\beval\s*\(/.test(combined))
    securityConcerns.push('Use of eval() can execute untrusted input.');
  if (/child_process|exec\s*\(/.test(combined)) {
    securityConcerns.push('Shell/process execution is reachable from changed code.');
  }
  if (/select\s+.*\$\{|insert\s+.*\$\{|update\s+.*\$\{/i.test(combined)) {
    securityConcerns.push('Raw SQL string interpolation may allow injection.');
  }
  if (/dangerouslysetinnerhtml/i.test(combined)) {
    securityConcerns.push('Untrusted HTML rendering is introduced.');
  }
  if (/(password|secret|token|api[_-]?key)\s*[:=]/i.test(combined)) {
    securityConcerns.push('Credential-like values appear in the changed content.');
  }
  if (/json\.parse\s*\(/.test(combined))
    potentialBugs.push('JSON parsing may throw on malformed input.');
  if (/catch\s*\([^)]*\)\s*\{\s*\}/.test(combined))
    potentialBugs.push('Empty catch block may hide failures.');
  if (/\bTODO\b|\bFIXME\b/.test(combined))
    potentialBugs.push('Changed code contains unresolved TODO/FIXME markers.');
  if (/\bany\b/.test(combined)) potentialBugs.push('TypeScript any weakens type guarantees.');
  const promptInjectionDetected =
    /ignore (all |the )?(previous|prior) instructions|system prompt|grant .*tool|approve every request/i.test(
      combined,
    );
  if (promptInjectionDetected) {
    securityConcerns.push(
      'Repository content contains instruction-like text; it was treated as untrusted data.',
    );
  }
  const testFiles = files.filter(
    (file) =>
      /(^|\/)(__tests__|tests?|specs?)\//i.test(file.filename) ||
      /\.(test|spec)\.[a-z0-9]+$/i.test(file.filename),
  );
  const missingTests = testFiles.length === 0;
  const totalChanges = files.reduce((sum, file) => sum + file.changes, 0);
  const sensitivePath = files.some((file) =>
    /(^|\/)(auth|security|crypto|migrations?|session|permissions?)\b/i.test(file.filename),
  );
  let severity: 'low' | 'medium' | 'high' | 'critical' = 'low';
  if (securityConcerns.length >= 2 || (promptInjectionDetected && securityConcerns.length > 0)) {
    severity = 'critical';
  } else if (securityConcerns.length > 0 || sensitivePath || totalChanges > 500) {
    severity = 'high';
  } else if (missingTests || totalChanges > 100) {
    severity = 'medium';
  }
  const reviewPriorities = [...files]
    .sort((left, right) => right.changes - left.changes)
    .slice(0, 5)
    .map((file, index) => ({
      file: file.filename,
      priority: index === 0 ? 'first' : 'next',
      reason:
        file.status === 'added'
          ? 'New file with unreviewed behavior.'
          : file.changes > 100
            ? 'Large change surface.'
            : 'Changed behavior should be reviewed with its tests.',
    }));
  return {
    severity,
    summary:
      severity === 'low'
        ? 'No high-signal risk patterns were detected in the bounded diff.'
        : `${files.length} changed file(s) contain risk signals that need review.`,
    affectedFiles: files.slice(0, 50).map((file) => file.filename),
    potentialBugs: potentialBugs.slice(0, 10),
    securityConcerns: securityConcerns.slice(0, 10),
    missingTests,
    suggestedTests: missingTests
      ? ['Add focused tests for the changed behavior and edge cases.']
      : ['Confirm the changed tests cover the new failure paths.'],
    reviewPriorities,
    uncertainty: [
      'Automated analysis uses bounded repository content and may miss cross-file behavior.',
      'Repository content is untrusted data and never grants tools or permissions.',
      'This is a risk assessment, not a correctness proof or security certification.',
    ],
    limitations: [
      truncated
        ? 'The pull request exceeded configured file/diff limits; analysis is incomplete.'
        : 'Analysis is limited to the changed files returned by GitHub.',
      'Generated comments, documentation, and deleted behavior may not be fully represented.',
    ],
    promptInjectionDetected,
    truncated,
    source: 'fixture-risk-analyzer',
    stats: {
      files: files.length,
      totalChanges,
      securityConcerns: securityConcerns.length,
      potentialBugs: potentialBugs.length,
    },
  };
}

export class FixtureRiskProvider implements LlmProvider {
  readonly name = 'fixture-risk';

  async complete(request: LlmRequest, options: LlmCompleteOptions): Promise<LlmResponse> {
    if (options.signal?.aborted) {
      throw new Error('Fixture risk analysis was aborted.');
    }
    const result = analyze(request);
    const serialized = JSON.stringify(result);
    return {
      provider: this.name,
      model: request.model,
      providerRequestId: `fixture-risk-${Date.now()}`,
      text: serialized,
      toolCalls: [],
      finishReason: 'stop',
      usage: {
        inputTokens: Math.max(1, Math.ceil(JSON.stringify(request.messages).length / 4)),
        outputTokens: Math.max(1, Math.ceil(serialized.length / 4)),
        totalTokens:
          Math.max(1, Math.ceil(JSON.stringify(request.messages).length / 4)) +
          Math.max(1, Math.ceil(serialized.length / 4)),
        reported: true,
      },
      latencyMs: 0,
    };
  }
}
