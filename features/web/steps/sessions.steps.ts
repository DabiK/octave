import { AgentsView } from "../pages/agents.ts";
// Étapes de la liste « Sessions » de la barre latérale et de la relecture d'une session passée (features/web/sessions.feature).
import { basename } from "node:path";
import { Given, Then, When } from "@cucumber/cucumber";
import type { DataTable } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { PastSessionView } from "../pages/past-session.ts";
import { SessionList } from "../pages/session-list.ts";
import { FakeEngine } from "../support/fake-engine.ts";
import { PAGE_FOLDER, homeLauncher, resumedTrace, settledTurn } from "../support/home-launcher.ts";
import { admitWorker, settleWorker } from "../support/workers.ts";
import type { OctaveWorld } from "../support/world.ts";

const list = (world: OctaveWorld) => new SessionList(world.app.sidebar);
const past = (world: OctaveWorld) => new PastSessionView(world.app.page);
/** Nom affiché d'un dossier des tableaux : « dossier de la page » est celui du moteur de la page. */
const folderName = (world: OctaveWorld, name: string) => name === PAGE_FOLDER ? basename(world.engine.log.identity.cwd) : name;

Given("une session passée {texte} du dossier {texte}, qui a répondu {texte}", function (this: OctaveWorld, message: string, folder: string, answer: string) {
  homeLauncher(this).pastSession(folder, { message, answer });
});

Given("une session passée {texte} du dossier {texte}, arrêtée pendant une cellule et pendant le worker {texte}",
  function (this: OctaveWorld, message: string, folder: string, worker: string) {
    homeLauncher(this).pastSession(folder, { message, stoppedDuring: { worker } });
  });

Given("le journal de {texte} qui ne répond pas encore", function (this: OctaveWorld, message: string) {
  const launcher = homeLauncher(this);
  launcher.hold(launcher.pastId(message));
});

When("le journal de {texte} répond", function (this: OctaveWorld, message: string) {
  const launcher = homeLauncher(this);
  launcher.release(launcher.pastId(message));
});

Given("la session de la page reprend la session {texte}, avec {int} variables Python restaurées", async function (this: OctaveWorld, message: string, restored: number) {
  const from = homeLauncher(this).pastId(message);
  const cwd = this.engine.log.identity.cwd;
  await this.engine.close();
  this.engine = new FakeEngine({ resumedFrom: from, cwd });
  this.engine.trace(resumedTrace({ from, turns: 1, messages: 2, restored }));
});

Given("une session passée {texte} du dossier {texte}, qui a exécuté la cellule {texte} puis répondu {texte}",
  function (this: OctaveWorld, message: string, folder: string, cell: string, answer: string) {
    homeLauncher(this).pastSession(folder, { message, cell, answer });
  });

Given("une reprise de la session {texte} du dossier {texte}, fermée avant tout message", function (this: OctaveWorld, origin: string, folder: string) {
  const launcher = homeLauncher(this);
  launcher.pastSession(folder, { resumed: { from: launcher.pastId(origin), turns: 1, messages: 2, restored: 1 } });
});

/** Moteur de la page relancé comme par `--resume` de `from` : un nouveau journal, ouvert sur le bilan de la reprise. */
async function resumePage(world: OctaveWorld, from: string): Promise<void> {
  const cwd = world.engine.log.identity.cwd;
  await world.engine.close();
  world.engine = new FakeEngine({ resumedFrom: from, cwd });
  world.engine.trace(resumedTrace({ from, turns: 1, messages: 2, restored: 0 }));
}

Given("la session de la page reprend une session dont le journal a disparu", async function (this: OctaveWorld) {
  homeLauncher(this);
  await resumePage(this, crypto.randomUUID());
});

Given("la session de la page reprend une session, sans lanceur", async function (this: OctaveWorld) {
  this.withoutLauncher = true;
  await resumePage(this, crypto.randomUUID());
});

