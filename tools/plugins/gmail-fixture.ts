// Seulement pour le profil jetable : aucune requête OAuth ni Google.
export function gmail() {
  return { users: { messages: { list: async ({ q, fields, userId }: { q: string; fields: string; userId: string }) => {
    if (fields !== "messages(id)" || userId !== "me") throw new Error("Unexpected request.");
    return { data: { messages: q === "is:unread" ? [{ id: "demo-unread-1" }, { id: "demo-unread-2" }] : [] } };
  } } } };
}
