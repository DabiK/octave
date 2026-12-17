// Étapes de la marque : logo d'Octave devant son nom et icône de l'onglet (features/web/marque.feature).
import { Then } from "@cucumber/cucumber";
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