Given("une reprise passée de la session {texte} du dossier {texte}, où j'ai demandé {texte} et l'agent a répondu {texte}",
  function (this: OctaveWorld, origin: string, folder: string, message: string, answer: string) {
    const launcher = homeLauncher(this);
    launcher.pastSession(folder, { message, answer, resumed: { from: launcher.pastId(origin), turns: 1, messages: 2, restored: 1 } });
  });

Given("la session de la page {texte}", function (this: OctaveWorld, title: string) {
  homeLauncher(this);
  settledTurn(this.engine, title);
});

Given("la session de la page {texte}, où le worker {texte} a lancé le worker {texte}", function (this: OctaveWorld, title: string, first: string, second: string) {
  homeLauncher(this);
  settledTurn(this.engine, title, () => {
    admitWorker(this.engine, { id: "child:1", name: first, depth: 1 });
    admitWorker(this.engine, { id: "child:2", name: second, parent: "child:1", depth: 2 });
    settleWorker(this.engine, "child:2", { status: "done" });
    settleWorker(this.engine, "child:1", { status: "done" });
  });
});

// Colonnes : session (vide : sans message), dossier, début (AAAA-MM-JJ), état (passée ou ouverte), réponse (journal relu à l'ouverture).
Given("ces sessions connues du lanceur :", function (this: OctaveWorld, table: DataTable) {
  const launcher = homeLauncher(this);
  for (const row of table.hashes()) {
    const title = row.session || undefined;
    launcher.list({ ...(title ? { title } : {}), folder: row.dossier!, startedAt: `${row.début}T10:00:00.000Z`, live: row.état === "ouverte" },
      row.réponse ? { message: title, answer: row.réponse } : undefined);
  }
});

Given("une session {texte} ouverte dans le dossier {texte}", function (this: OctaveWorld, title: string, folder: string) {
  const launcher = homeLauncher(this);
  const engine = new FakeEngine({ cwd: launcher.path(folder) });
  settledTurn(engine, title);
  launcher.serve("m1", engine, { title, folder });
});

When("un terminal ouvre la session {texte} dans le dossier {texte}", function (this: OctaveWorld, title: string, folder: string) {
  homeLauncher(this).list({ title, folder, startedAt: new Date().toISOString(), live: true, status: "active" });
});

When("un tour commence dans la session {texte} du terminal", function (this: OctaveWorld, title: string) {
  homeLauncher(this).elsewhere(title).running = true;
});

When("le tour de la session {texte} du terminal finit", function (this: OctaveWorld, title: string) {
  homeLauncher(this).elsewhere(title).running = false;
});

When("je ferme la session {texte} depuis son menu", async function (this: OctaveWorld, title: string) {
  await list(this).chooseSessionOption(title, "Close session", "button");
});

Then("la barre latérale dit pourquoi la session reste ouverte", async function (this: OctaveWorld) {
  await expect(list(this).failure).toHaveText("This session is running a turn. Open it and stop the turn first.");
});

Then("la session {texte} n'est plus ouverte", async function (this: OctaveWorld, title: string) {
  await expect(list(this).sessionState(title)).toHaveText("just now");
  await expect(list(this).failure).toHaveCount(0);
});

Given("les journaux des sessions ouvertes sont listés par le lanceur", function (this: OctaveWorld) {
  const launcher = homeLauncher(this);
  for (const engine of new Set([this.engine, ...this.engines.values()])) launcher.track(engine);
});

Given("la session {texte} retient sa prochaine réponse", function (this: OctaveWorld, title: string) {
  const engine = this.engines.get(homeLauncher(this).servedId(title))!;
  engine.turn = async (message, turn) => { await turn.wait("réponse"); return `Réponse à ${message}`; };
});

Given("{int} sessions plus récentes dans le dossier {texte}", function (this: OctaveWorld, count: number, folder: string) {
  const launcher = homeLauncher(this);
  for (let index = 1; index <= count; index++)
    launcher.list({ title: `Note ${index}`, folder, startedAt: `2026-11-${String(index).padStart(2, "0")}T10:00:00.000Z` });
});

