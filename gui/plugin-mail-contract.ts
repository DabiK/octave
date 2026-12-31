// Gestion interactive uniquement ; les outils et les sessions n’obtiennent ni compte ni jeton OAuth.
export type MailRequest =
  | { action: "plugin-mail"; bot: "profile" }
  | { action: "plugin-mail-authorize"; bot: "profile"; clientId: string; clientSecret: string }
  | { action: "plugin-mail-authorization"; bot: "profile"; id: string; cancel?: boolean }
  | { action: "plugin-mail-reuse"; bot: "profile"; source: string; revision: string }
  | { action: "plugin-mail-disconnect"; bot: "profile"; revision: string; confirmed: true };

export interface MailReplies {
  "plugin-mail": {
    sources: { source: string; name: string; account: string; revision: string }[];
    connection?: { account: string; source?: string; revision: string; available: boolean };
  };
  "plugin-mail-authorize": { id: string };
  "plugin-mail-authorization": { url?: string; done?: true };
  "plugin-mail-reuse": Record<string, never>;
  "plugin-mail-disconnect": Record<string, never>;
}
