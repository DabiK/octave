// Page object du panneau d'un bot, à droite de sa conversation : mémoire, passages, objectifs, sessions, automatisations, activité, canaux, réglages.
import { expect } from "playwright/test";
import type { Locator, Page } from "playwright";
import { ModelPicker } from "./model-picker.ts";

export type BotTab = "Memory" | "Consolidation" | "Goals" | "Sessions" | "Automations" | "Activity" | "Channels" | "Settings";
const exact = true;

export class BotPanelPage {
  readonly page: Page;
  readonly root: Locator;
  readonly model: ModelPicker;

  constructor(page: Page) {
    this.page = page;
    this.root = page.getByRole("complementary", { name: "Bot panel" });
    this.model = new ModelPicker(page, "Model");
  }

  get obsoletePluginsTab(): Locator { return this.root.getByRole("button", { name: "Plugins", exact }); }
  tab(name: BotTab): Locator { return this.root.getByRole("navigation", { name: "Bot views" }).getByRole("button", { name: new RegExp(`^${name}`) }); }
  /** Les canaux se règlent depuis les réglages, sans onglet à eux. */
  async show(name: BotTab): Promise<void> {
    await this.tab(name === "Channels" ? "Settings" : name).click();
    if (name === "Channels") await this.button("Open channels").click();
    await this.checkShown(name);
  }
  async checkShown(name: BotTab): Promise<void> {
    await expect(this.tab(name === "Channels" ? "Settings" : name)).toHaveAttribute("aria-current", "page");
    if (name === "Channels" || name === "Settings") await expect(this.headline).toHaveText(name);
  }
  get close(): Locator { return this.root.getByRole("button", { name: "Close panel" }); }
  button(name: string | RegExp): Locator { return this.root.getByRole("button", typeof name === "string" ? { name, exact } : { name }); }
  /** Grand titre de la vue : ce qui compte, puis ce qu'il reste à faire. */
  get headline(): Locator { return this.root.getByRole("heading", { level: 2 }); }
  get alert(): Locator { return this.root.getByRole("alert"); }
  /** Fait défiler une liste par pages, jusqu'à la dernière. */
  async toTheEnd(more: string): Promise<void> {
    const button = this.button(more), rows = this.root.getByRole("listitem");
    await button.waitFor();
    while (await button.count()) {
      const before = await rows.count();
      await button.click();
      await expect.poll(() => rows.count()).toBeGreaterThan(before);
    }
  }

  // ---------------------------------------------------------------- Décisions
  get decisions(): Locator { return this.root.getByRole("region", { name: "Waiting for you" }); }
  /** Une décision, par son texte ou par ce qu'elle demande. */
  decision(text: string | RegExp): Locator { return this.decisions.getByRole("listitem").filter({ hasText: text }); }
  async allDecisions(): Promise<void> {
    const more = this.decisions.getByRole("button", { name: /more decision/ });
    if (await more.isVisible()) await more.click();
  }
  async decide(text: string, answer: string): Promise<void> {
    await this.allDecisions();
    await this.decisions.getByRole("group", { name: text, exact }).getByRole("button", { name: answer, exact }).click();
  }
  get settled(): Locator { return this.decisions.getByRole("status"); }

  // ---------------------------------------------------------------- Mémoire
  get search(): Locator { return this.root.getByRole("searchbox", { name: "Search its memory" }); }
  /** Bras de la carte qui porte un sujet, avec son nombre de souvenirs. */
  subject(name: string): Locator { return this.root.getByRole("group", { name: "Subjects" }).getByRole("button", { name: new RegExp(`^${name} ?\\d+$`) }); }
  choose(label: "Subject" | "Kind" | "State"): Locator { return this.root.getByRole("combobox", { name: label, exact }); }
  get facts(): Locator { return this.root.getByRole("listitem").filter({ has: this.page.locator(".fact-line") }); }
  fact(text: string): Locator { return this.facts.filter({ has: this.page.locator(".fact-text", { hasText: text }) }); }
  async openFact(text: string): Promise<void> {
    const line = this.fact(text).getByRole("button", { name: text });
    if (await line.getAttribute("aria-expanded") !== "true") await line.click();
  }
  /** Ligne de la fiche d'un souvenir : « From », « Came to mind », « Before », « Joined from ». */
  detail(text: string, label: string): Locator { return this.fact(text).locator("dt", { hasText: new RegExp(`^${label}$`) }).locator("xpath=following-sibling::dd[1]"); }
  factButton(text: string, name: string): Locator { return this.fact(text).getByRole("button", { name, exact }); }
  get mind(): Locator { return this.root.getByRole("region", { name: "Always in mind" }); }
  get room(): Locator { return this.mind.getByRole("img", { name: /tokens used$/ }); }
  form(name: string | RegExp): Locator { return this.root.getByRole("form", typeof name === "string" ? { name, exact } : { name }); }
  /** Texte d'un souvenir qu'on ajoute, tant qu'il n'est pas enregistré. */
  get newFact(): Locator { return this.root.getByRole("textbox", { name: /^What should .* remember/ }); }
  get correction(): Locator { return this.form("What is true now").getByRole("textbox", { name: "What is true now" }); }
  async confirm(name: string): Promise<void> { await this.root.getByRole("group", { name, exact }).getByRole("button", { name, exact }).click(); }
  confirmation(name: string): Locator { return this.root.getByRole("group", { name, exact }); }