Given("le dossier {texte}, ouvert le {word} sans session", function (this: OctaveWorld, folder: string, date: string) {
  homeLauncher(this).folder(folder, `${date}T10:00:00.000Z`);
});

When("je déplie le dossier {texte} dans la liste des sessions", async function (this: OctaveWorld, folder: string) {
  const toggle = list(this).folderToggle(folder);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
});

When("je sélectionne les sessions {texte} dans la barre latérale", async function (this: OctaveWorld, titles: string) {
  await list(this).selectSessions(titles.split(", "));
});

When("je choisis {texte} sur la session {texte} par un clic droit", async function (this: OctaveWorld, action: string, title: string) {
  await list(this).chooseSessionOption(title, action);
});

When("je choisis {texte} sur la session {texte} par le menu clavier", async function (this: OctaveWorld, action: string, title: string) {
  await list(this).chooseSessionOption(title, action, "keyboard");
});

Then("la barre latérale indique {int} sessions sélectionnées", async function (this: OctaveWorld, count: number) {
  await expect(list(this).selectionCount(count)).toBeVisible();
});

When("je restaure les sessions sélectionnées", async function (this: OctaveWorld) {
  await list(this).restoreSelection.click();
});

When("je demande la suppression des sessions sélectionnées", async function (this: OctaveWorld) {
  await list(this).deleteSelection.click();
  await expect(list(this).confirmDeletion).toBeVisible();
});

When("j'annule la suppression des sessions sélectionnées", async function (this: OctaveWorld) {
  await list(this).cancelDeletion.click();
  await expect(list(this).confirmDeletion).toBeHidden();
});

When("je confirme la mise à la corbeille des sessions sélectionnées", async function (this: OctaveWorld) {
  await list(this).confirmDeletion.click();
});

Then("le nom de session en cours de saisie est {texte}", async function (this: OctaveWorld, name: string) {
  await expect(list(this).nameInput).toHaveValue(name);
});

When("je valide le nom de la session de la page sans réponse immédiate du lanceur", async function (this: OctaveWorld) {
  homeLauncher(this).hold(this.engine.log.identity.sessionId);
  await list(this).nameInput.press("Enter");
});

Then("le champ du nom reste désactivé pendant l’enregistrement", async function (this: OctaveWorld) {
  await expect(list(this).nameInput).toBeDisabled();
});

When("le lanceur confirme le renommage de la session de la page", function (this: OctaveWorld) {
  homeLauncher(this).release(this.engine.log.identity.sessionId);
});

Then("le clavier revient au bouton de recherche des sessions", async function (this: OctaveWorld) {
  await expect(list(this).searchButton).toBeFocused();
});

Then("les filtres des sessions ne prennent pas de place sous le titre", async function (this: OctaveWorld) {
  await list(this).expectCompactHeader();
});

When("je choisis {texte} par clic droit sur le titre des sessions", async function (this: OctaveWorld, name: string) {
  await list(this).chooseListOption(name, "right-click");
});

When("je choisis {texte} dans les options des sessions", async function (this: OctaveWorld, name: string) {
  await list(this).chooseListOption(name);
});

When("j'affiche les sessions archivées dans la barre latérale", async function (this: OctaveWorld) {
  await list(this).showView("Archived");
});

When("j'affiche les sessions non archivées dans la barre latérale", async function (this: OctaveWorld) {
  await list(this).showView("Sessions");
});

When("j'affiche la corbeille dans la barre latérale", async function (this: OctaveWorld) {
  await list(this).showView("Trash");
});

Then("la liste des sessions contient exactement {texte}", async function (this: OctaveWorld, titles: string) {
  await list(this).expectSessions(titles.split(", "));
});

Then("la liste des sessions ne montre plus aucune session", async function (this: OctaveWorld) {
  await expect(list(this).sessionTitles()).toHaveCount(0);
});

When("je saisis {texte} comme nom de la session {texte} sans valider", async function (this: OctaveWorld, name: string, title: string) {
  await list(this).editName(title, name);
});

