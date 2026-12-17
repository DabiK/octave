// Étapes de nouvel-essai.feature : attente d'un nouvel essai du fournisseur en bas du fil, échec d'un worker et d'un tour
// nommés par leur catégorie. Les échecs sont fabriqués avec les fonctions du moteur, sans message du fournisseur.
import { Given, Then, When } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { AgentRunError } from "../../../src/agent-run.ts";
import { FAILURE_LABELS, failureMessage } from "../../../src/model-retry.ts";
import type { FailureCategory } from "../../../src/model-retry.ts";
import { AgentsView } from "../pages/agents.ts";
import { admitWorker, retryModelCall, settleWorker } from "../support/workers.ts";
import type { OctaveWorld } from "../support/world.ts";

/** Suite du tour scripté, décidée par une étape « Quand » : une réponse ou un échec. */
const endings = new WeakMap<OctaveWorld, { answer?: string; failure?: string }>();
const workers = new WeakMap<OctaveWorld, Map<string, string>>();

function category(label: string): FailureCategory {
  const found = (Object.keys(FAILURE_LABELS) as FailureCategory[]).find(key => FAILURE_LABELS[key] === label);
  if (!found) throw new Error(`Catégorie d'échec inconnue : ${label}`);
  return found;
}

/** Tour qui attend la décision d'une étape, puis répond ou échoue comme la session réelle (AgentRunError). */
function heldTurn(world: OctaveWorld, before: (engine: OctaveWorld["engine"]) => void): void {
  world.engine.turn = async (_prompt, engine) => {
    before(engine);
    await engine.wait("suite du tour");
    const ending = endings.get(world) ?? {};
    if (ending.failure) throw new AgentRunError(ending.failure);
    return ending.answer ?? "Tour terminé.";
  };
}

Given("un principal dont l'appel au modèle attend son nouvel essai {int} sur {int} dans {int} s après une erreur {texte} de statut {int}",
  function (this: OctaveWorld, attempt: number, maxRetries: number, seconds: number, label: string, status: number) {
    heldTurn(this, engine => retryModelCall(engine, "main", "appel-1", { attempt, maxRetries, delayMs: seconds * 1000, category: category(label), status }));
  });

Given("un worker {texte} dont l'appel au modèle attend son nouvel essai {int} sur {int} dans {int} s après une erreur {texte} de statut {int}",
  function (this: OctaveWorld, name: string, attempt: number, maxRetries: number, seconds: number, label: string, status: number) {
    const id = "child:1";
    workers.set(this, new Map([[name, id]]));
    heldTurn(this, engine => {
      admitWorker(engine, { id, name, objective: "Mission de l'ouvrier" });
      retryModelCall(engine, id, "appel-worker-1", { attempt, maxRetries, delayMs: seconds * 1000, category: category(label), status });
    });
  });

When("le modèle répond enfin {texte}", function (this: OctaveWorld, answer: string) {
  endings.set(this, { answer });
  this.engine.open("suite du tour");
});

When("l'agent {texte} échoue après {int} nouveaux essais sur une erreur {texte} de statut {int}",
  function (this: OctaveWorld, name: string, retries: number, label: string, status: number) {
    const id = workers.get(this)?.get(name);
    if (!id) throw new Error(`Worker absent du scénario : ${name}`);
    const failure = { category: category(label), status, retries };
    // Texte de l'erreur tel que la session réelle le compose pour un worker dont le fournisseur a échoué.
    const error = `${failureMessage(failure)} Python du worker fermé : seule une nouvelle délégation peut reprendre.`;
    settleWorker(this.engine, id, { status: "error", durationMs: 12, resultStatus: null, error, failure });
  });

When("le tour du principal échoue sur une erreur {texte} de statut {int}", function (this: OctaveWorld, label: string, status: number) {
  endings.set(this, { failure: failureMessage({ category: category(label), status, retries: 0 }) });
  this.engine.open("suite du tour");
});

Then("le fil annonce {texte} à la place de {texte}", async function (this: OctaveWorld, notice: string, replaced: string) {
  const agents = new AgentsView(this.app);
  await expect(agents.retryNotice).toHaveText(notice);
  await expect(this.app.thread.root.getByText(replaced, { exact: true })).toHaveCount(0);
});

Then("le fil n'annonce plus de nouvel essai", async function (this: OctaveWorld) {
  await expect(new AgentsView(this.app).retryNotice).toHaveCount(0);
});

Then("le fil montre l'arrêt du tour avec la raison {texte}", async function (this: OctaveWorld, reason: string) {
  await expect(this.app.thread.failures).toHaveCount(1);
  await expect(this.app.thread.failures).toContainText(reason);
});
