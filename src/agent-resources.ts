import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

export type ResourceDiscovery = "project" | "none";

interface SkillResource {
  readonly name: string;
  readonly description: string;
  readonly path: string;
}

interface PiSkill {
  name: string;
  description: string;
  filePath: string;
  disableModelInvocation: boolean;
}

// Public subset of pi-coding-agent. Keep CLI-only type declarations, including
// its global Pi message augmentations, out of the Harness agent's type graph.
interface PiResourceLoaders {
  loadProjectContextFiles(options: { cwd: string; agentDir: string }): { path: string; content: string }[];
  loadSkillsFromDir(options: { dir: string; source: "project" }): { skills: PiSkill[] };
  formatSkillsForPrompt(skills: PiSkill[], readTool: "indirect"): string;
}

export interface AgentResources {
  readonly prompt: string;
  readonly skills: readonly SkillResource[];
}

export function projectScopes(cwd: string): { scopes: string[]; git: boolean } {
  const scopes: string[] = [];
  let scope = cwd;
  while (true) {
    scopes.push(scope);
    if (existsSync(join(scope, ".git"))) return { scopes: scopes.reverse(), git: true };
    const parent = dirname(scope);
    if (parent === scope) return { scopes: [cwd], git: false };
    scope = parent;
  }
}

function isWithin(directory: string, path: string): boolean {
  const local = relative(directory, path);
  return !isAbsolute(local) && local !== ".." && !local.startsWith(`..${sep}`);
}

function realPath(path: string): string | undefined {
  try { return realpathSync(path); }
  catch { return undefined; }
}

export async function loadAgentResources(cwd: string, discovery: ResourceDiscovery, team = true): Promise<AgentResources> {
  // Benchmarks select this before any Pi import, filesystem discovery or settings resolution.
  if (discovery === "none") return { prompt: "", skills: [] };

  // DefaultResourceLoader.reload() also resolves packages and reads other resource types.
  // Use its exported context and skill loaders directly instead of starting that pipeline.
  const piModule = import.meta.resolve("@earendil-works/pi-coding-agent");
  const { loadProjectContextFiles, loadSkillsFromDir, formatSkillsForPrompt }: PiResourceLoaders = await import(piModule);
  const directory = realpathSync(cwd);
  const { scopes } = projectScopes(directory);
  const root = scopes[0]!;
  const contextByScope = new Map<string, { path: string; content: string }>();
  const contextPaths = new Set<string>();
  for (const file of loadProjectContextFiles({ cwd: directory, agentDir: root })) {
    const canonical = realPath(file.path);
    if (scopes.includes(dirname(file.path)) && /^AGENTS(?:\.override)?\.md$/i.test(basename(file.path))
      && canonical && isWithin(root, canonical) && !contextPaths.has(canonical)) {
      contextPaths.add(canonical);
      contextByScope.set(dirname(file.path), file);
    }
  }
  const instructions = scopes.flatMap(scope => {
    const file = contextByScope.get(scope);
    return file?.content.trim() ? [`## ${file.path}\n\n${file.content.trim()}`] : [];
  });

  // Le guide intégré peut aussi être découvert comme ressource locale dans Octave.
  // Une ressource homonyme fournie par le projet reste prioritaire.
  const builtin = ["../", "../../"].map(root => realPath(fileURLToPath(
    new URL(root + ".agents/skills/shared-repl/SKILL.md", import.meta.url)))).find(Boolean);
  const skillByName = new Map<string, PiSkill>();
  const skillPaths = new Set<string>();
  for (const scope of scopes.toReversed()) {
    for (const subdirectory of [".agents/skills", ".pi/skills", ".codex/skills"]) {
      const dir = join(scope, subdirectory);
      const canonicalDir = realPath(dir);
      if (!canonicalDir || !isWithin(root, canonicalDir)) continue;
      const { skills } = loadSkillsFromDir({ dir, source: "project" });
      for (const skill of skills.sort((a, b) => a.filePath.localeCompare(b.filePath, "en"))) {
        const canonical = realPath(skill.filePath);
        if (basename(skill.filePath) !== "SKILL.md" || !canonical || !isWithin(root, canonical)
          || (!team && canonical === builtin) || skillPaths.has(canonical) || skillByName.has(skill.name)) continue;
        skillPaths.add(canonical);
        skillByName.set(skill.name, skill);
      }
    }
  }
  if (team && builtin && !skillByName.has("shared-repl")) {
    const skill = loadSkillsFromDir({ dir: dirname(builtin), source: "project" }).skills.find(skill => skill.name === "shared-repl");
    if (skill) skillByName.set(skill.name, skill);
  }
  const visibleSkills = [...skillByName.values()].filter(skill => !skill.disableModelInvocation)
    .sort((a, b) => a.name.localeCompare(b.name, "en")).slice(0, 100)
    .map(skill => ({ ...skill, name: skill.name.slice(0, 64), description: skill.description.replace(/\s+/g, " ").trim().slice(0, 240) }));
  const catalog = formatSkillsForPrompt(visibleSkills, "indirect").trim();
  const prompt = [
    ...(instructions.length ? ["# Consignes du dépôt\n\nApplique les consignes dans l’ordre indiqué. En cas de conflit, la consigne du dossier le plus proche du répertoire de travail prévaut.\n\n" + instructions.join("\n\n")] : []),
    ...(catalog ? ["Quand une description correspond à la tâche, lis le SKILL.md indiqué via python_repl. Utilise from pathlib import Path puis Path(chemin).read_text(encoding='utf-8').\n\n" + catalog] : []),
  ].join("\n\n");
  return { prompt, skills: visibleSkills.map(skill => ({ name: skill.name, description: skill.description, path: skill.filePath })) };
}
