// Étapes de la marque : logo d'Octave devant son nom et icône de l'onglet (features/web/marque.feature).
import { Then, When } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { BrandView } from "../pages/brand.ts";
import type { BrandLook } from "../pages/brand.ts";
import { luminance } from "../pages/settings-appearance.ts";
import type { OctaveWorld } from "../support/world.ts";

type Place = Parameters<BrandView["at"]>[0];

Then(/^(la barre latérale|la page d'accès|le premier lancement) montre le logo d'Octave devant son nom, (clair sur fond sombre|foncé sur fond clair)$/,
  async function (this: OctaveWorld, place: Place, contrast: string) {
    const brand = new BrandView(this.app.page).at(place);
    await expect(brand).toHaveText("Octave");
    const light = contrast.startsWith("clair");
    // Le logo prend la couleur du texte : il suit le thème dès que le texte change de teinte.
    await expect.poll(async () => {
      const look: BrandLook = await BrandView.look(brand);
      const logo = luminance(look.logoColor), ground = luminance(look.background);
      return look.logo && look.logoColor === look.textColor && (light ? logo > ground && ground < 0.5 : logo < ground && ground >= 0.5);
    }, { message: `logo ${contrast}` }).toBe(true);
  });

Then("l'onglet du navigateur montre l'icône d'Octave", async function (this: OctaveWorld) {
  const icon = await new BrandView(this.app.page).tabIcon();
  expect(icon.type).toBe("image/png");
  expect(icon.width).toBeGreaterThan(0);
  expect(icon.height).toBe(icon.width);
});

When("le système impose ses couleurs en contraste forcé", async function (this: OctaveWorld) {
  await this.app.page.emulateMedia({ forcedColors: "active" });
  await expect.poll(() => new BrandView(this.app.page).forcedColors(), { message: "contraste forcé" }).toBe(true);
});

// En contraste forcé, le navigateur peint les fonds de la couleur de la page : un logo peint par son fond y disparaîtrait.
// Le logo garde ici la couleur du texte du thème, pas celle que le système impose au texte : on vérifie qu'il se détache du fond.
Then(/^en contraste forcé, (la barre latérale|la page d'accès|le premier lancement) montre encore le logo d'Octave devant son nom, (clair sur fond sombre|foncé sur fond clair)$/,
  async function (this: OctaveWorld, place: Place, contrast: string) {
    const view = new BrandView(this.app.page);
    expect(await view.forcedColors()).toBe(true);
    const brand = view.at(place);
    await expect(brand).toHaveText("Octave");
    const light = contrast.startsWith("clair");
    await expect.poll(async () => {
      const look: BrandLook = await BrandView.look(brand);
      const logo = luminance(look.logoColor), text = luminance(look.textColor), ground = luminance(look.background);
      const apart = (value: number) => light ? value - ground > 0.5 && ground < 0.5 : ground - value > 0.5 && ground >= 0.5;
      return look.logo && apart(logo) && apart(text);
    }, { message: `logo ${contrast} en contraste forcé` }).toBe(true);
  });
