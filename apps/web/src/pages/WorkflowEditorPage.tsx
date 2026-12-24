import { useEffect, useReducer, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { WORKFLOW_NODE_TYPES, type WorkflowNodeType } from '@resumable/engine/browser';
import { api, ApiError } from '../api/client';
import type { CanvasLayout, DraftEnvelope, WorkflowDefinition } from '../api/types';
import { EditorCanvas, NODE_DRAG_TYPE, NODE_LABELS } from '../editor/EditorCanvas';
import { EditorInspector } from '../editor/EditorInspector';
import { RunInputForm } from '../components/RunInputForm';
import {
  createNode,
  editorReducer,
  emptyEditorDocument,
  type EditorDocument,
} from '../editor/editor-state';

import { PR_RISK_WORKFLOW } from '../lib/examples';

type Issue = { path: Array<string | number>; message: string };
type Publication = { revision: number; head: number | null };
type Operation = 'save' | 'publish' | 'validate';

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function canProject(value: unknown): value is WorkflowDefinition {
  const stringList = (list: unknown) =>
    list === undefined || (Array.isArray(list) && list.every((item) => typeof item === 'string'));
  if (!record(value) || value['schemaVersion'] !== '1' || !Array.isArray(value['nodes']))
    return false;
  const ids = new Set<string>();
  for (const node of value['nodes'] as unknown[]) {
    if (
      !record(node) ||
      typeof node['id'] !== 'string' ||
      !/^(?!__proto__$)[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(node['id']) ||
      ids.has(node['id']) ||
      !WORKFLOW_NODE_TYPES.some((type) => node['type'] === type) ||
      !record(node['config']) ||
      !stringList(node['dependencies']) ||
      !stringList(node['outputs']) ||
      (node['inputs'] !== undefined &&
        (!record(node['inputs']) ||
          Object.values(node['inputs']).some((item) => typeof item !== 'string')))
    )
      return false;
    ids.add(node['id']);
  }
  return (
    value['inputs'] === undefined ||
    (Array.isArray(value['inputs']) &&
      (value['inputs'] as unknown[]).every(
        (input) =>
          record(input) &&
          typeof input['name'] === 'string' &&
          ['string', 'number', 'boolean', 'json'].includes(String(input['type'])),
      ))
  );
}

function exportText(text: string, filename: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : 'The request did not complete.';
}

export function WorkflowEditorPage() {
  const { workspaceId = '', workflowId = '' } = useParams();
  const [query] = useSearchParams();
  const raw = query.get('version');
  const requested = raw && /^[1-9]\d{0,9}$/.test(raw) ? Number(raw) : null;
  return (
    <WorkflowEditor
      key={`${workspaceId}:${workflowId}:${requested}`}
      workspaceId={workspaceId}
      workflowId={workflowId}
      requested={requested}
    />
  );
}

function WorkflowEditor({
  workspaceId,
  workflowId,
  requested,
}: {
  workspaceId: string;
  workflowId: string;
  requested: number | null;
}) {
  const [history, dispatch] = useReducer(editorReducer, {
    past: [],
    present: emptyEditorDocument(),
    future: [],
  });
  const [advanced, setAdvanced] = useState<{ value: unknown; layout: CanvasLayout }>();
  const draftValue = advanced ? advanced.value : history.present.definition;
  const layout = advanced?.layout ?? history.present.layout;
  const [name, setName] = useState('Workflow');
  const [selected, setSelected] = useState<string>();
  const [search, setSearch] = useState('');
  const [tab, setTab] = useState<'visual' | 'json'>('visual');
  const [text, setText] = useState('');
  const [textDirty, setTextDirty] = useState(false);
  const [saved, setSaved] = useState<string>();
  const [baseline, setBaseline] = useState({
    revision: 0,
    head: null as number | null,
    source: null as number | null,
  });
  const [operation, setOperation] = useState<Operation>();
  const lock = useRef(false);
  const [loaded, setLoaded] = useState(false);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const [pendingPublication, setPendingPublication] = useState<Publication>();
  const [runVersion, setRunVersion] = useState<number>();
  const [published, setPublished] = useState<number>();
  const [loadGeneration, setLoadGeneration] = useState(0);
  const navigate = useNavigate();
  const fingerprint = JSON.stringify({
    definition: draftValue,
    layout,
    sourceVersion: baseline.source,
  });
  const dirty = saved !== fingerprint;
  const replaceRequestedDraft = useRef(false);
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const fingerprintRef = useRef(fingerprint);
  fingerprintRef.current = fingerprint;

  function loadDocument(value: unknown, positions: CanvasLayout) {
    if (canProject(value)) {
      setAdvanced(undefined);
      dispatch({ type: 'reset', document: { definition: value, layout: positions } });
      setTab('visual');
    } else {
      setAdvanced({ value, layout: positions });
      setTab('json');
    }
    setText(JSON.stringify(value, null, 2));
    setTextDirty(false);
    setSelected(undefined);
  }

  useEffect(() => {
    let stale = false;
    Promise.all([api.workflow(workspaceId, workflowId), api.draft(workspaceId, workflowId)])
      .then(async ([workflow, envelope]) => {
        const source = requested ?? (envelope.draft ? envelope.draft.sourceVersion : envelope.head);
        const replaceDraft = requested !== null && envelope.draft !== null;
        const current = envelope.draft && requested === null ? envelope.draft : undefined;
        const fromVersion =
          !current && source !== null
            ? await api.version(workspaceId, workflowId, source)
            : undefined;
        if (stale) return;
        const definition = current
          ? current.definition
          : (fromVersion?.definition ?? emptyEditorDocument().definition);
        const positions = current?.layout ?? fromVersion?.layout ?? {};
        setName(workflow.name);
        setBaseline({ revision: envelope.draft?.revision ?? 0, head: envelope.head, source });
        setPublished(requested ?? envelope.head ?? undefined);
        loadDocument(definition, positions);
        replaceRequestedDraft.current = replaceDraft;
        setSaved(JSON.stringify({ definition, layout: positions, sourceVersion: source }));
        setLoaded(true);
      })
      .catch((reason) => {
        if (!stale) setError(message(reason));
      });
    return () => {
      stale = true;
    };
  }, [workspaceId, workflowId, requested, loadGeneration]);

  useEffect(() => {
    if (!loaded || (!dirty && !textDirty && !pendingPublication)) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    const confirmNavigation = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (
        link &&
        !link.hasAttribute('download') &&
        !link.hasAttribute('data-editor-navigation') &&
        !window.confirm('Leave the editor with unsaved changes or a pending publication?')
      ) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener('beforeunload', warn);
    document.addEventListener('click', confirmNavigation, true);
    return () => {
      window.removeEventListener('beforeunload', warn);
      document.removeEventListener('click', confirmNavigation, true);
    };
  }, [loaded, dirty, textDirty, pendingPublication]);

  function useRevision(envelope: DraftEnvelope) {
    if (!envelope.draft) throw new Error('The server did not return a draft revision.');
    const revision = envelope.draft.revision;
    setBaseline((previous) => ({ ...previous, revision }));
    return revision;
  }

  async function persist(atRevision: number) {
    if (textDirty) throw new Error('Apply the JSON changes before saving.');
    if (
      replaceRequestedDraft.current &&
      !window.confirm('Replace the shared draft with this version?')
    )
      return null;
    const envelope = await api.saveDraft(workspaceId, workflowId, {
      definition: draftValue,
      layout,
      sourceVersion: baseline.source,
      expectedRevision: atRevision,
    });
    if (!alive.current) return null;
    replaceRequestedDraft.current = false;
    const revision = useRevision(envelope);
    setSaved(fingerprint);
    return revision;
  }

  async function save(explicit: boolean) {
    if (
      lock.current ||
      pendingPublication ||
      conflict ||
      textDirty ||
      (!explicit && replaceRequestedDraft.current)
    )
      return;
    lock.current = true;
    setOperation('save');
    setError('');
    try {
      await persist(baseline.revision);
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 409) setConflict(true);
      setError(message(reason));
    } finally {
      lock.current = false;
      setOperation(undefined);
    }
  }

  useEffect(() => {
    if (!loaded || !dirty || textDirty || conflict || error || operation || pendingPublication)
      return;
    const timer = window.setTimeout(() => {
      void save(false);
    }, 850);
    return () => window.clearTimeout(timer);
  });

  function change(document: EditorDocument) {
    if (pendingPublication || operation === 'publish') return;
    dispatch({ type: 'change', document });
    setIssues([]);
    setNotice('');
    if (!conflict) setError('');
  }

  async function validate() {
    if (lock.current || textDirty) return;
    lock.current = true;
    setOperation('validate');
    setError('');
    try {
      const result = await api.validateDefinition(workspaceId, draftValue);
      if (fingerprintRef.current === fingerprint) {
        setIssues(result.issues ?? []);
        setNotice(
          result.valid
            ? 'Definition is valid.'
            : 'Resolve the validation issues before publishing.',
        );
      }
    } catch (reason) {
      setError(message(reason));
    } finally {
      lock.current = false;
      setOperation(undefined);
    }
  }

  async function publish() {
    if (lock.current || (conflict && !pendingPublication) || textDirty) return;
    lock.current = true;
    setOperation('publish');
    setError('');
    let request = pendingPublication;
    try {
      if (!request) {
        const result = await api.validateDefinition(workspaceId, draftValue);
        setIssues(result.issues ?? []);
        if (!result.valid) {
          setNotice('Resolve the validation issues before publishing.');
          return;
        }
        const revision =
          dirty || baseline.revision === 0 || replaceRequestedDraft.current
            ? await persist(baseline.revision)
            : baseline.revision;
        if (revision === null) return;
        request = { revision, head: baseline.head };
        setPendingPublication(request);
      }
      const response = await api.publishDraft(
        workspaceId,
        workflowId,
        request.revision,
        request.head,
      );
      const version = response.version.version;
      setPendingPublication(undefined);
      setBaseline({ source: version, head: version, revision: request.revision + 1 });
      setSaved(JSON.stringify({ definition: draftValue, layout, sourceVersion: version }));
      setPublished(version);
      setNotice(`Published version ${version}.`);
    } catch (reason) {
      if (reason instanceof ApiError && reason.status < 500) {
        setPendingPublication(undefined);
        if (reason.status === 409) setConflict(true);
      }
      setError(message(reason));
    } finally {
      lock.current = false;
      setOperation(undefined);
    }
  }

  async function reconcile() {
    try {
      const envelope = await api.draft(workspaceId, workflowId);
      if (
        envelope.draft?.revision !== baseline.revision &&
        !window.confirm(
          'Continue with your local copy? The next save will replace the current shared draft.',
        )
      )
        return;
      setBaseline((previous) => ({
        ...previous,
        revision: envelope.draft?.revision ?? 0,
        head: envelope.head,
      }));
      setSaved(undefined);
      setError('');
      setConflict(false);
    } catch (reason) {
      setError(message(reason));
    }
  }

  function applyJson() {
    try {
      const parsed: unknown = JSON.parse(text);
      if (canProject(parsed)) {
        setAdvanced(undefined);
        dispatch({ type: 'change', document: { definition: parsed, layout } });
      } else setAdvanced({ value: parsed, layout });
      setTextDirty(false);
      setNotice('JSON applied.');
      setError('');
      setIssues([]);
    } catch {
      setError('Enter valid JSON before applying changes.');
    }
  }

  function switchTab(mode: 'visual' | 'json') {
    if (mode === 'visual' && (advanced || textDirty)) return;
    if (mode === 'json' && !textDirty) setText(JSON.stringify(draftValue, null, 2));
    setTab(mode);
  }

  function openRun() {
    setRunVersion(published);
  }

  const workflowPath = `/w/${workspaceId}/workflows/${workflowId}`;
  const frozen = operation === 'publish' || pendingPublication !== undefined;
  if (!loaded)
    return (
      <main className="panel p-5" aria-live="polite">
        {error || 'Loading workflow editor…'}
      </main>
    );

  return (
    <main
      className="grid min-w-0 gap-4"
      onKeyDown={(event) => {
        if (
          frozen ||
          tab !== 'visual' ||
          !((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z')
        )
          return;
        if (
          event.target instanceof HTMLElement &&
          event.target.closest('input,textarea,select,[contenteditable]')
        )
          return;
        event.preventDefault();
        dispatch({ type: event.shiftKey ? 'redo' : 'undo' });
      }}
    >
      <header className="grid gap-3">
        <Link
          to={workflowPath}
          data-editor-navigation
          className="justify-self-start text-sm"
          onClick={(event) => {
            if (
              (dirty || textDirty || pendingPublication) &&
              !window.confirm('Leave without your unsaved changes?')
            )
              event.preventDefault();
          }}
        >
          Back to workflow
        </Link>
        <h1 className="text-2xl font-semibold">Workflow editor · {name}</h1>
        <div className="flex flex-wrap items-center gap-2" aria-label="Workflow actions">
          <button
            className="btn"
            disabled={!!operation || conflict || frozen || textDirty}
            onClick={() => {
              void save(true);
            }}
          >
            Save draft
          </button>
          <button
            className="btn"
            disabled={!!operation || frozen || textDirty}
            onClick={() => {
              void validate();
            }}
          >
            Validate
          </button>
          <button
            className="btn btn-primary"
            disabled={!!operation || conflict || textDirty}
            onClick={() => {
              void publish();
            }}
          >
            {pendingPublication ? 'Retry publication' : 'Publish'}
          </button>
          <button
            className="btn"
            disabled={published === undefined || !!operation || frozen}
            onClick={() => {
              openRun();
            }}
          >
            Run{published === undefined ? '' : ` v${published}`}
          </button>
          <span role="status" className="muted text-sm">
            {operation === 'save'
              ? 'Saving draft…'
              : operation === 'publish'
                ? 'Publishing…'
                : operation === 'validate'
                  ? 'Validating…'
                  : textDirty
                    ? 'Unapplied JSON'
                    : pendingPublication
                      ? 'Publication confirmation pending'
                      : dirty
                        ? 'Unsaved changes'
                        : baseline.revision
                          ? `Draft saved · revision ${baseline.revision}`
                          : 'Draft not saved yet'}
          </span>
        </div>
        {notice && (
          <p role="status" className="text-sm">
            {notice}
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-red-300">
            {error}
          </p>
        )}
        {conflict && (
          <div className="panel grid gap-2 p-3">
            <p>
              The shared draft or published head changed. Review the latest state or keep a copy of
              your edit.
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                className="btn"
                onClick={() => {
                  if (!window.confirm('Discard local changes and reload the shared draft?')) return;
                  setLoaded(false);
                  setConflict(false);
                  setError('');
                  setLoadGeneration((value) => value + 1);
                }}
              >
                Reload shared draft
              </button>
              <button
                className="btn"
                onClick={() => {
                  void reconcile();
                }}
              >
                Keep my edits
              </button>
            </div>
          </div>
        )}
        <div className="flex flex-wrap gap-2" aria-label="Editor view">
          <button
            className="btn"
            aria-pressed={tab === 'visual'}
            disabled={!!advanced || textDirty}
            onClick={() => switchTab('visual')}
          >
            Visual
          </button>
          <button className="btn" aria-pressed={tab === 'json'} onClick={() => switchTab('json')}>
            JSON
          </button>
          <button
            className="btn"
            onClick={() =>
              exportText(
                textDirty ? text : JSON.stringify(draftValue, null, 2),
                textDirty ? 'workflow-recovery.json' : 'workflow.json',
              )
            }
          >
            {textDirty ? 'Download recovery JSON' : 'Export JSON'}
          </button>
          {tab === 'visual' && (
            <>
              <button
                className="btn"
                disabled={!history.past.length || frozen}
                onClick={() => {
                  dispatch({ type: 'undo' });
                  setIssues([]);
                }}
              >
                Undo
              </button>
              <button
                className="btn"
                disabled={!history.future.length || frozen}
                onClick={() => {
                  dispatch({ type: 'redo' });
                  setIssues([]);
                }}
              >
                Redo
              </button>
            </>
          )}
        </div>
      </header>
      {tab === 'json' ? (
        <section className="panel grid gap-3 p-4">
          {advanced && (
            <p>This definition needs JSON editing before it can be opened on the canvas.</p>
          )}
          <label className="label" htmlFor="workflow-json">
            Workflow JSON
          </label>
          <textarea
            id="workflow-json"
            className="input mono min-h-80"
            value={text}
            disabled={frozen}
            onChange={(event) => {
              setText(event.target.value);
              setTextDirty(true);
            }}
          />
          <div className="flex flex-wrap items-center gap-2">
            <button className="btn" disabled={!textDirty || frozen} onClick={applyJson}>
              Apply JSON
            </button>
            <button
              className="btn"
              disabled={!textDirty || frozen}
              onClick={() => {
                setText(JSON.stringify(draftValue, null, 2));
                setTextDirty(false);
              }}
            >
              Discard text edits
            </button>
            <label className="text-sm">
              Import JSON{' '}
              <input
                type="file"
                accept=".json,application/json"
                disabled={frozen}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (!file) return;
                  if (file.size > 256 * 1024) {
                    setError('The import file is too large.');
                    return;
                  }
                  if (textDirty && !window.confirm('Replace the unapplied JSON text?')) return;
                  void file
                    .text()
                    .then((value) => {
                      setText(value);
                      setTextDirty(true);
                    })
                    .catch((reason) => setError(message(reason)));
                }}
              />
            </label>
          </div>
        </section>
      ) : (
        <div className="grid min-w-0 gap-3 xl:grid-cols-[11rem_minmax(0,1fr)_19rem]">
          <section className="panel grid content-start gap-2 p-3" aria-label="Node library">
            <h2 className="font-semibold">Node library</h2>
            <label className="label" htmlFor="node-search">
              Node library search
            </label>
            <input
              id="node-search"
              className="input"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            <button className="btn" onClick={() => setSelected(undefined)}>
              Workflow inputs
            </button>
            <button
              className="btn"
              disabled={frozen}
              onClick={() => {
                if (
                  history.present.definition.nodes.length > 0 &&
                  !window.confirm('Replace the draft with the PR Risk fixture template?')
                )
                  return;
                change({ definition: structuredClone(PR_RISK_WORKFLOW), layout: {} });
                setSelected(undefined);
              }}
            >
              Use PR Risk fixture template
            </button>
            {WORKFLOW_NODE_TYPES.filter((type) =>
              NODE_LABELS[type].toLowerCase().includes(search.toLowerCase()),
            ).map((type) => (
              <button
                key={type}
                className="btn text-left"
                disabled={frozen}
                draggable={!frozen}
                onDragStart={(event) => event.dataTransfer.setData(NODE_DRAG_TYPE, type)}
                onClick={() => add(type)}
              >
                Add {NODE_LABELS[type]}
              </button>
            ))}
          </section>
          <div className="min-w-0 panel p-3">
            <EditorCanvas
              document={history.present}
              selectedId={selected}
              onSelect={setSelected}
              onChange={change}
              onError={setError}
              invalidNodeIds={
                new Set(
                  issues.flatMap((issue) =>
                    issue.path[0] === 'nodes' &&
                    typeof issue.path[1] === 'number' &&
                    history.present.definition.nodes[issue.path[1]]
                      ? [history.present.definition.nodes[issue.path[1]]!.id]
                      : [],
                  ),
                )
              }
            />
          </div>
          <div className="min-w-0 panel p-3">
            <EditorInspector
              workspaceId={workspaceId}
              document={history.present}
              selectedId={selected}
              onChange={change}
              onSelect={setSelected}
              onError={setError}
              issues={issues}
              frozen={frozen}
            />
          </div>
        </div>
      )}
      {issues.length > 0 && (
        <section className="panel grid gap-2 p-3" aria-label="Validation issues">
          <h2 className="font-semibold">Validation issues</h2>
          {issues.map((issue, index) => (
            <button
              key={index}
              className="btn text-left"
              onClick={() => {
                if (issue.path[0] === 'nodes' && typeof issue.path[1] === 'number')
                  setSelected(history.present.definition.nodes[issue.path[1]]?.id);
                else setSelected(undefined);
              }}
            >
              {issue.path.join('.') || 'Workflow'} · {issue.message}
            </button>
          ))}
        </section>
      )}
      {runVersion !== undefined && (
        <RunInputForm
          workspaceId={workspaceId}
          workflowId={workflowId}
          version={runVersion}
          onClose={() => setRunVersion(undefined)}
          onRun={(id) => navigate(`/w/${workspaceId}/runs/${id}`)}
        />
      )}
    </main>
  );

  function add(type: WorkflowNodeType) {
    try {
      const next = createNode(history.present, type);
      change(next);
      setSelected(next.definition.nodes.at(-1)?.id);
    } catch (reason) {
      setError(message(reason));
    }
  }
}
