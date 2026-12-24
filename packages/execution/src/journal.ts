import type {
  ModelCallFinishEntry,
  ModelCallJournal,
  ModelCallStartEntry,
} from '@resumable/engine';
import type { ExecutionStore } from './store.js';
import type { ClaimedTask } from './types.js';

/** Store-backed journal bound to one fenced task attempt. */
export class StoreModelCallJournal implements ModelCallJournal {
  constructor(
    private readonly store: ExecutionStore,
    private readonly claim: ClaimedTask,
  ) {}

  start(entry: ModelCallStartEntry): Promise<JournalStartResult> {
    return this.store.startModelCall(this.claim, entry);
  }

  finish(entry: ModelCallFinishEntry): Promise<void> {
    return this.store.finishModelCall(this.claim, entry);
  }
}

import type {
  AgentExecutionFinish,
  AgentExecutionInit,
  AgentExecutionSnapshot,
  AgentJournal,
  AgentModelCallComplete,
  AgentModelCallStart,
  AgentToolCallComplete,
  AgentToolCallStart,
  JournalStartResult,
} from '@resumable/engine';

/** Store-backed durable agent journal bound to one fenced task attempt. */
export class StoreAgentJournal implements AgentJournal {
  constructor(
    private readonly store: ExecutionStore,
    private readonly claim: ClaimedTask,
  ) {}

  ensureExecution(init: AgentExecutionInit): Promise<AgentExecutionSnapshot> {
    return this.store.ensureAgentExecution(this.claim, init);
  }

  startModelCall(entry: AgentModelCallStart): Promise<JournalStartResult> {
    return this.store.startModelCall(this.claim, entry);
  }

  completeModelCall(entry: AgentModelCallComplete): Promise<void> {
    return this.store.completeAgentModelCall(this.claim, entry);
  }

  startToolCall(entry: AgentToolCallStart): Promise<JournalStartResult> {
    return this.store.startAgentToolCall(this.claim, entry);
  }

  completeToolCall(entry: AgentToolCallComplete): Promise<void> {
    return this.store.completeAgentToolCall(this.claim, entry);
  }

  finishExecution(entry: AgentExecutionFinish): Promise<void> {
    return this.store.finishAgentExecution(this.claim, entry);
  }
}
