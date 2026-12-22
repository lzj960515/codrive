import { useEffect, useRef, useState } from "react";
import { Check, SlidersHorizontal, X } from "lucide-react";
import type { InspectionScope } from "../src/infrastructure/inspection-scope.js";
import { api } from "./shared";

type Response = { scope: InspectionScope | null };

export function ScopePicker({ projectId }: { projectId: string }) {
  const path = "/api/projects/" + encodeURIComponent(projectId) + "/inspection-scope";
  const [scope, setScope] = useState<InspectionScope | null>(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    api<Response>(path, { signal: controller.signal })
      .then(({ scope }) => {
        if (!controller.signal.aborted) {
          setScope(scope);
          setError("");
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [path, reload]);

  if (error) return (
    <button className="scope-trigger" title={error} onClick={() => setReload(reload + 1)}>
      重试读取范围
    </button>
  );
  if (!scope) return null;
  const count = scope.items.filter(item => item.enabled).length;
  return (
    <>
      <button className="scope-trigger" aria-label={"巡检范围，已选 " + count + " 项"}
        aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <SlidersHorizontal /><span>巡检范围</span><b>{count}</b>
      </button>
      {open && <ScopeDialog scope={scope} close={() => setOpen(false)}
        reload={() => { setOpen(false); setReload(reload + 1); }}
        save={async selected => {
          const result = await api<Response>(path, {
            method: "PUT", body: JSON.stringify({ revision: scope.revision, selected }),
          });
          setScope(result.scope);
          setOpen(false);
        }} />}
    </>
  );
}

function ScopeDialog({ scope, close, save, reload }: {
  scope: InspectionScope;
  close: () => void;
  save: (selected: string[]) => Promise<void>;
  reload: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const groups = [...new Set(scope.items.map(item => item.group))];
  const [group, setGroup] = useState(groups[0]!);
  const [selected, setSelected] = useState(() => new Set(scope.items.filter(i => i.enabled).map(i => i.name)));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const changed = scope.items.some(item => selected.has(item.name) !== item.enabled);
  const items = scope.items.filter(item => item.group === group);
  const count = (name: string) => scope.items.filter(i => i.group === name && selected.has(i.name)).length;
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  function toggle(name: string) {
    const next = new Set(selected);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    setSelected(next);
  }
  async function submit() {
    setSaving(true);
    try {
      await save([...selected]);
    } catch (e) {
      setSaving(false);
      setError((e as Error).message);
    }
  }
  return (
    <dialog className="scope-dialog" ref={dialog} aria-labelledby="scope-title"
      onCancel={e => { e.preventDefault(); if (!saving) close(); }}>
      <header>
        <div>
          <h2 id="scope-title">巡检范围</h2>
          <p>从下一次巡检起，只检查勾选的业务。已登记的任务保持原样。</p>
        </div>
        <button aria-label="关闭" disabled={saving} onClick={close}><X /></button>
      </header>
      <div className="scope-body">
        <nav aria-label="业务分组">
          {groups.map(g => (
            <button key={g} aria-pressed={g === group} onClick={() => setGroup(g)}>
              {g}<b>{count(g) || ""}</b>
            </button>
          ))}
        </nav>
        <select aria-label="选择业务分组" value={group} onChange={e => setGroup(e.target.value)}>
          {groups.map(g => <option key={g} value={g}>{g} · 已选 {count(g)}</option>)}
        </select>
        <section key={group} aria-label={group}>
          {items.map(item => (
            <label key={item.name}>
              <input type="checkbox" disabled={saving} checked={selected.has(item.name)}
                onChange={() => toggle(item.name)} />
              <span><strong>{item.name}</strong><small>{item.description}</small></span>
            </label>
          ))}
        </section>
      </div>
      {error && <div role="alert">{error} <button onClick={reload}>重新加载</button></div>}
      <footer>
        <span aria-live="polite">{selected.size ? "已选 " + selected.size + " / " + scope.items.length + " 项" : "未选择业务，下次跳过检查"}</span>
        <button disabled={saving} onClick={close}>取消</button>
        <button className="scope-save" disabled={!changed || saving} onClick={submit}>
          <Check />{saving ? "保存中…" : "保存范围"}
        </button>
      </footer>
    </dialog>
  );
}
