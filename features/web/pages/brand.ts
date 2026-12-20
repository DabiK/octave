// Page object de la marque : logo d'Octave devant son nom (barre latérale, page d'accès, premier lancement) et icône de l'onglet.
// Le logo, dessiné avant le nom par la feuille de style, est décoratif : aucun rôle ne désigne la marque.
import type { Locator, Page } from "playwright";

/** Ce que montre un nom d'Octave : son texte, son logo, la couleur du logo, celle du texte et celle du fond. */
export interface BrandLook { text: string; logo: boolean; logoColor: string; textColor: string; background: string }

export class BrandView {
  readonly page: Page;

  constructor(page: Page) { this.page = page; }

  /** Nom d'Octave d'un endroit de la page. */
  at(place: "la barre latérale" | "la page d'accès" | "le premier lancement"): Locator {
    // Dans la barre latérale, un dossier, une session ou un agent peut aussi s'appeler « Octave » : la marque y garde sa classe.
    if (place === "la barre latérale") return this.page.getByRole("navigation", { name: "Sessions and agents" }).locator(".brand");
    // La page d'accès et le premier lancement occupent chacun seuls le contenu principal de la page, sans autre « Octave ».
    return this.page.getByRole("main").getByText("Octave", { exact: true });
  }

  /** Logo dessiné avant le nom : visible s'il a une taille et un masque d'image ; couleur du fond la plus proche. */
  static async look(brand: Locator): Promise<BrandLook> {
    return brand.evaluate(element => {
      const before = getComputedStyle(element, "::before");
      const mask = before.maskImage || before.getPropertyValue("-webkit-mask-image");
      let background = "rgba(0, 0, 0, 0)";
      for (let node: Element | null = element; node; node = node.parentElement) {
        const color = getComputedStyle(node).backgroundColor;
        if (!/rgba\(.*, 0\)$/.test(color) && color !== "transparent") { background = color; break; }
      }
      return { text: element.textContent ?? "", logo: before.content !== "none" && parseFloat(before.width) >= 16 && parseFloat(before.height) >= 16
        && /url\(/.test(mask) && before.display !== "none" && before.visibility !== "hidden",
        logoColor: before.backgroundColor, textColor: getComputedStyle(element).color, background };
    });
  }

  /** Vrai quand la page s'affiche en contraste forcé : le navigateur impose alors ses couleurs. */
  async forcedColors(): Promise<boolean> { return this.page.evaluate(() => matchMedia("(forced-colors: active)").matches); }

  /** Couleur que le système impose au texte en contraste forcé (CanvasText), lue sur un témoin posé puis retiré aussitôt. */
  async imposedTextColor(): Promise<string> {
    return this.page.evaluate(() => {
      const probe = document.createElement("span");
      probe.style.color = "CanvasText";
      document.body.append(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    });
  }

  /** Icône déclarée pour l'onglet, chargée comme le navigateur la chargerait : type, largeur et hauteur de l'image. */
  async tabIcon(): Promise<{ type: string; width: number; height: number }> {
    return this.page.evaluate(async () => {
      const link = document.querySelector<HTMLLinkElement>('link[rel~="icon"]');
      if (!link) return { type: "", width: 0, height: 0 };
      const image = new Image();
      image.src = link.href;
      try { await image.decode(); } catch { return { type: link.type, width: 0, height: 0 }; }
      return { type: link.type, width: image.naturalWidth, height: image.naturalHeight };
    });
  }
}
