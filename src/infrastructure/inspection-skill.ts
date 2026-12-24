import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";

/** 只调度项目自己提供的日常巡检技能。多个候选时不猜测使用哪一个。 */
export async function inspectionSkill(repositoryPath: string): Promise<string | null> {
  const root = join(repositoryPath, ".agents", "skills");
  try {
    const candidates = (await readdir(root, { withFileTypes: true }))
      .filter(entry => entry.isDirectory() && /^[a-z0-9-]+-daily-inspection$/.test(entry.name));
    if (candidates.length !== 1) return null;
    const name = candidates[0]!.name;
    return (await stat(join(root, name, "SKILL.md"))).isFile() ? name : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}
