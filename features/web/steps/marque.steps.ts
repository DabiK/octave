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

// En contraste forcé, le navigateur peint les fonds de la couleur de la page et impose sa couleur au texte : le logo, peint
// par son fond, doit prendre cette couleur imposée, ni celle du fond (il disparaîtrait), ni celle du texte du thème.
Then(/^en contraste forcé, (la barre latérale|la page d'accès|le premier lancement) montre le logo d'Octave devant son nom dans la couleur imposée au texte, (clair sur fond sombre|foncé sur fond clair)$/,
  async function (this: OctaveWorld, place: Place, contrast: string) {
    const view = new BrandView(this.app.page);
    expect(await view.forcedColors()).toBe(true);
    const imposed = await view.imposedTextColor();
    const brand = view.at(place);
    await expect(brand).toHaveText("Octave");
    const light = contrast.startsWith("clair");
    // L'écart montre, en cas d'échec, quelle couleur le logo ou le texte a gardée.
    await expect.poll(async () => {
      const look: BrandLook = await BrandView.look(brand);
      const text = luminance(look.textColor), ground = luminance(look.background);
      const apart = light ? text - ground > 0.5 && ground < 0.5 : ground - text > 0.5 && ground >= 0.5;
      return { logo: look.logo, logoColor: look.logoColor, textColor: look.textColor, apart };
    }, { message: `logo ${contrast} en contraste forcé` }).toEqual({ logo: true, logoColor: imposed, textColor: imposed, apart: true });
  });
