// Étapes du fil (fil.feature) : relecture du journal puis direct, texte en cours, cellules dépliées, échec d'un tour,
// rechargement de la page et liste des cellules.
import { Given, Then, When } from "@cucumber/cucumber";
import type { DataTable } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { Addresses } from "../pages/addresses.ts";
import { expectColoredTokens } from "../pages/code-colors.ts";
import { fontSize } from "../pages/text-size.ts";
import { ThreadDetails } from "../pages/thread-details.ts";
import { ThreadImages } from "../pages/thread-images.ts";
import { ThreadThoughts } from "../pages/thoughts.ts";
import { LAST_STEP, LIVE_TEXT, LIVE_THINKING, backgroundTurn, cellPlan, hostCell, hugeTraceback, nameStep, pastTurn, playTurns, runCell, settleTurn, thinkLive, turnFailure, writeLive } from "../support/fil.ts";
import { admitWorker, settleWorker } from "../support/workers.ts";
import type { OctaveWorld } from "../support/world.ts";

const LONG_CELL = "cellule longue";

const details = (world: OctaveWorld) => new ThreadDetails(world.app);
const images = (world: OctaveWorld) => new ThreadImages(world.app);
const thoughts = (world: OctaveWorld) => new ThreadThoughts(world.app.thread);
const failure = (reason: string) => { const [ename, ...rest] = reason.split(": "); return { ename: ename!, evalue: rest.join(": ") }; };

// Mise en place du moteur.

Given("un tour passé avant l'ouverture : le message {texte}, une cellule et la réponse {texte}", async function (this: OctaveWorld, prompt: string, answer: string) {
  await pastTurn(this.engine, prompt, [{ code: "# comparer les parseurs\nprint(compare())", stdout: "second\n" }], answer);
});

Given("un tour passé avant l'ouverture qui a exécuté la cellule {texte}", async function (this: OctaveWorld, code: string) {
  await pastTurn(this.engine, "Lis le module", [{ code, stdout: "x".repeat(120) }], "Module lu.");
});

Given("un agent qui écrit {texte} en direct puis répond longuement de {texte} à {texte}", function (this: OctaveWorld, live: string, start: string, end: string) {
  playTurns(this.engine, async (_prompt, engine) => {
    writeLive(engine, live);
    await engine.wait(LIVE_TEXT);
    // Plus long que l'extrait du journal (4 096 unités) : la réponse complète n'arrive que par le direct ou avec la fin du tour.
    return `${start} : ${"le second parseur ne lit chaque ligne qu'une fois. ".repeat(100)}${end}`;
  });
});

Given("un agent qui réfléchit {texte} en direct, exécute une cellule puis répond {texte}", function (this: OctaveWorld, thought: string, answer: string) {
  playTurns(this.engine, async (_prompt, engine) => {
    await thinkLive(engine, thought);
    await runCell(engine, { code: "# comparer les parseurs\nprint(compare())", stdout: "second\n" });
    return answer;
  });
});

Given("un agent qui réfléchit {texte} en direct, nomme son étape {texte} puis répond {texte}", function (this: OctaveWorld, thought: string, title: string, answer: string) {
  playTurns(this.engine, async (_prompt, engine) => {
    await thinkLive(engine, thought, "main", title);
    await runCell(engine, { code: "compare()", gate: LAST_STEP });
    return answer;
  });
});

Given("un agent qui exécute ses cellules puis répond {texte}", function (this: OctaveWorld, answer: string) {
  const plan = cellPlan(this);
  playTurns(this.engine, async (_prompt, engine) => {
    for (const cell of plan) await runCell(engine, cell);
    return answer;
  });
});

Given("un agent qui avance par étapes puis répond {texte} :", function (this: OctaveWorld, answer: string, table: DataTable) {
  const rows = table.hashes();
  playTurns(this.engine, async (_prompt, engine) => {
    for (const [index, row] of rows.entries()) {
      nameStep(engine, row["étape"]!);
      await runCell(engine, { code: row["cellule"]!, ...(row["échec"] ? { error: failure(row["échec"]) } : {}), ...(row["image"] ? { images: row["image"].split(", ") } : {}), ...(index === rows.length - 1 ? { gate: LAST_STEP } : {}) });
    }
    return answer;
  });
});

