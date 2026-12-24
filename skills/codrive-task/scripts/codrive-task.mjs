#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const [command, ...args] = process.argv.slice(2);

if (command === "context" && args.length === 1) {
  const [id] = args;
  print(await request(`/api/contexts/tasks/${encodeURIComponent(id)}`));
} else if (command === "resolve") {
  const cwd = resolveCwd(args);
  print(
    await request(
      `/api/contexts/resolve?cwd=${encodeURIComponent(resolve(cwd))}`,
    ),
  );
} else if (command === "report" && args[0]) {
  const [id, ...inputArgs] = args;
  const payload = parseJsonArgument(inputArgs, "report");
  const result = await sendCommand("task.report", { ...payload, taskId: id });
  const context = await request(`/api/contexts/tasks/${encodeURIComponent(id)}`);
  const activity = context.activities.find(candidate =>
    candidate.attemptId === payload.attemptId && candidate.reportOpportunityId === payload.reportOpportunityId,
  );
  if (!activity) fail("Codrive accepted the task report but did not return an activity receipt");
  // 托管回合结束后才会派发审查。只有已切到独立审查的桌面回合在此等结果。
  const desktop = activity.type === "work_completed" && activity.threadId &&
    activity.threadId === process.env.CODEX_THREAD_ID && result.requestedAction === "review" &&
    result.workActivityId === activity.id;
  const { task, ...continuation } = desktop ? await receiveReview(context, activity) : {};
  printSuccess(task ?? result, {
    activityId: activity.id,
    reportOpportunityId: payload.reportOpportunityId,
    ...continuation,
  });
} else if (command === "wait-review" && args.length === 2) {
  const [id, activityId] = args;
  const context = await request(`/api/contexts/tasks/${encodeURIComponent(id)}`);
  const work = context.activities.find(a => a.id === activityId && a.type === "work_completed");
  if (!work?.threadId || work.threadId !== process.env.CODEX_THREAD_ID) fail("请在本次送审的原会话继续。");
  print({ activityId, ...await receiveReview(context, work) });
} else if (command === "discovery" && args[0]) {
  const [id, ...inputArgs] = args;
  const payload = parseJsonArgument(inputArgs, "discovery");
  const result = await sendCommand("task.report_discovery", { ...payload, taskId: id });
  printSuccess(result);
} else if (command === "milestone-context" && args.length === 1) {
  print(await request(`/api/contexts/milestones/${encodeURIComponent(args[0])}`));
} else if (command === "milestone-report" && args[0]) {
  const [id, ...inputArgs] = args;
  const payload = parseJsonArgument(inputArgs, "milestone-report");
  const result = await sendCommand("milestone.report", { ...payload, milestoneId: id });
  printSuccess(result, { reportOpportunityId: payload.reportOpportunityId });
} else if (command === "project-context" && args.length === 1) {
  const [id] = args;
  print(await request(`/api/contexts/projects/${encodeURIComponent(id)}`));
} else if (command === "project-report" && args[0]) {
  const [id, ...inputArgs] = args;
  const payload = parseJsonArgument(inputArgs, "project-report");
  const result = await sendCommand("project.report", {
    ...payload,
    projectId: id,
  });
  printSuccess(result, {
    attemptId: payload.attemptId,
    outcome: payload.outcome,
    reportOpportunityId: payload.reportOpportunityId,
  });
} else {
  fail(
    "Usage: codrive-task <context|resolve|report|wait-review|discovery|project-context|project-report|milestone-context|milestone-report> <id> [--cwd path | --json payload]",
  );
}

function sendCommand(type, payload) {
  return request("/api/commands", {
    method: "POST",
    body: JSON.stringify({ type, payload }),
  });
}

async function request(path, options = {}) {
  const config = await loadConfig();
  const response = await fetch(`http://${config.host}:${config.port}${path}`, {
    ...options,
    headers: {
      "content-type": "application/json",
      "x-codrive-token": config.accessToken,
      "x-codrive-source": "skill",
    },
  });
  if (!response.ok) throw new Error(`Codrive ${response.status}: ${await response.text()}`);
  return response.json();
}

async function loadConfig() {
  const directory = process.env.CODEDRIVE_HOME ?? join(homedir(), ".codrive");
  return JSON.parse(await readFile(join(directory, "config.json"), "utf8"));
}

async function receiveReview(context, work) {
  const deadline = Date.now() + 15 * 60_000;
  try {
    while (Date.now() < deadline) {
      // 等待期间只读本机任务快照，接收时再由服务串行核对本轮身份。
      const task = JSON.parse(await readFile(context.taskDocument, "utf8"));
      const execution = task.currentExecution;
      if (task.id !== work.taskId || task.workActivityId !== work.id ||
          !["reviewing", "working"].includes(task.status) || execution?.status === "interrupted") {
        return { task, next: "任务状态已改变，重新读取 context，按当前状态处理。" };
      }
      if (task.requestedAction === "work" && execution?.threadId) {
        if (execution.status !== "pending" || execution.turnId || execution.threadId !== work.threadId) {
          return { task, next: "已有回合接手，勿重复执行。" };
        }
        const { task: resumed, review } = await sendCommand("task.control", {
          action: "receive_review", taskId: task.id, attemptId: execution.attemptId,
          workActivityId: work.id, threadId: work.threadId,
        });
        return { task: resumed, review, next: "在当前回合重新读取 context，按审查意见和用户授权继续。需要用户决定时用 needs_input 提问。" };
      }
      await delay(1000);
    }
  } catch (error) {
    return { reviewError: error.message, next: "送审已成功。重新读取 context，确认仍在等待后可用 wait-review 续接，勿重复送审。" };
  }
  return { next: `重新读取 context。仍在等待本次审查时继续执行 wait-review ${work.taskId} ${work.id}，勿重复送审。` };
}

function resolveCwd(args) {
  if (args.length === 0) return process.cwd();
  if (args.length === 2 && args[0] === "--cwd" && args[1]) return args[1];
  fail("resolve accepts only --cwd <absolute-path>");
}

function parseJsonArgument(args, commandName) {
  if (args.length !== 2 || args[0] !== "--json" || !args[1]) {
    fail(`${commandName} requires --json <payload>`);
  }
  let payload;
  try {
    payload = JSON.parse(args[1]);
  } catch {
    fail("Invalid JSON supplied to --json");
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    fail("--json payload must be a JSON object");
  }
  return payload;
}

function printSuccess(result, receipt = {}) {
  print({ ok: true, ...receipt, result });
}

function print(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}
