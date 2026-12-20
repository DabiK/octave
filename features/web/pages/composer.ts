// Page object de la zone de saisie : message, envoi ou réorientation, arrêt du tour, avis.
import type { Locator, Page } from "playwright";
import { expect } from "playwright/test";

export class ComposerPanel {
  readonly page: Page;
  /** Zone de saisie entière : message, barre et avis. */
  readonly area: Locator;
  readonly message: Locator;
  readonly sendButton: Locator;
  readonly steerButton: Locator;
  readonly stopButton: Locator;
  /** Commandes proposées quand la saisie commence par « / ». */
  readonly commandMenu: Locator;

  constructor(page: Page) {
    this.page = page;
    this.area = page.getByRole("region", { name: "Composer", exact: true });
    this.message = page.getByLabel("Message", { exact: true });
    this.sendButton = page.getByRole("button", { name: "Send", exact: true });
    this.steerButton = page.getByRole("button", { name: "Steer", exact: true });
    this.stopButton = page.getByRole("button", { name: "Stop turn", exact: true });
    this.commandMenu = this.area.getByRole("listbox", { name: "Commands", exact: true });
  }

  /** Noms des commandes proposées, dans l'ordre (« /compact »…), sans leur description. */
  get commandNames(): Locator { return this.commandMenu.getByRole("option").locator(".cmd-name"); }

  /** Écrit sans valider, comme une personne qui tape. */
  async type(text: string): Promise<void> {
    await this.message.fill(text);
  }

  /** Dans la liste des commandes : descend d'une ligne puis complète par Tab. */
  async completeNextCommand(): Promise<void> {
    await this.message.press("ArrowDown");
    await this.message.press("Tab");
  }

  /** Valide par Entrée la commande en surbrillance dans la liste. */
  async runProposedCommand(): Promise<void> { await this.message.press("Enter"); }

  /** Ferme la liste des commandes au clavier. */
  async closeCommands(): Promise<void> { await this.message.press("Escape"); }

  /** Bouton de l'avis d'une commande inconnue : envoie la saisie telle quelle. */
  get sendAsMessage(): Locator { return this.area.getByRole("button", { name: "Send as a message", exact: true }); }

  /** En direct et au repos, la saisie invite à écrire un message. */
  async waitLive(): Promise<void> {
    await expect(this.message).toHaveAttribute("placeholder", "Write a message");
  }

  /** Écrit puis valide par Entrée, comme un utilisateur au clavier. */
  async send(text: string): Promise<void> {
    await this.message.fill(text);
    await this.message.press("Enter");
  }

  /** Avis affiché au-dessus de la saisie (refus, réorientation revenue…). */
  notice(text: string | RegExp): Locator {
    return this.area.getByText(text);
  }

  /** Avis d'information de la zone de saisie. */
  status(text: string): Locator { return this.area.getByRole("status").filter({ hasText: text }); }

  /** Refus signalé par la zone de saisie. */
  alert(text: string): Locator { return this.area.getByRole("alert").filter({ hasText: text }); }
}
