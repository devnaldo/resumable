import type { RunHistory } from '../api/types';
import { JsonBlock, Time } from './Common';

export function Timeline({ history }: { history: RunHistory }) {
  const modelCalls = new Map(history.modelCalls.map((entry) => [String(entry['id']), entry]));
  const toolCalls = new Map(history.toolCalls.map((entry) => [String(entry['id']), entry]));
  const checkpoints = new Map(history.checkpoints.map((entry) => [String(entry['id']), entry]));
  const events = new Map(history.events.map((entry) => [String(entry.id), entry]));
  if (history.timeline.length === 0) {
    return <p className="muted text-sm">No recorded history yet.</p>;
  }
  return (
    <ol className="flex flex-col gap-2" aria-label="Execution timeline">
      {history.timeline.map((item) => {
        let title: string;
        let detail: unknown;
        let sensitive = false;
        let meta: string;
        if (item.kind === 'model_call') {
          const call = modelCalls.get(item.id);
          title = `model call · ${String(call?.['provider'])} / ${String(call?.['model'])}`;
          meta = String(call?.['status'] ?? '');
          detail = call;
          sensitive = true;
        } else if (item.kind === 'tool_call') {
          const call = toolCalls.get(item.id);
          title = `tool call · ${String(call?.['toolName'])}`;
          meta = String(call?.['status'] ?? '');
          detail = call;
          sensitive = true;
        } else if (item.kind === 'checkpoint') {
          const checkpoint = checkpoints.get(item.id);
          title = `checkpoint · ${String(checkpoint?.['kind'])}`;
          meta = `sequence ${String(checkpoint?.['sequence'])}`;
          detail = checkpoint;
          sensitive = true;
        } else {
          const event = events.get(item.id);
          title = `event · ${String(event?.type)}`;
          meta = event?.taskId ? `task ${event.taskId.slice(0, 8)}` : '';
          detail = event?.payload;
        }
        return (
          <li key={`${item.kind}-${item.id}`} className="panel-2 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm font-semibold">{title}</div>
              <div className="flex items-center gap-2">
                {meta ? <span className="badge">{meta}</span> : null}
                <Time value={item.createdAt} />
              </div>
            </div>
            {detail !== undefined ? (
              <JsonBlock value={detail} sensitive={sensitive} label="Details" />
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}
