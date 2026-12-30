// Fournisseurs tels que la page les range, au premier lancement comme dans les réglages.
import type { Locator, Page } from "playwright";

/** Titres de `zone` et, sous chacun, les fournisseurs dans l'ordre de la page. Une tuile repliée n'y est pas. Un fournisseur sans logo est marqué « (sans logo) ». */
export function providerSections(page: Page, zone: string): Promise<string[][]> {
  return page.locator(zone).evaluate(root => {
    const sections: { title: string; names: string[] }[] = [];
    for (const element of root.querySelectorAll("h2, h3, [role=group]")) {
      if (element.getAttribute("role") !== "group") { sections.push({ title: element.textContent ?? "", names: [] }); continue; }
      if (!element.checkVisibility()) continue;
      const name = document.getElementById(element.getAttribute("aria-labelledby") ?? "")?.textContent ?? "";
      sections.at(-1)?.names.push(element.querySelector(".provider-logo svg path") ? name : `${name} (sans logo)`);
    }
    return sections.filter(section => section.names.length).map(section => [section.title, section.names.join(", ")]);
  });
}

/** Fournisseurs repliés, au premier lancement comme dans les réglages, et recherche des réglages. */
export const moreProviders = (page: Page, count: number): Locator => page.getByRole("button", { name: `Show ${count} more providers`, exact: true });
export const fewerProviders = (page: Page): Locator => page.getByRole("button", { name: "Show fewer providers", exact: true });
export const providerSearch = (page: Page): Locator => page.getByRole("searchbox", { name: "Search providers", exact: true });
/** Compte annoncé des fournisseurs à ajouter que montre la recherche. */
export const providerCount = (page: Page, text: string): Locator => page.getByRole("status").filter({ hasText: new RegExp(`^${text}$`) });
export const noProvider = (page: Page, query: string): Locator => page.getByRole("status").filter({ hasText: `No provider to add matches “${query}”.` });
