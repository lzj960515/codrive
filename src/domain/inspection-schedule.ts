export interface InspectionSchedule {
  enabled: boolean;
  /** 周一至周日为 1 至 7。 */
  weekdays: number[];
  /** 上海时间 HH:mm。 */
  time: string;
  lastStartedOn: string | null;
}

const shanghai = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

export function inspectionClock(now: Date) {
  const local = shanghai.format(now);
  return { date: local.slice(0, 10), time: local.slice(-5) };
}

function dayOffset(date: string, days: number) {
  const value = new Date(date + "T00:00:00Z");
  value.setUTCDate(value.getUTCDate() + days);
  return { date: value.toISOString().slice(0, 10), weekday: value.getUTCDay() || 7 };
}

// 只按所选星期划分日期，暂停或漏跑不会把积压天数追加到下一次。
function planFor(schedule: InspectionSchedule, date: string) {
  const checkDates: string[] = [];
  for (let i = 1; i <= 7; i++) {
    const previous = dayOffset(date, -i);
    checkDates.unshift(previous.date);
    if (schedule.weekdays.includes(previous.weekday)) break;
  }
  return { date, checkDates };
}

export function nextInspection(schedule: InspectionSchedule, now: Date) {
  if (!schedule.enabled) return null;
  const today = inspectionClock(now);
  for (let offset = 0; offset <= 7; offset++) {
    if (offset === 0 && today.time >= schedule.time) continue;
    const day = dayOffset(today.date, offset);
    if (day.date !== schedule.lastStartedOn && schedule.weekdays.includes(day.weekday)) {
      return planFor(schedule, day.date);
    }
  }
  return null;
}

export function inspectionDue(schedule: InspectionSchedule, now: Date) {
  const { date, time } = inspectionClock(now);
  if (!schedule.enabled || schedule.time !== time || schedule.lastStartedOn === date ||
      !schedule.weekdays.includes(dayOffset(date, 0).weekday)) return null;
  return planFor(schedule, date);
}
