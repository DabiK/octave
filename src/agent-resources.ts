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

// Pi 1.11 réexporte ces fonctions telles quelles. Son index charge aussi les outils et les modes
// interactifs, inutiles à chaque démarrage. Les deux chemins ne sont pas une API stable : si Pi
// change de disposition, revenir à son entrée publique. Le test vérifie l'identité des réexports.
async function projectLoaders(): Promise<PiResourceLoaders> {
  const entry = import.meta.resolve("@earendil-works/pi-coding-agent");
  const context = new URL("./core/resource-loader.js", entry), skills = new URL("./core/skills.js", entry);
  if (existsSync(context) && existsSync(skills)) {
    const [{ loadProjectContextFiles }, { loadSkillsFromDir, formatSkillsForPrompt }] = await Promise.all([
      import(context.href), import(skills.href),
    ]);
    if (typeof loadProjectContextFiles === "function" && typeof loadSkillsFromDir === "function" && typeof formatSkillsForPrompt === "function") {
      return { loadProjectContextFiles, loadSkillsFromDir, formatSkillsForPrompt };
    }
  }
  return import(entry);
}

export async function loadAgentResources(cwd: string, discovery: ResourceDiscovery, team = true): Promise<AgentResources> {
  // Benchmarks select this before any Pi import, filesystem discovery or settings resolution.
  if (discovery === "none") return { prompt: "", skills: [] };

  // DefaultResourceLoader.reload() also resolves packages and reads other resource types.
  // Use its exported context and skill loaders directly instead of starting that pipeline.
  const { loadProjectContextFiles, loadSkillsFromDir, formatSkillsForPrompt } = await projectLoaders();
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

  // Les guides intégrés peuvent aussi être découverts comme ressources locales dans Octave.
  // Une ressource homonyme fournie par le projet reste prioritaire.
  const builtin = (name: string) => ["../", "../../"].map(root => realPath(fileURLToPath(
    new URL(root + `.agents/skills/${name}/SKILL.md`, import.meta.url)))).find(Boolean);
  const guides = new Map(["shared-repl", "playwright-cli"].map(name => [name, builtin(name)]));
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
          || (!team && canonical === guides.get("shared-repl")) || skillPaths.has(canonical) || skillByName.has(skill.name)) continue;
        skillPaths.add(canonical);
        skillByName.set(skill.name, skill);
      }
    }
  }
  for (const [name, path] of guides) {
    if (!path || (!team && name === "shared-repl") || skillByName.has(name)) continue;
    const skill = loadSkillsFromDir({ dir: dirname(path), source: "project" }).skills.find(skill => skill.name === name);
    if (skill) skillByName.set(skill.name, skill);
  }
  const visibleSkills = [...skillByName.values()].filter(skill => !skill.disableModelInvocation)
    .sort((a, b) => a.name.localeCompare(b.name, "en")).slice(0, 100)
    .map(skill => ({ ...skill, name: skill.name.slice(0, 64), description: skill.description.replace(/\s+/g, " ").trim().slice(0, 240) }));
  const catalog = formatSkillsForPrompt(visibleSkills, "indirect").trim();
  const prompt = [
    ...(instructions.length ? ["# Repository instructions\n\nFollow these instructions in order. In a conflict, the instructions closest to the working directory take precedence.\n\n" + instructions.join("\n\n")] : []),
    ...(catalog ? ["When a description matches the task, read the indicated SKILL.md via python_repl. Use from pathlib import Path followed by Path(path).read_text(encoding='utf-8').\n\n" + catalog] : []),
  ].join("\n\n");
  return { prompt, skills: visibleSkills.map(skill => ({ name: skill.name, description: skill.description, path: skill.filePath })) };
}
