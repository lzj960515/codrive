export const taskBoardLayout = {
  columns: [
    ["backlog", "待开始"],
    ["working", "工作中"],
    ["reviewing", "审查中"],
    ["waiting", "待你决定"],
    ["done", "已完成"],
    ["cancelled", "已取消"],
  ],
} as const;

export type TaskBoardColumnKey = (typeof taskBoardLayout.columns)[number][0];

export function taskBoardColumn(status: string): TaskBoardColumnKey {
  switch (status) {
    case "working":
    case "reviewing":
    case "done":
    case "cancelled":
      return status;
    case "waiting_for_input":
      return "waiting";
    default:
      return "backlog";
  }
}
