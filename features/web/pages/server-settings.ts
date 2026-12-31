import { ServersView } from "./servers.ts";

export class ServerSettings extends ServersView {
  request(label: string) { return this.page.getByRole("button", { name: label, exact: true }); }
  confirm(label: string) { return this.page.getByRole("group", { name: `Review: ${label}`, exact: true }).getByRole("button", { name: /^Confirm / }); }
  disable(host: string) { return this.server(host).getByRole("button", { name: "Disable automatic connections", exact: true }); }
}
