// Étapes des widgets épinglés : onglets nommés, un widget affiché à la fois, taille suivant le contenu et réduction sans déformation.
import { Given, Then, When } from "@cucumber/cucumber";
import type { DataTable } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { WidgetView } from "../pages/widget.ts";
import { PinnedWidgetsPanel } from "../pages/pinned-widgets.ts";
import { PastSessionView } from "../pages/past-session.ts";
import { FakeEngine } from "../support/fake-engine.ts";
import { homeLauncher, resumedTrace } from "../support/home-launcher.ts";
import { blockHtml, closeWidget, pinWidget, restoreWidget, showWidget, textHtml } from "../support/widgets.ts";
import type { OctaveWorld } from "../support/world.ts";

const pinned = (world: OctaveWorld) => new PinnedWidgetsPanel(world.app.page);

/** Widget montré par la session passée d'un scénario, ensuite rouvert par la reprise. */
interface PastWidget { id: string; title: string; html: string; cellId: string; pinned: boolean }
const pastWidgets = new WeakMap<OctaveWorld, PastWidget>();
/** Widgets montrés dans la session vivante du scénario, par titre. */
const liveWidgets = new WeakMap<OctaveWorld, Map<string, string>>();

function showPastWidget(world: OctaveWorld, name: string, folder: string, title: string, text: string, answer: string, isPinned: boolean): void {
  const widget: PastWidget = { id: "w1-a1b2", title, html: `<p>${text}</p>`, cellId: "cellule-1", pinned: isPinned };
  pastWidgets.set(world, widget);
  homeLauncher(world).pastSession(folder, { message: name, cell: "print(3)", answer,
    widget: { id: widget.id, title: widget.title, html: widget.html } });
}

/** Taille affichée à un pixel près : l'échelle arrondit les bords. */
async function expectShown(world: OctaveWorld, selector: string, width: number, height: number): Promise<void> {
  const panel = pinned(world);
  await expect.poll(async () => {
    const size = await panel.shownSize(selector);
    if (Math.abs(size.width - width) > 1 || Math.abs(size.height - height) > 1) return `${size.width} × ${size.height}`;
    // Le bloc peut déjà avoir sa taille avant que le cadre ait signalé ses dimensions au panneau.
    return await panel.isWhole(selector) ? "ok" : "bloc rogné";
  }).toBe("ok");
}

function view(world: OctaveWorld, title: string): WidgetView {
  return new WidgetView(world.app.thread.widget(title).or(pinned(world).shownWidget(title)));
}

Given("l'agent qui a montré le widget {texte} avec un champ de texte", function (this: OctaveWorld, title: string) {
  showWidget(this.engine, title, "<input>");
});

When("je saisis {texte} dans le widget {texte}", async function (this: OctaveWorld, text: string, title: string) {
  await view(this, title).input.fill(text);
});

When("je mets le widget {texte} en plein écran", async function (this: OctaveWorld, title: string) {
  await view(this, title).expand.click();
});

Then("le widget {texte} occupe tout l'écran", async function (this: OctaveWorld, title: string) {
  await expect.poll(() => view(this, title).fillsScreen()).toBe(true);
  await expect(view(this, title).restore).toBeVisible();
});

When("je quitte le plein écran du widget {texte}", async function (this: OctaveWorld, title: string) {
  const widget = view(this, title);
  await widget.restore.click();
  await expect(widget.expand).toBeVisible();
});

Then("le widget {texte} contient la saisie {texte}", async function (this: OctaveWorld, title: string, text: string) {
  await expect(view(this, title).input).toHaveValue(text);
});

Given("l'agent qui a épinglé le widget {texte} d'un bloc de {int} pixels de large sur {int} de haut", function (this: OctaveWorld, title: string, width: number, height: number) {
  pinWidget(this.engine, title, blockHtml(width, height));
});

Given("l'agent qui a épinglé le widget {texte} d'un texte de {int} mots", function (this: OctaveWorld, title: string, words: number) {
  pinWidget(this.engine, title, textHtml(words));
});

Given("l'agent qui a épinglé les widgets :", function (this: OctaveWorld, table: DataTable) {
  for (const [title] of table.raw()) pinWidget(this.engine, title!, `<p>Contenu de ${title}</p>`);
});

When("l'agent épingle le widget {texte}", function (this: OctaveWorld, title: string) {
  pinWidget(this.engine, title, `<p>Contenu de ${title}</p>`);
});

When("l'agent épingle le widget {texte} et je choisis {texte} dès que le nouvel onglet apparaît", async function (this: OctaveWorld, title: string, name: string) {
  await pinned(this).chooseOnceAdded(name, title, () => pinWidget(this.engine, title, `<p>Contenu de ${title}</p>`));
});

When("l'agent épingle le widget {texte} et je choisis {texte} avant que toute la page soit redessinée", async function (this: OctaveWorld, title: string, name: string) {
  await pinned(this).chooseBeforeNextFrame(name, title, () => pinWidget(this.engine, title, `<p>Contenu de ${title}</p>`));
});

