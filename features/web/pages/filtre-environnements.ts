import type { SidebarPanel } from "./sidebar.ts";

export function environmentFilter(sidebar: SidebarPanel) {
  return sidebar.root.getByRole("combobox", { name: "Filter sessions by environment", exact: true });
}