  // ---------------------------------------------------------------- Passages
  get passes(): Locator { return this.root.getByRole("group", { name: "Passes, oldest first" }).getByRole("button"); }
  pass(name: string): Locator { return this.root.getByRole("group", { name: "Passes, oldest first" }).getByRole("button", { name: new RegExp(`^${name}`) }); }
  get changes(): Locator { return this.root.getByRole("region", { name: "What changed" }).getByRole("listitem"); }
  change(text: string): Locator { return this.changes.filter({ hasText: text }); }

  // ---------------------------------------------------------------- Objectifs, automatisations
  card(name: string): Locator { return this.root.getByRole("article", { name, exact }); }
  cardButton(name: string, button: string): Locator { return this.card(name).getByRole("button", { name: button, exact }); }
  async openCard(name: string): Promise<void> {
    const title = this.cardButton(name, name);
    if (await title.getAttribute("aria-expanded") !== "true") await title.click();
  }
  get secret(): Locator { return this.root.getByRole("region", { name: "Hook secret" }); }
  get newGoal(): Locator { return this.form("New goal").getByLabel("Goal", { exact: true }); }

  // ---------------------------------------------------------------- Sessions lancées
  /** Ligne d'une session lancée par le bot : son titre, son état, puis sa question, sa réponse ou ce qui l'a arrêtée. */
  session(title: string): Locator { return this.root.getByRole("list", { name: "Sessions", exact }).getByRole("listitem").filter({ hasText: title }); }
  async openSession(title: string): Promise<void> { await this.button(`Open: ${title}`).click(); }
  sessionStop(title: string): Locator { return this.button(`Stop: ${title}`); }

  // ---------------------------------------------------------------- Activité, réglages
  get notices(): Locator { return this.root.getByRole("list", { name: "Notifications" }).getByRole("listitem"); }
  notice(title: string): Locator { return this.notices.filter({ hasText: title }); }
  get flows(): Locator { return this.root.getByRole("list", { name: "In and out" }).getByRole("listitem"); }
  flow(text: string): Locator { return this.flows.filter({ hasText: text }); }
  field(label: string): Locator { return this.root.getByLabel(label, { exact }); }
  /** Heure ou nombre, gardé en quittant le champ : attend la réponse du service, qu'un rechargement couperait. */
  async set(label: string, value: string): Promise<void> {
    await this.field(label).fill(value);
    await this.keep(() => this.field(label).press("Enter"));
  }
  private async keep(leave: () => Promise<void>): Promise<void> {
    const kept = this.page.waitForResponse(response => response.url().endsWith("/api/bots") && !!response.request().postData()?.includes('"action":"update"'));
    await leave();
    await kept;
  }
  /** Passer à une autre application : le champ reçoit `blur` mais reste l'élément actif. Chromium piloté ne perd jamais le focus, l'événement est donc envoyé. */
  async setLeavingWindow(label: string, value: string): Promise<void> {
    await this.field(label).fill(value);
    await this.keep(() => this.field(label).dispatchEvent("blur"));
    await expect(this.field(label)).toBeFocused();
  }
  /** Comme `set`, quand le service retient sa réponse : attend seulement que la demande soit partie. */
  async send(label: string, value: string): Promise<void> {
    await this.field(label).fill(value);
    const asked = this.page.waitForRequest(request => request.url().endsWith("/api/bots") && !!request.postData()?.includes('"action":"update"'));
    await this.field(label).press("Enter");
    await asked;
  }
  /** Ouvre les réglages et y tape avant les effets que la page remet après l'affichage : l'horloge arrêtée les retient, quelle que soit la machine. */
  async setAtOnce(label: string, value: string): Promise<void> {
    await this.page.clock.install();
    await this.page.clock.pauseAt(Date.now() + 10_000);
    await this.tab("Settings").click();
    await this.field(label).fill(value);
    await expect(this.field(label)).toHaveValue(value);
    await this.page.clock.resume();
    await this.keep(() => this.field(label).press("Enter"));
  }
  switch(label: string): Locator { return this.root.getByRole("switch", { name: label, exact }); }
  /** Ce que les réglages disent des messageries reliées. */
  get messaging(): Locator { return this.root.locator(".row").filter({ hasText: "Messaging apps" }); }
  connection(name: string): Locator { return this.root.getByRole("list", { name: "Channels" }).locator("> li").filter({ hasText: name }); }
  connectionButton(app: string, name: string): Locator { return this.connection(app).getByRole("button", { name, exact }); }
  grant(app: string, name: string): Locator { return this.connection(app).getByRole("checkbox", { name }); }
  get qr(): Locator { return this.connection("WhatsApp").getByRole("img", { name: "WhatsApp (experimental) QR code" }); }
  get google(): Locator { return this.connection("Gmail").getByRole("link", { name: "Open Google" }); }
  get draft(): Locator { return this.connection("Gmail").getByRole("group", { name: "Proposed draft" }); }
  async fillOAuth(): Promise<void> {
    await this.field("Desktop client ID").fill("test-id");
    await this.field("Client secret").fill("test-secret");
  }
  destination(name: string): Locator { return this.root.getByRole("list", { name: "Destinations" }).getByRole("listitem").filter({ hasText: name }); }
}
