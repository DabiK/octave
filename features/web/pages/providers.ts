// Fournisseurs tels que la page les range, au premier lancement comme dans les réglages.
import type { Page } from "playwright";

/** Titres de `zone` et, sous chacun, les fournisseurs dans l'ordre de la page. Un fournisseur sans logo est marqué « (sans logo) ». */
export function providerSections(page: Page, zone: string): Promise<string[][]> {
  return page.locator(zone).evaluate(root => {
    const sections: { title: string; names: string[] }[] = [];
    for (const element of root.querySelectorAll("h2, h3, [role=group]")) {
      if (element.getAttribute("role") !== "group") { sections.push({ title: element.textContent ?? "", names: [] }); continue; }
      const name = document.getElementById(element.getAttribute("aria-labelledby") ?? "")?.textContent ?? "";
      sections.at(-1)?.names.push(element.querySelector(".provider-logo svg path") ? name : `${name} (sans logo)`);
    }
    return sections.filter(section => section.names.length).map(section => [section.title, section.names.join(", ")]);
  });
}