When("je renomme la session {texte} en {texte} dans la liste des sessions", async function (this: OctaveWorld, title: string, name: string) {
  await list(this).rename(title, name);
});

When("j'ouvre la session {texte} dans la liste des sessions", async function (this: OctaveWorld, title: string) {
  await list(this).sessionButton(title).click();
});

When("je consulte les agents de la session passée", async function (this: OctaveWorld) {
  await new AgentsView(this.app).pastAgents.click();
});

When("je consulte le worker archivé {texte}", async function (this: OctaveWorld, name: string) {
  await new AgentsView(this.app).row(name).click();
});

When("je cherche {texte} dans la liste des sessions", async function (this: OctaveWorld, query: string) {
  await list(this).searchFor(query);
});

When("je vide la recherche de la liste des sessions", async function (this: OctaveWorld) {
  await list(this).search.press("Escape");
  await expect(list(this).search).toHaveValue("");
});

Then("la liste des sessions range les dossiers dans cet ordre :", async function (this: OctaveWorld, table: DataTable) {
  await expect(list(this).folderNames).toHaveText(table.raw().map(([name]) => folderName(this, name!)));
});

/** Seuls les dossiers `open` sont dépliés ; les autres restent repliés. */
async function onlyUnfolded(world: OctaveWorld, open: string[]): Promise<void> {
  const sessions = list(world);
  await expect(sessions.folderNames).not.toHaveCount(0);
  for (const name of await sessions.folderNames.allTextContents())
    await expect(sessions.folderToggle(name)).toHaveAttribute("aria-expanded", String(open.includes(name)));
}

Then("la liste des sessions ne déplie que le dossier de la page, avec {texte} puis {texte}", async function (this: OctaveWorld, first: string, second: string) {
  await onlyUnfolded(this, [folderName(this, PAGE_FOLDER)]);
  await expect(list(this).sessionTitles()).toHaveText([first, second]);
});

Then("la liste des sessions ne déplie que le dossier de la page et le dossier {texte}", async function (this: OctaveWorld, folder: string) {
  await onlyUnfolded(this, [folderName(this, PAGE_FOLDER), folder]);
});

Then("la liste des sessions montre déplié le dossier {texte}, avec {texte} puis {texte}", async function (this: OctaveWorld, folder: string, first: string, second: string) {
  await expect(list(this).folderToggle(folder)).toHaveAttribute("aria-expanded", "true");
  await expect(list(this).sessionTitles(folder)).toHaveText([first, second]);
});

Then("la liste des sessions montre déplié le dossier {texte}, avec {texte}", async function (this: OctaveWorld, folder: string, notice: string) {
  await expect(list(this).folderToggle(folder)).toHaveAttribute("aria-expanded", "true");
  await expect(list(this).sessionTitles(folder)).toHaveCount(0);
  await expect(list(this).folder(folder)).toContainText(notice);
});

Then("la liste des sessions montre dans le dossier de la page :", async function (this: OctaveWorld, table: DataTable) {
  await expect(list(this).sessionTitles(folderName(this, PAGE_FOLDER))).toHaveText(table.raw().map(([title]) => title!));
});

Then("la liste des sessions montre dans le dossier {texte} :", async function (this: OctaveWorld, folder: string, table: DataTable) {
  await expect(list(this).sessionTitles(folder)).toHaveText(table.raw().map(([title]) => title!));
});

Then("la liste des sessions ne montre que {texte}", async function (this: OctaveWorld, titles: string) {
  await expect(list(this).sessionTitles()).toHaveText(titles.split(", "));
});

Then("la liste des sessions montre {int} sessions dans le dossier {texte}, sans {texte}", async function (this: OctaveWorld, count: number, folder: string, title: string) {
  await expect(list(this).sessionTitles(folder)).toHaveCount(count);
  await expect(list(this).session(title)).toHaveCount(0);
});

