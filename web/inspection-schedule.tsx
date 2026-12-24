import { useEffect, useRef, useState } from "react";
import { CalendarClock, Check, Pause, Play, X } from "lucide-react";
import { nextInspection, type InspectionSchedule } from "../src/domain/inspection-schedule";
import type { Snapshot } from "./useWorkspace";
import { api } from "./shared";

type ScheduleResponse = { schedule: InspectionSchedule | null };
type Plan = Pick<InspectionSchedule, "enabled" | "weekdays" | "time">;
const days = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
const shortDate = new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric", timeZone: "Asia/Shanghai" });
const dateLabel = (date: string) => shortDate.format(new Date(date + "T00:00:00+08:00"));

export function SchedulePicker({ project }: { project: Snapshot["project"] }) {
  const path = "/api/projects/" + encodeURIComponent(project.id) + "/inspection-schedule";
  const [plan, setPlan] = useState<InspectionSchedule | null>(null);
  const [error, setError] = useState("");
  const [opening, setOpening] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    api<ScheduleResponse>(path, { signal: controller.signal })
      .then(({ schedule }) => { if (!controller.signal.aborted) setPlan(schedule); })
      .catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [path]);

  // 每次打开前读一次，避免在其他页面暂停后又用旧设置覆盖。编辑期间不替换草稿。
  async function showPlan() {
    setOpening(true);
    try {
      const { schedule } = await api<ScheduleResponse>(path);
      setPlan(schedule);
      setError("");
      setOpen(!!schedule);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "读取巡检计划失败。");
    } finally {
      setOpening(false);
    }
  }

  if (error) return (
    <button className="plan-trigger" title={error} disabled={opening} onClick={() => void showPlan()}>
      重试读取计划
    </button>
  );
  if (!plan) return null;
  const readOnly = !!project.archivedAt || project.status === "cancelled";
  const stopped = project.archivedAt ? "项目已归档" : project.status === "cancelled" ? "项目已取消" :
    project.scheduling === "paused" ? "项目已暂停" : null;
  const state = !plan.enabled ? "已暂停" : stopped ?? "已开启";
  return (
    <>
      <button className="plan-trigger" data-active={plan.enabled && !stopped} aria-haspopup="dialog"
        aria-label={"巡检计划，" + state} disabled={opening} onClick={() => void showPlan()}>
        <CalendarClock />巡检计划<b>{state}</b>
      </button>
      {open && <PlanDialog plan={plan} stopped={stopped} readOnly={readOnly} close={() => setOpen(false)}
        save={async (input) => {
          const { schedule } = await api<ScheduleResponse>(path, { method: "PUT", body: JSON.stringify(input) });
          if (!schedule) throw new Error("项目的巡检计划已不可用。");
          setPlan(schedule);
        }} />}
    </>
  );
}

function PlanDialog({ plan, stopped, readOnly, save, close }: {
  plan: InspectionSchedule;
  stopped: string | null;
  readOnly: boolean;
  save: (input: Plan) => Promise<void>;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [weekdays, setWeekdays] = useState(plan.weekdays);
  const [time, setTime] = useState(plan.time);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const changed = time !== plan.time || weekdays.join() !== plan.weekdays.join();
  const valid = !!weekdays.length && !!time;
  const next = valid && !stopped ? nextInspection({ ...plan, weekdays, time }, new Date()) : null;
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);

  async function submit(toggle: boolean) {
    setSaving(true);
    setError("");
    try {
      // 启停立即生效，正在编辑的星期和时间等用户点保存后再提交。
      await save(toggle
        ? { enabled: !plan.enabled, weekdays: plan.weekdays, time: plan.time }
        : { enabled: plan.enabled, weekdays, time });
      if (!toggle) close();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "保存失败，请重试。");
    } finally {
      setSaving(false);
    }
  }

  return (
    <dialog ref={dialog} className="scope-dialog plan-dialog" aria-labelledby="plan-title"
      onCancel={e => { e.preventDefault(); if (!saving) close(); }}>
      <header>
        <h2 id="plan-title">巡检计划</h2>
        <button aria-label="关闭" onClick={close} disabled={saving}><X /></button>
      </header>
      <div className="plan-body">
        <div className="plan-status">
          <div>
            <strong>定时巡检{plan.enabled ? "已开启" : "已暂停"}</strong>
            <p>暂停后不再启动新巡检，已开始的任务照常继续。</p>
          </div>
          <button disabled={saving || readOnly} onClick={() => void submit(true)}>
            {plan.enabled ? <><Pause />暂停巡检</> : <><Play />开启巡检</>}
          </button>
        </div>
        <div>
          <strong id="plan-days">每周重复</strong>
          <div role="group" aria-labelledby="plan-days" className="plan-days">
            {days.map((name, i) => {
              const day = i + 1;
              const selected = weekdays.includes(day);
              return (
                <button key={day} aria-pressed={selected} disabled={saving || readOnly}
                  onClick={() => setWeekdays(selected ? weekdays.filter(n => n !== day) : [...weekdays, day].sort())}>
                  {name}
                </button>
              );
            })}
          </div>
        </div>
        <label className="plan-time">
          <strong>开始时间</strong><span>上海时间</span>
          <input type="time" aria-label="开始时间（上海时间）" value={time} disabled={saving || readOnly}
            onChange={e => setTime(e.target.value)} />
        </label>
        <div className="plan-preview" aria-live="polite">
          {stopped ? <p>{stopped}，定时巡检暂不运行。</p> :
            !weekdays.length ? <p>至少选一天巡检。</p> :
            !time ? <p>请填写完整的开始时间。</p> :
            next ? (
              <>
                <strong>{changed ? "保存后下次巡检" : "下次巡检"} · {dateLabel(next.date)} {time}</strong>
                <p>检查 {dateLabel(next.checkDates[0]!)}
                  {next.checkDates.length > 1 && <>至{dateLabel(next.checkDates.at(-1)!)}，逐日统计</>}。</p>
              </>
            ) : <p>计划已暂停，开启后按选定的星期和时间巡检。</p>}
        </div>
      </div>
      {error && <div role="alert">{error}</div>}
      <footer>
        <span>{changed && "时间安排尚未保存"}</span>
        <button disabled={saving} onClick={close}>{changed ? "取消" : "完成"}</button>
        <button className="scope-save" disabled={!valid || !changed || saving || readOnly} onClick={() => void submit(false)}>
          <Check />{saving ? "保存中…" : "保存计划"}
        </button>
      </footer>
    </dialog>
  );
}
