import { expect, it } from "vitest";
import { inspectionDue, nextInspection, type InspectionSchedule } from "../../src/domain/inspection-schedule.js";

const weekdays: InspectionSchedule = { enabled: true, weekdays: [1, 2, 3, 4, 5], time: "09:00", lastStartedOn: null };

it("按上海计划日查到昨天，周一涵盖上周五至周日，工作日检查昨天", () => {
  const monday = { date: "2026-12-28", checkDates: ["2026-12-25", "2026-12-26", "2026-12-27"] };
  expect(nextInspection(weekdays, new Date("2026-12-25T01:00:00Z"))).toEqual(monday);
  expect(inspectionDue(weekdays, new Date("2026-12-28T01:00:10Z"))).toEqual(monday);
  expect(inspectionDue(weekdays, new Date("2026-12-29T01:00:20Z"))?.checkDates).toEqual(["2026-12-28"]);
  expect(inspectionDue(weekdays, new Date("2026-12-27T01:00:00Z"))).toBeNull();
});

it("可选周末和凌晨，跨年逐日计算，停用或当天启动过就跳过", () => {
  const plan = { ...weekdays, weekdays: [2, 6], time: "00:05" };
  const now = new Date("2027-01-01T16:05:20Z");
  expect(inspectionDue(plan, now)).toEqual({
    date: "2027-01-02", checkDates: ["2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01"],
  });
  expect(inspectionDue({ ...plan, enabled: false }, now)).toBeNull();
  expect(nextInspection({ ...plan, enabled: false }, now)).toBeNull();
  expect(inspectionDue({ ...plan, lastStartedOn: "2027-01-02" }, now)).toBeNull();
  expect(nextInspection({ ...plan, lastStartedOn: "2027-01-02", time: "14:00" }, now)?.date).toBe("2027-01-05");
  expect(inspectionDue({ ...plan, weekdays: [6] }, now)?.checkDates).toHaveLength(7);
});