Then("la liste des sessions montre {int} sessions dans le dossier {texte}, dont {texte}", async function (this: OctaveWorld, count: number, folder: string, title: string) {
  await expect(list(this).sessionTitles(folder)).toHaveCount(count);
  await expect(list(this).sessionIn(folder, title)).toHaveCount(1);
});

Then("la liste des sessions ne contient pas le worker {texte}", async function (this: OctaveWorld, name: string) {
  await expect(this.app.sidebar.root).not.toContainText(name);
});

Then("aucun panneau de session n'est ouvert", async function (this: OctaveWorld) {
  await expect(this.app.sessionPanel).toBeHidden();
});

Then("la ligne de session {texte} affiche un rond de statut sans chevron", async function (this: OctaveWorld, title: string) {
  await expect(list(this).sessionStatusDot(title)).toBeVisible();
  await expect(list(this).sessionDisclosure(title)).toHaveCount(0);
});

Then("la liste des sessions marque la session {texte} {texte}", async function (this: OctaveWorld, title: string, state: string) {
  await expect(list(this).sessionState(title)).toHaveText(state);
});

Then("la session passée {texte} montre le message {texte} et la réponse {texte}", async function (this: OctaveWorld, title: string, message: string, answer: string) {
  await expect(past(this).title).toHaveText(title);
  await expect(past(this).userMessage(message)).toHaveCount(1);
  await expect(past(this).answer(answer)).toHaveCount(1);
});

Then("la session passée {texte} montre la réponse {texte}", async function (this: OctaveWorld, title: string, answer: string) {
  await expect(past(this).title).toHaveText(title);
  await expect(past(this).answer(answer)).toHaveCount(1);
});

Then("la session passée {texte} s'ouvre sur son worker {texte}", async function (this: OctaveWorld, title: string, worker: string) {
  await expect(past(this).title).toHaveText(title);
  const agents = new AgentsView(this.app);
  await expect(agents.title).toHaveText(worker);
  await expect(agents.workerThread).toBeVisible();
  await expect(agents.readOnly).toBeVisible();
});

Given("la session passée {texte} a une sauvegarde complète", function (this: OctaveWorld, message: string) {
  const launcher = homeLauncher(this);
  launcher.saved = launcher.pastId(message);
});

When("la session affichée s'arrête après sa sauvegarde", async function (this: OctaveWorld) {
  const launcher = homeLauncher(this);
  launcher.track(this.engine);
  launcher.saved = this.engine.log.identity.sessionId;
  await this.engine.stop();
});

Given("le modèle de la session reprise est inaccessible", function (this: OctaveWorld) {
  homeLauncher(this).denyResumedModel = true;
});

Then("le journal signale que le message n'est pas parti", async function (this: OctaveWorld) {
  await expect(past(this).failure).toContainText("No message was sent");
});

Given("le lanceur refuse la reprise car le fil a changé", function (this: OctaveWorld) {
  homeLauncher(this).refuseContinuation = true;
});

When("je prépare le brouillon {texte} dans le journal", async function (this: OctaveWorld, message: string) {
  await past(this).draft.fill(message);
});

When("la réponse du lanceur se perd après le démarrage du moteur", async function (this: OctaveWorld) {
  await past(this).loseStartResponse();
});

Then("le journal signale la coupure de la reprise", async function (this: OctaveWorld) {
  await expect(past(this).failure).toBeVisible();
});

When("une deuxième fenêtre reprend le même journal et envoie {texte}", async function (this: OctaveWorld, text: string) {
  const other = await past(this).secondWindow();
  await other.past.draft.fill(text);
  await other.past.send.click();
  await expect(other.app.thread.answer(`Réponse à ${text}`)).toBeVisible();
});

When("j'envoie le brouillon depuis le journal", async function (this: OctaveWorld) {
  await past(this).draft.press("Enter");
});

Then("le journal conserve le brouillon {texte} sans le publier", async function (this: OctaveWorld, message: string) {
  await expect(past(this).draft).toHaveValue(message);
  await expect(past(this).userMessage(message)).toHaveCount(0);
});