Given("sa cellule longue {texte} qui affiche {texte}", function (this: OctaveWorld, code: string, stdout: string) {
  cellPlan(this).push({ code, stdout: `${stdout}\n`, gate: LONG_CELL });
});

Given("sa cellule {texte} qui affiche {texte}", function (this: OctaveWorld, code: string, stdout: string) {
  cellPlan(this).push({ code, stdout: `${stdout}\n` });
});

Given("sa cellule {texte} qui échoue sur {texte}", function (this: OctaveWorld, code: string, reason: string) {
  cellPlan(this).push({ code, error: failure(reason) });
});

Given("sa cellule {texte} dont la trace de fin est trop volumineuse pour le direct", function (this: OctaveWorld, code: string) {
  cellPlan(this).push({ code, error: failure("RecursionError: maximum recursion depth exceeded"), oversized: true });
});

Given("sa cellule {texte} dont la pile d'erreur compte des milliers d'étapes", function (this: OctaveWorld, code: string) {
  cellPlan(this).push({ code, error: failure("RecursionError: maximum recursion depth exceeded"), traceback: hugeTraceback(code) });
});

Given("sa cellule {texte} qui affiche des milliers de lignes, de {texte} à {texte}", function (this: OctaveWorld, code: string, start: string, end: string) {
  cellPlan(this).push({ code, stdout: `${start}\n${"controle ok\n".repeat(6000)}${end}\n` });
});

Given("un agent dont le premier tour échoue sur une longue raison, de {texte} à {texte}, puis qui répond {texte}", function (this: OctaveWorld, start: string, end: string, answer: string) {
  playTurns(this.engine, async (_prompt, engine) => {
    // Plus longue que l'extrait du journal : seule la raison du résultat est complète.
    if (engine.turns === 1) throw turnFailure(`${start} ${"Détail du refus du fournisseur. ".repeat(160)}${end}`);
    return answer;
  });
});

Given("ces cellules déjà exécutées dans la session :", async function (this: OctaveWorld, table: DataTable) {
  const workers = new Map<string, string>();
  this.engine.userMessage("Relis le module avec un worker");
  for (const { agent, cellule } of table.hashes() as { agent: string; cellule: string }[]) {
    if (agent === "hôte") { hostCell(this.engine); continue; }
    let agentId = agent === "session" ? "main" : workers.get(agent);
    if (!agentId) {
      agentId = `child:${workers.size + 1}`;
      admitWorker(this.engine, { id: agentId, name: agent, objective: `Relire pour la session` });
      workers.set(agent, agentId);
    }
    const cell = { code: `# ${cellule}\nprint(${JSON.stringify(cellule)})`, stdout: `${cellule}\n`, agentId };
    await runCell(this.engine, cell);
  }
  // Comme la vraie session : le tour attend la fin de ses workers avant sa réponse et sa clôture.
  for (const agentId of workers.values()) settleWorker(this.engine, agentId, { status: "done", durationMs: 800, resultStatus: null });
  this.engine.assistantMessage("Relu.");
  settleTurn(this.engine);
});

// Actions.

When("l'agent finit le texte en cours", function (this: OctaveWorld) {
  this.engine.open(LIVE_TEXT);
});

When("l'agent finit sa réflexion", function (this: OctaveWorld) {
  this.engine.open(LIVE_THINKING);
});

When("je déplie la réflexion du fil", async function (this: OctaveWorld) {
  await thoughts(this).unfoldFirst();
});

When("la cellule longue se termine", function (this: OctaveWorld) {
  this.engine.open(LONG_CELL);
});

Given("un agent qui enchaîne {int} étapes courtes, des réflexions et des textes puis répond {texte}", function (this: OctaveWorld, count: number, answer: string) {
  const pause = () => new Promise(resolve => setTimeout(resolve, 100));
  playTurns(this.engine, async (_prompt, engine) => {
    engine.open(LIVE_THINKING);
    for (let n = 1; n <= count; n++) {
      await pause();
      if (n % 5 === 0) await thinkLive(engine, `Je compare le résultat ${n}`);
      else if (n % 5 === 3) { writeLive(engine, `Je passe au point ${n}.`); await pause(); engine.assistantMessage(`Je passe au point ${n}.`); }
      else nameStep(engine, n % 5 === 4 ? "" : `Step ${n}`);
      engine.open(`courte ${n}`);
      await runCell(engine, { code: `compute(${n})`, gate: `courte ${n}` });
    }
    return answer;
  });
});

