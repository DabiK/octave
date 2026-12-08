import { opendir, open } from "node:fs/promises";
import { constants } from "node:fs";
import { join } from "node:path";

export interface SkillResource { name: string; description: string; path: string }
export interface SkillInventory { resources: SkillResource[]; notes: string[] }

/** Resource inventory only. Never executes, injects or claims a resource is loaded. */
export async function discoverSkills(directories: readonly string[]): Promise<SkillInventory> {
  const resources: SkillResource[] = [], notes: string[] = [];
  for (const directory of [...new Set(directories)].slice(0, 8)) {
    try {
      const entries = await opendir(directory);
      let scanned = 0;
      for await (const entry of entries) {
        if (++scanned > 256 || resources.length >= 100) { notes.push(`Inventaire borné : ${directory}`); break; }
        if (!entry.isDirectory()) continue;
        const path = join(directory, entry.name, "SKILL.md");
        try {
          const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
          let text: string;
          try {
            if (!(await file.stat()).isFile()) { notes.push(`Ressource ignorée (fichier ordinaire requis) : ${path}`); continue; }
            const buffer = Buffer.alloc(4096);
            const read = await file.read(buffer, 0, buffer.length, 0);
            text = buffer.subarray(0, read.bytesRead).toString("utf8");
          } finally { await file.close(); }
          // Simple metadata preview, not a YAML parser or a skill loader.
          const field = (name: string) => text.match(new RegExp(`^${name}:\\s*(.+)$`, "m"))?.[1]?.trim().replace(/^["']|["']$/g, "");
          resources.push({ name: (field("name") || entry.name).slice(0, 120),
            description: (field("description") || "Description non fournie dans l'aperçu.").slice(0, 240), path });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") notes.push(`Ressource illisible : ${path}`);
        }
      }
    } catch (error) {
      notes.push((error as NodeJS.ErrnoException).code === "ENOENT" ? `Dossier absent : ${directory}` : `Dossier illisible : ${directory}`);
    }
  }
  if (directories.length > 8) notes.push("Seuls les huit premiers dossiers ont été examinés.");
  resources.sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path));
  return { resources, notes };
}
