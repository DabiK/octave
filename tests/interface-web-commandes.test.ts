import assert from "node:assert/strict";
import test from "node:test";
import { completeCommand, parseSlash, suggestCommands } from "../gui/src/lib/commands.ts";

test("la zone de saisie ne prend pour commande qu'une barre oblique suivie d'un nom", () => {
  assert.deepEqual(parseSlash("/compact"), { name: "compact", args: "" });
  assert.deepEqual(parseSlash("  /compact   garde les chemins\net les tests "), { name: "compact", args: "garde les chemins\net les tests" });
  assert.deepEqual(parseSlash("/compcat"), { name: "compcat", args: "" }, "une faute de frappe reste une commande, inconnue");
  assert.deepEqual(parseSlash("/tmp est plein"), { name: "tmp", args: "est plein" }, "un chemin court ressemble à une commande : l'avis offre de l'envoyer");
  for (const message of ["/usr/bin est en lecture seule", "/Users/moi/projet", "/Compact", "/compact: garde", "bonjour /compact", "/", "// commentaire"]) {
    assert.equal(parseSlash(message), undefined, message);
  }
});

test("la liste des commandes suit le nom en cours de saisie", () => {
  const names = (text: string) => suggestCommands(text).map(command => command.name);
  assert.deepEqual(names("/"), ["compact", "context", "advisor", "help", "btw"]);
  assert.deepEqual(names("/co"), ["compact", "context"]);
  assert.deepEqual(names("/cont"), ["context"]);
  assert.deepEqual(names("/context"), [], "un nom complet ferme la liste");
  assert.deepEqual(names("/compact "), [], "un espace ferme la liste");
  assert.deepEqual(names("/x"), []);
  assert.deepEqual(names("bonjour"), []);
  assert.deepEqual(suggestCommands("/co").map(completeCommand), ["/compact ", "/context"], "un espace suit une commande qui attend un argument");
});
