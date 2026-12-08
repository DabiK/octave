import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, writeFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverSkills } from "../src/chat-skills.ts";

test("skills : ressources réelles et métadonnées bornées, aucun chargement, fichiers symlinks exclus", async () => {
  const directory = await mkdtemp(join(tmpdir(), "harness-tui-skills-"));
  try {
    const skill = join(directory, "real");
    await mkdir(skill);
    await writeFile(join(skill, "SKILL.md"), `---\nname: Lecture\ndescription: "${"d".repeat(500)}"\n---\nINSTRUCTION-NEVER-EXECUTED`);
    await mkdir(join(directory, "linked"));
    await symlink(join(skill, "SKILL.md"), join(directory, "linked", "SKILL.md"));
    const inventory = await discoverSkills([directory, directory, join(directory, "missing")]);
    assert.equal(inventory.resources.length, 1);
    assert.equal(inventory.resources[0]!.name, "Lecture");
    assert.equal(inventory.resources[0]!.description.length, 240);
    assert.match(inventory.notes.join("\n"), /Dossier absent/);
    assert.match(inventory.notes.join("\n"), /Ressource illisible/);
    assert.doesNotMatch(JSON.stringify(inventory), /INSTRUCTION-NEVER/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
