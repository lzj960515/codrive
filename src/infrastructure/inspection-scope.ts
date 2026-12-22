import { createHash, randomUUID } from "node:crypto";
import { lstat, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { WorkflowConflictError } from "../domain/errors.js";

export interface InspectionScope {
  revision: string;
  items: { group: string; name: string; description: string; enabled: boolean }[];
}

const invalid = () => new WorkflowConflictError("请检查 docs/inspection-scope.md 的分组、业务名称和勾选格式。");

function parse(markdown: string): InspectionScope {
  const items: InspectionScope["items"] = [];
  const names = new Set<string>();
  let group = "";
  for (const line of markdown.split(/\r?\n/)) {
    if (line.startsWith("## ")) group = line.slice(3).trim();
    if (!/^\s*[-*+]\s+\[/.test(line)) continue;
    const match = /^- \[([ xX])\] \*\*(.+?)\*\* (.+)$/.exec(line);
    if (!group || !match) throw invalid();
    const name = match[2]!.trim();
    const description = match[3]!.trim();
    if (!name || !description || names.has(name)) throw invalid();
    names.add(name);
    items.push({ group, name, description, enabled: match[1] !== " " });
  }
  if (!items.length) throw invalid();
  return { revision: createHash("sha256").update(markdown).digest("hex"), items };
}

async function document(root: string) {
  try {
    const path = join(await realpath(root), "docs", "inspection-scope.md");
    if (!(await lstat(path)).isFile() || await realpath(path) !== path) throw invalid();
    const markdown = await readFile(path, "utf8");
    return { path, markdown, scope: parse(markdown) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function readInspectionScope(root: string) {
  return (await document(root))?.scope ?? null;
}

export async function saveInspectionScope(root: string, revision: string, selected: string[]) {
  const source = await document(root);
  if (!source || source.scope.revision !== revision) {
    throw new WorkflowConflictError("业务清单已更新，请重新加载后再选择。");
  }
  const names = new Set(selected);
  if (selected.some(name => !source.scope.items.some(item => item.name === name))) throw invalid();
  // 保留项目自己的说明、顺序、换行和未改动的标记，只替换复选框。
  let index = 0;
  const text = source.markdown.replace(/^- \[[ xX]\]/gm, marker => {
    const item = source.scope.items[index++]!;
    return names.has(item.name) === item.enabled ? marker : item.enabled ? "- [ ]" : "- [x]";
  });
  const scope = parse(text);
  const temporary = source.path + "." + randomUUID();
  try {
    await writeFile(temporary, text, { flag: "wx" });
    await rename(temporary, source.path);
  } finally {
    await rm(temporary, { force: true });
  }
  return scope;
}