When("je surveille les lignes du fil", async function (this: OctaveWorld) {
  await details(this).watchRows();
});

Then("aucune ligne du fil n'a sauté ni ne s'est ouverte toute seule", async function (this: OctaveWorld) {
  const { jump, opened, frames } = await details(this).movements();
  expect(frames).toBeGreaterThan(20);
  expect(opened).toBe(0);
  // Une ligne mesure 38 pixels : la fin d'un glissement en parcourt quelques-uns.
  expect(jump).toBeLessThan(12);
});

When("l'agent finit sa dernière étape", function (this: OctaveWorld) {
  this.engine.open(LAST_STEP);
});

When(/^je (?:dé|re)plie la ligne « (.*) » du fil$/, async function (this: OctaveWorld, name: string) {
  await details(this).line(name).click();
});

Then(/^la ligne « (.*) » du fil porte (?:la miniature|les miniatures) « (.*) »$/, async function (this: OctaveWorld, line: string, names: string) {
  await images(this).expectOnLine(details(this).line(line), names.split(" », « "));
});

Then(/^la ligne « (.*) » du fil compte (\d+) autres? images?$/, async function (this: OctaveWorld, line: string, count: string) {
  await images(this).expectOthers(details(this).line(line), Number(count));
});

Then(/^la ligne « (.*) » du fil reste sur une ligne, son nom lisible à côté de sa miniature$/, async function (this: OctaveWorld, line: string) {
  await images(this).expectSideBySide(details(this).line(line));
});

Then(/^la cellule (\d+) du fil reste sur une ligne, son nom lisible à côté de sa miniature$/, async function (this: OctaveWorld, number: string) {
  await images(this).expectSideBySide(details(this).thread.cell(Number(number)));
});

Then(/^la cellule (\d+) du fil porte (?:la miniature|les miniatures) « (.*) »$/, async function (this: OctaveWorld, number: string, names: string) {
  await images(this).expectOnLine(details(this).thread.cell(Number(number)), names.split(" », « "));
});

Then(/^le détail de la cellule (\d+) du fil montre les miniatures « (.*) »$/, async function (this: OctaveWorld, number: string, names: string) {
  await images(this).expectIn(details(this).thread.cellBody(Number(number)), names.split(" », « "));
});

When("je replie la cellule {int} du fil", async function (this: OctaveWorld, number: number) { await details(this).thread.cell(number).click(); });

Then(/^les lignes « (.*) » et « (.*) » du fil ont la même hauteur$/, async function (this: OctaveWorld, first: string, second: string) {
  expect(await details(this).rowHeight(first)).toBe(await details(this).rowHeight(second));
});

When("je survole la miniature {texte}", async function (this: OctaveWorld, name: string) { await images(this).thumbnail(name).hover(); });

Then("une carte montre l'image {texte} en plus grand, entière dans la page", async function (this: OctaveWorld, name: string) {
  await images(this).expectCard(name);
});

When("j'agrandis la miniature {texte}", async function (this: OctaveWorld, name: string) { await images(this).thumbnail(name).click(); });

Then("l'image {texte} est affichée en grand", async function (this: OctaveWorld, name: string) { await images(this).expectEnlarged(name); });

When("je ferme l'image avec Échap", async function (this: OctaveWorld) { await images(this).closeWithEscape(); });

When("je déplie les groupes du fil", async function (this: OctaveWorld) {
  await details(this).unfoldGroups();
});

When("je déplie les cellules du fil", async function (this: OctaveWorld) {
  await details(this).unfoldAll();
});

When("je recharge la page du fil", async function (this: OctaveWorld) {
  await details(this).reload();
});

// Vérifications.

Then("le fil montre le texte en cours {texte}", async function (this: OctaveWorld, text: string) {
  await expect(details(this).streaming).toHaveText(text);
});