// Un widget nouvellement épinglé ouvre le panneau, y compris quand la page le reçoit en se connectant.
Then("le panneau des widgets épinglés est ouvert", async function (this: OctaveWorld) {
  const panel = pinned(this);
  await expect(panel.toggle).toHaveAttribute("aria-expanded", "true");
  await expect(panel.panel).toBeVisible();
});

Then("le panneau des widgets épinglés est fermé", async function (this: OctaveWorld) {
  const panel = pinned(this);
  await expect(panel.toggle).toHaveAttribute("aria-expanded", "false");
  await expect(panel.panel).toHaveCount(0);
});

Then("aucun widget n'est épinglé", async function (this: OctaveWorld) {
  await expect(pinned(this).toggle).toHaveCount(0);
});

When("je choisis le widget épinglé {texte}", async function (this: OctaveWorld, name: string) {
  await pinned(this).tab(name).click();
});

When(/^j'appuie sur la flèche (droite|gauche) du clavier, sur les onglets des widgets épinglés$/, async function (this: OctaveWorld, side: string) {
  await pinned(this).selectedTab.press(side === "droite" ? "ArrowRight" : "ArrowLeft");
});

When("je ramène le widget épinglé {texte} dans le fil", async function (this: OctaveWorld, name: string) {
  await pinned(this).shownWidget(name).getByRole("button", { name: "Return to thread" }).click();
});

When("je choisis le widget épinglé {texte} et le ramène dans le fil dès qu'il s'affiche", async function (this: OctaveWorld, name: string) {
  await pinned(this).returnOnceShown(name);
});

When("j'épingle le widget {texte} du fil", async function (this: OctaveWorld, title: string) {
  await this.app.thread.pinWidget(title);
});

When("je ferme le panneau des widgets épinglés", async function (this: OctaveWorld) {
  await pinned(this).toggle.click();
});

When(/^je tire le bord des widgets épinglés de (\d+) pixels vers la (droite|gauche)$/, async function (this: OctaveWorld, distance: string, side: string) {
  await pinned(this).drag(side === "gauche" ? -Number(distance) : Number(distance));
});

When(/^j'appuie (\d+) fois sur la flèche (droite|gauche) du clavier, sur le bord des widgets épinglés$/, async function (this: OctaveWorld, times: string, side: string) {
  await pinned(this).press(side === "gauche" ? "ArrowLeft" : "ArrowRight", Number(times));
});

When("je double-clique sur le bord des widgets épinglés", async function (this: OctaveWorld) {
  await pinned(this).handle.dblclick();
});

Then("les onglets des widgets épinglés sont, dans l'ordre :", async function (this: OctaveWorld, table: DataTable) {
  await expect(pinned(this).tabs).toHaveText(table.raw().map(([name]) => name!));
});

Then("le panneau des widgets épinglés montre seulement le widget {texte}", async function (this: OctaveWorld, name: string) {
  const panel = pinned(this);
  await expect(panel.tab(name)).toHaveAttribute("aria-selected", "true");
  await expect(panel.shown).toHaveCount(1);
  await expect(panel.shownWidget(name)).toBeVisible();
  await expect(panel.frame).toHaveCount(1);
});

Then("le fil montre le widget {texte}", async function (this: OctaveWorld, title: string) {
  await expect(this.app.thread.widget(title)).toBeVisible();
});

Then("l'onglet du widget épinglé {texte} a le focus", async function (this: OctaveWorld, name: string) {
  await expect(pinned(this).tab(name)).toBeFocused();
});

Then("l'onglet du widget épinglé {texte} est en vue", async function (this: OctaveWorld, name: string) {
  const panel = pinned(this);
  await expect.poll(() => panel.tabInView(name)).toBe(true);
});

Then("le widget épinglé montre son bloc en entier, à {int} pixels de large sur {int} de haut", async function (this: OctaveWorld, width: number, height: number) {
  await expectShown(this, "#bloc", width, height);
});

// À l'étroit, le widget cède la gouttière que réserve une barre de défilement classique ; une barre superposée n'en réserve pas.
Then("le widget épinglé montre son bloc en entier, à {int} pixels de large sur {int} de haut, moins la gouttière de défilement", async function (this: OctaveWorld, width: number, height: number) {
  const room = width - await pinned(this).gutter();
  await expectShown(this, "#bloc", room, room * height / width);
});

Then("le texte du widget épinglé, mis en page sur {int} pixels, s'affiche sur {int} pixels de large", async function (this: OctaveWorld, layout: number, width: number) {
  const panel = pinned(this);
  await expect.poll(async () => Math.round((await panel.layoutSize("#texte")).width)).toBe(layout);
  await expect.poll(async () => (await panel.shownSize("#texte")).width).toBe(width);
  expect(await panel.isWhole("#texte")).toBe(true);
});

Then("les widgets épinglés sont à {int} %", async function (this: OctaveWorld, percent: number) {
  await expect(pinned(this).handle).toHaveAttribute("aria-valuenow", String(percent));
});

