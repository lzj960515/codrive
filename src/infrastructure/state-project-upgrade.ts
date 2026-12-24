import { randomUUID } from "node:crypto";
import { access, copyFile, cp, mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** 先备份当前版本，在副本上逐项目转换并校验，成功后统一切换目录和版本标记。 */
export async function upgradeProjects(
  stateDirectory: string,
  marker: { schemaVersion: number; createdAt: string; migratedAt: string },
  migrateProject: (directory: string, migratedAt: string) => Promise<void>,
): Promise<void> {
  const projectsDirectory = join(stateDirectory, "projects");
  await mkdir(projectsDirectory, { recursive: true });
  await backupState(stateDirectory, projectsDirectory, marker.schemaVersion - 1);
  const temporary = join(stateDirectory, `.state-v${marker.schemaVersion}-${randomUUID()}.tmp`);
  const migratedProjects = join(temporary, "projects");
  try {
    await cp(projectsDirectory, migratedProjects, { recursive: true });
    for (const entry of await readdir(migratedProjects, { withFileTypes: true })) {
      if (entry.isDirectory()) await migrateProject(join(migratedProjects, entry.name), marker.migratedAt);
    }
    await replaceState(stateDirectory, migratedProjects, marker);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

async function backupState(stateDirectory: string, projectsDirectory: string, version: number): Promise<void> {
  const destination = join(stateDirectory, "backups", `state-v${version}`);
  try {
    await access(destination);
    await access(join(destination, "projects"));
    await access(join(destination, "state-schema.json"));
    return;
  } catch (error) {
    if (!missing(error)) throw error;
  }
  const temporary = `${destination}.${randomUUID()}.tmp`;
  await mkdir(temporary, { recursive: true });
  await cp(projectsDirectory, join(temporary, "projects"), { recursive: true });
  await copyFile(join(stateDirectory, "state-schema.json"), join(temporary, "state-schema.json"));
  await rename(temporary, destination);
}

async function replaceState(stateDirectory: string, migratedProjects: string, marker: { schemaVersion: number; createdAt: string; migratedAt: string }): Promise<void> {
  const projectsDirectory = join(stateDirectory, "projects");
  const displaced = join(stateDirectory, `.state-v${marker.schemaVersion - 1}-projects-${randomUUID()}.old`);
  const markerPath = join(stateDirectory, "state-schema.json");
  const temporaryMarker = `${markerPath}.${randomUUID()}.tmp`;
  await writeJson(temporaryMarker, marker);
  await rename(projectsDirectory, displaced);
  try {
    await rename(migratedProjects, projectsDirectory);
    await rename(temporaryMarker, markerPath);
  } catch (error) {
    await rm(projectsDirectory, { recursive: true, force: true });
    await rename(displaced, projectsDirectory);
    await rm(temporaryMarker, { force: true });
    throw error;
  }
  await rm(displaced, { recursive: true, force: true });
}

export async function writeJson(path: string, value: unknown): Promise<void> {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function missing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}