Then("le fil montre une réflexion en cours, repliée", async function (this: OctaveWorld) {
  const view = thoughts(this);
  await expect(view.heads).toHaveCount(1);
  await expect(view.heads).toHaveAccessibleName("Thinking running");
  await expect(view.heads).toHaveAttribute("aria-expanded", "false");
  await expect(view.bodies).toHaveCount(0);
  // L'en-tête remplace la ligne d'attente « Réflexion… ».
  await expect(this.app.thread.thinking).toHaveCount(0);
});

Then("le fil n'affiche pas le texte {texte}", async function (this: OctaveWorld, text: string) {
  await expect(this.app.thread.text(text)).toHaveCount(0);
});

Then("la réflexion du fil montre {texte}", async function (this: OctaveWorld, text: string) {
  await expect(thoughts(this).bodies).toContainText(text);
});

Then("la réflexion du fil est terminée et précède la cellule {int}", async function (this: OctaveWorld, number: number) {
  const steps = thoughts(this).steps;
  await expect(steps).toHaveCount(2);
  await expect(steps.nth(0)).toHaveAccessibleName(/^Thinking \d+ words?$/);
  await expect(steps.nth(1)).toHaveAccessibleName(new RegExp(`^Cell ${number}\\b`));
});

Then("le fil ne montre aucune réflexion", async function (this: OctaveWorld) {
  await expect(thoughts(this).heads).toHaveCount(0);
});

Then("le fil ne montre plus de texte en cours", async function (this: OctaveWorld) {
  await expect(details(this).streaming).toHaveCount(0);
});

Then("le fil montre une seule réponse complète, de {texte} à {texte}", async function (this: OctaveWorld, start: string, end: string) {
  const view = details(this), answer = view.answers.filter({ hasText: start });
  await expect(answer).toHaveCount(1);
  await expect(answer).toContainText(end);
  await expect(view.excerptNotices).toHaveCount(0);
});

Then("mon message {texte} s'écrit en {int} px", async function (this: OctaveWorld, text: string, size: number) {
  const message = this.app.thread.userMessage(text);
  await expect(message).toHaveCount(1);
  expect(await fontSize(message)).toBe(size);
});

Then("la réponse {texte} s'écrit en {int} px", async function (this: OctaveWorld, text: string, size: number) {
  const answer = this.app.thread.answer(text);
  await expect(answer).toHaveCount(1);
  expect(await fontSize(answer)).toBe(size);
});

Then("la zone de saisie s'écrit en {int} px", async function (this: OctaveWorld, size: number) {
  expect(await fontSize(this.app.composer.message)).toBe(size);
});

Then("le fil ne montre qu'une cellule", async function (this: OctaveWorld) {
  await expect(details(this).cellHeads).toHaveCount(1);
});

Then("les lignes de travail du fil sont, dans l'ordre :", async function (this: OctaveWorld, table: DataTable) {
  await expect(details(this).lines).toHaveText(table.raw().map(([line]) => new RegExp(`^${line!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`)));
});

Then(/^la ligne « (.*) » du fil est repliée$/, async function (this: OctaveWorld, name: string) {
  await expect(details(this).line(name)).toHaveAttribute("aria-expanded", "false");
});

Then("la cellule {int} du fil est repliée", async function (this: OctaveWorld, number: number) {
  await expect(this.app.thread.cell(number)).toHaveAttribute("aria-expanded", "false");
});

Then("la cellule {int} du fil est en cours", async function (this: OctaveWorld, number: number) {
  await expect(details(this).state(number)).toHaveText(/^running/);
});

Then("la cellule {int} du fil montre son code {texte}", async function (this: OctaveWorld, number: number, code: string) {
  await expect(details(this).code(number)).toHaveText(code);
});

Then("le code de la cellule {int} du fil montre {texte}, {texte}, {texte} et {texte} chacun dans sa couleur, lisible sur son fond",
  async function (this: OctaveWorld, number: number, a: string, b: string, c: string, d: string) {
    await expectColoredTokens(details(this).code(number), [a, b, c, d].map(text => details(this).codeToken(number, text)));
  });

Then("la cellule {int} du fil indique sa durée", async function (this: OctaveWorld, number: number) {
  await expect(details(this).state(number)).toHaveText(/^\d+(\.\d)? s$/);
});