Given("une session passée {texte} du dossier {texte}, qui a exécuté une cellule, montré dessous le widget {texte} affichant {texte}, puis répondu {texte}",
  function (this: OctaveWorld, name: string, folder: string, title: string, text: string, answer: string) {
    showPastWidget(this, name, folder, title, text, answer, false);
  });

Given("une session passée {texte} du dossier {texte}, qui a exécuté une cellule, montré dessous le widget {texte} épinglé affichant {texte}, puis répondu {texte}",
  function (this: OctaveWorld, name: string, folder: string, title: string, text: string, answer: string) {
    showPastWidget(this, name, folder, title, text, answer, true);
  });

Given("la session de la page reprend la session {texte} avec ce widget rouvert", async function (this: OctaveWorld, name: string) {
  const widget = pastWidgets.get(this);
  if (!widget) throw new Error("Aucun widget montré par la session passée de ce scénario.");
  const from = homeLauncher(this).pastId(name);
  await this.engine.close();
  this.engine = new FakeEngine({ resumedFrom: from });
  this.engine.trace(resumedTrace({ from, turns: 1, messages: 2, restored: 0, widgets: 1 }));
  restoreWidget(this.engine, widget);
});

Given("la session de la page reprend la session {texte} sans rouvrir ce widget", async function (this: OctaveWorld, name: string) {
  const from = homeLauncher(this).pastId(name);
  await this.engine.close();
  this.engine = new FakeEngine({ resumedFrom: from });
  this.engine.trace(resumedTrace({ from, turns: 1, messages: 2, restored: 0 }));
});

Then("le fil d'avant la reprise montre le widget {texte} sous la cellule {int}", async function (this: OctaveWorld, title: string, number: number) {
  const thread = this.app.thread;
  await expect(thread.earlierWidget(title)).toBeVisible();
  await expect(thread.earlierWidget(title).locator("iframe")).toHaveCount(1);
  await expect.poll(() => thread.earlierWidgetUnderCell(title, number)).toBe(true);
});

Then("le widget {texte} d'avant la reprise affiche {texte}", async function (this: OctaveWorld, title: string, text: string) {
  await expect(this.app.thread.earlierWidgetText(title, text)).toBeVisible();
});

Then("le fil après la reprise ne montre pas d'autre widget {texte}", async function (this: OctaveWorld, title: string) {
  await expect(this.app.thread.earlierWidget(title)).toHaveCount(1);
  await expect(this.app.thread.widget(title)).toHaveCount(1);
});

Then("le bouton des widgets épinglés dit {texte}", async function (this: OctaveWorld, text: string) {
  await expect(pinned(this).toggle).toHaveText(text);
});

Then("le widget épinglé {texte} affiche {texte}", async function (this: OctaveWorld, title: string, text: string) {
  await expect(pinned(this).shownText(title, text)).toBeVisible();
});

Then("le repère inerte du widget {texte} dit {texte}", async function (this: OctaveWorld, title: string, text: string) {
  const marker = this.app.thread.markers(title);
  await expect(marker).toHaveCount(1);
  await expect(marker).toBeVisible();
  await expect(marker).toContainText(text);
  await expect(this.app.thread.widget(title)).toHaveCount(0);
});

Then("le fil d'avant la reprise montre le widget {texte} épinglé à droite du fil", async function (this: OctaveWorld, title: string) {
  await expect(this.app.thread.earlierPinnedWidget(title)).toBeVisible();
});

Given("l'agent qui a montré le widget {texte} affichant {texte}", function (this: OctaveWorld, title: string, text: string) {
  const widget = showWidget(this.engine, title, `<p>${text}</p>`);
  const ids = liveWidgets.get(this) ?? new Map<string, string>();
  ids.set(title, widget.id);
  liveWidgets.set(this, ids);
});

When("l'agent ferme le widget {texte}", function (this: OctaveWorld, title: string) {
  const past = pastWidgets.get(this);
  const id = past?.title === title ? past.id : liveWidgets.get(this)?.get(title);
  if (!id) throw new Error(`Aucun widget « ${title} » montré par le scénario.`);
  closeWidget(this.engine, id);
});

Then("le fil d'avant la reprise montre le repère inerte du widget {texte} sous la cellule {int}", async function (this: OctaveWorld, title: string, number: number) {
  const thread = this.app.thread;
  await expect(thread.earlierMarker(title)).toBeVisible();
  await expect.poll(() => thread.earlierMarkerUnderCell(title, number)).toBe(true);
});

Then("le fil ne montre qu'une fois le repère inerte du widget {texte}", async function (this: OctaveWorld, title: string) {
  await expect(this.app.thread.markers(title)).toHaveCount(1);
});

Then("la session passée {texte} montre le repère inerte du widget {texte} disant {texte}", async function (this: OctaveWorld, title: string, widgetTitle: string, text: string) {
  const past = new PastSessionView(this.app.page);
  await expect(past.title).toHaveText(title);
  const marker = past.marker(widgetTitle);
  await expect(marker).toBeVisible();
  await expect(marker).toContainText(text);
});
