import { useMemo, useState } from "preact/hooks";
import { Back, Branch, ChevronDown, ChevronRight, File, Folder, Refresh } from "../../components/content/icons.tsx";
import { Highlighted } from "../../components/content/Code.tsx";
import { Markdown } from "../../components/content/Markdown.tsx";
import { parsePatch } from "../../lib/format.ts";
import type { Change, FileContent, Project } from "../../protocol/launcher.ts";
import { useProject, useProjectData, type FileDraft } from "../../store/project.ts";
import "./files.css";

type Selection = { path: string; staged?: boolean };
type TreeProps = {
  project: Project; revision: number; selected?: Selection; statuses: Map<string, string>;
  open(file: Selection): void;
};

function Status({ status }: { status?: string }) {
  return status ? <span class={`file-status mono ${status === "D" ? "bad-text" : status === "M" ? "warn-text" : "good-text"}`}>{status}</span> : null;
}

function Directory({ path, tree }: { path: string; tree: TreeProps }) {
  const { data, error } = useProjectData(() => tree.project.list(path), tree.revision);
  const [expanded, setExpanded] = useState(new Set<string>());
  if (!data?.entries.length) return <div class="file-note">{error ?? (data ? "Empty folder" : "Loading…")}</div>;
  return <ul>{data.entries.map(({ name, directory }) => {
    const child = path ? path + "/" + name : name;
    const visible = expanded.has(name);
    return <li key={child}>
      {directory ? <>
        <button class="file-row" aria-expanded={visible} onClick={() => {
          const next = new Set(expanded);
          if (visible) next.delete(name); else next.add(name);
          setExpanded(next);
        }}>
          {visible ? <ChevronDown /> : <ChevronRight />}<Folder /><span class="ellipsis">{name}</span>
        </button>
        {visible && <Directory path={child} tree={tree} />}
      </> : <button class="file-row leaf" aria-label={name} title={child} aria-current={tree.selected?.path === child}
        onClick={() => tree.open({ path: child })}>
        <File /><span class="ellipsis">{name}</span><Status status={tree.statuses.get(child)} />
      </button>}
    </li>;
  })}</ul>;
}

function Changes({ git, tree }: { git: ReturnType<typeof useProject>["git"]; tree: TreeProps }) {
  if (!git.data?.changes.length) return <div class="file-note">{git.error ?? (!git.data ? "Reading changes…" :
    git.data.git ? "No changes in this folder." : "No Git repository available.")}</div>;
  const groups: [string, Change[]][] = [
    ["Staged", git.data.changes.filter(c => c.staged)],
    ["Unstaged", git.data.changes.filter(c => !c.staged && c.status !== "?")],
    ["Untracked", git.data.changes.filter(c => c.status === "?")],
  ];
  return <>{groups.map(([name, changes]) => changes.length > 0 && <section key={name}>
    <h3 class="file-group">{name} · {changes.length}</h3>
    {changes.map(({ path, staged, status }) => {
      const file = status === "?" ? { path } : { path, staged };
      return <button class="file-row" key={path} aria-label={path} title={path}
        aria-current={tree.selected?.path === path && tree.selected.staged === file.staged} onClick={() => tree.open(file)}>
        <File /><span class="ellipsis">{path}</span><Status status={status} />
      </button>;
    })}
  </section>)}</>;
}

function Diff({ patch }: { patch: string }) {
  const file = useMemo(() => parsePatch(patch)[0], [patch]);
  if (!file?.lines.length) return <div class="file-note">{file?.binary ? "Binary file." : "No line changes."}</div>;
  return <pre class="code file-diff" aria-label="File diff">{file.lines.map((line, i) =>
    <div key={i} class={`diff-${line.kind}`}>{line.kind === "add" ? "+" : line.kind === "remove" ? "-" : " "}{line.text}</div>
  )}</pre>;
}

function Source({ path, text }: { path: string; text: string }) {
  const ext = path.split(".").pop()!.toLowerCase();
  const lang = ext === "tsx" ? "typescript" : ext === "jsx" ? "javascript" : ext;
  const lines = useMemo(() => {
    const count = text.split("\n").length;
    return count <= 20000 ? Array.from({ length: count }, (_, i) => i + 1).join("\n") : "";
  }, [text]);
  return <pre class="code file-code"><span aria-hidden="true" class="file-lines">{lines}</span><code><Highlighted lang={lang} text={text} /></code></pre>;
}