Then("la cellule {int} du fil montre la sortie {texte} sur {texte}", async function (this: OctaveWorld, number: number, text: string, channel: string) {
  const view = details(this);
  await expect(view.channels(number)).toHaveText([channel]);
  await expect(view.output(number, channel)).toHaveText(text);
});

Then("la cellule {int} du fil montre le début {texte} et la fin {texte} sur {texte}, avec une marque entre les deux", async function (this: OctaveWorld, number: number, start: string, end: string, channel: string) {
  const text = (await details(this).output(number, channel).innerText()).trim();
  expect(text.startsWith(start), text.slice(0, 200)).toBe(true);
  expect(text.endsWith(end), text.slice(-200)).toBe(true);
  expect(text).toMatch(/\n\[\.\.\. \d+ UTF-16 code units not sent \.\.\.\]\n/);
});

Then("la cellule {int} du fil est en erreur", async function (this: OctaveWorld, number: number) {
  await expect(details(this).title(number)).toHaveText(/^Cell \d+ failed\b/);
  await expect(details(this).state(number)).toHaveText(/^error/);
});

Then("la cellule {int} du fil dit que sa sortie n'a pas été observée", async function (this: OctaveWorld, number: number) {
  const view = details(this);
  await expect(view.notice(number, /^Output unavailable/)).toBeVisible();
  await expect(view.output(number)).toHaveCount(0);
});

Then("la cellule {int} du fil dit que sa sortie était trop volumineuse pour le direct, sans en inventer", async function (this: OctaveWorld, number: number) {
  const view = details(this);
  await expect(view.notice(number, /^Output too large to stream \([\d,]+ bytes\)\. The engine did not send it\.$/)).toBeVisible();
  await expect(view.output(number)).toHaveCount(0);
  await expect(view.channels(number)).toHaveCount(0);
});

Then("le fil montre un seul échec, dont la raison va de {texte} à {texte}", async function (this: OctaveWorld, start: string, end: string) {
  const failures = details(this).failures;
  await expect(failures).toHaveCount(1);
  await expect(failures).toContainText(start);
  await expect(failures).toContainText(end);
});

Then("le panneau Cells liste, de la plus récente à la plus ancienne :", async function (this: OctaveWorld, table: DataTable) {
  await expect(new Addresses(this.app).cellLabels).toHaveText(table.raw().map(([title]) => title!));
});

When("je choisis tous les agents dans le panneau Cells", async function (this: OctaveWorld) {
  await new Addresses(this.app).cellAgent.selectOption({ label: "All agents" });
});

Given("une cellule Python qui attend mon passage en arrière-plan", function (this: OctaveWorld) {
  backgroundTurn(this.engine, LONG_CELL);
});

Given("une cellule Python qui montre l'image {texte} et attend mon passage en arrière-plan", function (this: OctaveWorld, image: string) {
  backgroundTurn(this.engine, LONG_CELL, image);
});

Then("le bouton Background apparaît après dix secondes dans le fil", async function (this: OctaveWorld) {
  await details(this).expectDelayedBackground();
});

When("je clique sur Background dans le détail de la cellule", async function (this: OctaveWorld) {
  await details(this).backgroundInDetail();
});

Then("la cellule {int} du fil continue en arrière-plan", async function (this: OctaveWorld, number: number) {
  await expect(details(this).state(number)).toContainText("background");
  await expect(details(this).backgroundButtons).toHaveCount(0);
});

When("je clique sur Background dans le fil", async function (this: OctaveWorld) {
  await details(this).backgroundInThread();
});

Given("son attente interrompue par un nouveau message", function (this: OctaveWorld) {
  cellPlan(this).push({ code: 'r = await repl.wait("cell-3")', waitInterrupted: true });
});

Then("la cellule {int} indique une attente interrompue sans erreur", async function (this: OctaveWorld, number: number) {
  const view = details(this);
  await expect(view.state(number)).toContainText("wait interrupted");
  await expect(view.title(number)).not.toContainText("failed");
  await view.unfold(number);
  await expect(view.notice(number, /A new message interrupted this wait/)).toBeVisible();
  await expect(view.channels(number)).toHaveCount(0);
});

Then("le détail explique que mon message a interrompu l'attente sans erreur", async function (this: OctaveWorld) {
  await details(this).expectInterruptedWait();
});