Then("le journal signale que le fil a changé", async function (this: OctaveWorld) {
  await expect(past(this).failure).toContainText("This thread changed");
});

Then("la session passée propose un brouillon sans envoi et le bouton {texte}", async function (this: OctaveWorld, button: string) {
  await expect(past(this).notice).toBeVisible();
  await expect(past(this).root.getByRole("button", { name: button, exact: true })).toBeEnabled();
  await expect(past(this).draft).toBeEditable();
  await expect(past(this).send).toBeDisabled();
});

Then("la session passée montre la cellule {int} {texte} et la délégation à {texte}", async function (this: OctaveWorld, number: number, state: string, worker: string) {
  await expect(past(this).cellState(number)).toHaveText(new RegExp(`^${state}( · |$)`));
  await expect(past(this).delegation(worker)).toBeVisible();
});

Then("rien n'est plus affiché en cours dans la session passée", async function (this: OctaveWorld) {
  await expect(past(this).notice).toBeVisible();
  await expect(past(this).running).toHaveCount(0);
  await expect(new AgentsView(this.app).capsule).toBeHidden();
});

Then("le fil montre, avant la reprise, le message {texte} et la réponse {texte}", async function (this: OctaveWorld, message: string, answer: string) {
  await expect(this.app.thread.earlierMessage(message)).toHaveCount(1);
  await expect(this.app.thread.earlierAnswer(answer)).toHaveCount(1);
});

When("je déplie la cellule {int} d'avant la reprise", async function (this: OctaveWorld, number: number) {
  await this.app.thread.earlierCell(number).click();
});

Then("la cellule {int} d'avant la reprise montre son code {texte}, sans lien vers Cellules", async function (this: OctaveWorld, number: number, code: string) {
  const body = this.app.thread.earlierCellBody(number);
  await expect(body).toContainText(code);
  await expect(this.app.thread.earlierCellLink(number)).toHaveCount(0);
});

Then("le fil dit {texte}", async function (this: OctaveWorld, text: string) {
  await expect(this.app.thread.note(text)).toBeVisible();
});

Then("le fil ne montre rien d'avant la reprise", async function (this: OctaveWorld) {
  await expect(this.app.thread.entries.first()).toBeVisible();
  await expect(this.app.thread.earlier).toHaveCount(0);
  await expect(this.app.thread.note("Loading thread before resuming…")).toHaveCount(0);
});

Then("le fil montre, dans cet ordre :", async function (this: OctaveWorld, table: DataTable) {
  await expect(this.app.thread.entries).toContainText(table.raw().map(([text]) => text!));
});

Then("la session passée {texte} montre, dans cet ordre :", async function (this: OctaveWorld, title: string, table: DataTable) {
  await expect(past(this).title).toHaveText(title);
  await expect(past(this).entries).toContainText(table.raw().map(([text]) => text!));
});

Then("la session s'intitule {texte}", async function (this: OctaveWorld, title: string) {
  await expect(this.app.title).toHaveText(title);
});

When("je repère la barre des conversations", async function (this: OctaveWorld) {
  await list(this).markSidebar();
});

Then("la barre des conversations reste en place avec la recherche {texte}", async function (this: OctaveWorld, query: string) {
  await expect(list(this).root).toHaveAttribute("data-original-sidebar", "true", { timeout: 1000 });
  await expect(list(this).search).toHaveValue(query);
});

Given("un journal vide dans le dossier {texte}", function (this: OctaveWorld, folder: string) {
  homeLauncher(this).pastSession(folder, {});
});

Then("la session passée est en lecture seule sans possibilité de reprise", async function (this: OctaveWorld) {
  await expect(past(this).notice).toBeVisible();
  await expect(past(this).resumeButton).toHaveCount(0);
  await expect(past(this).root).toContainText("No saved session to resume.");
});

Given("le reçu du message {texte} avant la première sauvegarde", async function (this: OctaveWorld, message: string) {
  await homeLauncher(this).accept(message);
});