function Viewer({ drafts, project, selection, revision, back, refresh, open }: {
  drafts: Map<string, FileDraft>; project: Project; selection: Selection; revision: number; back(): void; refresh(): void; open(file: Selection): void;
}) {
  const { path, staged } = selection;
  const { data, error } = useProjectData<FileContent | { patch: string }>(() =>
    staged === undefined ? project.read(path) : project.diff(path, staged), revision);
  const [source, setSource] = useState(false);
  const [edit, showEdit] = useState(() => staged === undefined ? drafts.get(path) : undefined);
  const setEdit = (draft?: FileDraft) => {
    if (draft) drafts.set(path, draft); else drafts.delete(path);
    showEdit(draft);
  };
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string>();
  const markdown = /\.(md|markdown)$/i.test(path) && data && "text" in data && data.text.length <= 100000;
  const cancel = () => { setEdit(undefined); setFailure(undefined); };
  const save = async () => {
    if (!edit || saving) return;
    setSaving(true);
    try {
      await project.save(path, edit.crlf ? edit.text.replace(/\r?\n/g, "\r\n") : edit.text, edit.version);
      // Le fichier a pu être rouvert et modifié pendant la requête.
      if (drafts.get(path) === edit) cancel();
      refresh();
    } catch (cause) { setFailure((cause as Error).message); }
    finally { setSaving(false); }
  };
  return <section class="file-view view" aria-label="File viewer">
    <div class="file-toolbar">
      <button class="icon-btn file-back" aria-label="Back to files" title="Back to files" onClick={back}><Back /></button>
      <span class="file-path mono" title={path}><bdi>{path}</bdi></span>
      {edit ? <>
        <button class="tab" disabled={saving} onClick={cancel}>Cancel</button>
        <button class="btn primary" disabled={saving} onClick={save}>Save</button>
      </> : <>
        {data && "patch" in data && <button class="tab" onClick={() => open({ path })}>Open file</button>}
        {markdown && <button class="tab" onClick={() => setSource(!source)}>{source ? "Preview" : "Source"}</button>}
        {data && "text" in data && <button class="btn" onClick={() => setEdit({ text: data.text, version: data.version, crlf: data.text.includes("\r\n") })}>Edit</button>}
        <button class="icon-btn" aria-label="Refresh file" title="Refresh file" onClick={refresh}><Refresh /></button>
      </>}
    </div>
    {failure && <div class="file-note bad-text" role="alert">{failure}</div>}
    {edit ? <textarea class="code file-edit" aria-label="Edit file" autoFocus spellcheck={false} wrap="off"
      value={edit.text} disabled={saving} onInput={event => setEdit({ ...edit, text: event.currentTarget.value })}
      onKeyDown={event => {
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") { event.preventDefault(); void save(); }
        if (event.key === "Escape") { event.preventDefault(); if (!saving) cancel(); }
      }} /> : !data ? <div class="file-note">{error ?? "Loading…"}</div>
      : "patch" in data ? <Diff patch={data.patch} />
      : "image" in data ? <div class="file-picture"><img src={data.image} alt={path} /></div>
      : markdown && !source ? <div class="file-preview"><Markdown text={data.text} /></div>
      : <Source path={path} text={data.text} />}
  </section>;
}

export function Files({ drafts, project, folder, turn }: { drafts: Map<string, FileDraft>; project: Project; folder?: string; turn: boolean }) {
  const { revision, refresh, git } = useProject(project, turn);
  const [changes, setChanges] = useState(false);
  const [selected, open] = useState<Selection>();
  const statuses = useMemo(() => new Map(git.data?.changes.map(c => [c.path, c.status])), [git.data]);
  const tree = { project, revision, selected, statuses, open };
  const name = folder?.split(/[/\\]/).pop() || "Explorer";
  return <div class={`file-browser${selected ? " has-file" : ""}`}>
    <section class="file-nav view" aria-label="Project files">
      <div class="file-toolbar">
        <button class={`tab ellipsis${changes ? "" : " on"}`} aria-pressed={!changes} title={folder} onClick={() => setChanges(false)}><Folder /><span class="ellipsis">{name}</span></button>
        <button class={`tab${changes ? " on" : ""}`} aria-label="Changes" aria-pressed={changes} onClick={() => setChanges(true)}>
          <Branch />Changes{statuses.size > 0 && <span class="muted">{statuses.size}</span>}
        </button>
        <button class="icon-btn" aria-label="Refresh files" title="Refresh files" onClick={refresh}><Refresh /></button>
      </div>
      <div class="file-list" hidden={changes}><Directory path="" tree={tree} /></div>
      {changes && <div class="file-list"><Changes git={git} tree={tree} /></div>}
    </section>
    {!selected && <div class="file-empty">Select a file to preview</div>}
    {selected && <Viewer drafts={drafts} key={JSON.stringify(selected)} project={project} selection={selected} revision={revision}
      back={() => open(undefined)} refresh={refresh} open={open} />}
  </div>;
}
