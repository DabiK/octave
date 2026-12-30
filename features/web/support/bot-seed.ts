// Un bot simulé qui travaille depuis deux semaines : mémoire, passages, objectifs, automatisations et messages inventés.
// Les dates partent de `BOT_NOW`, l'heure que la page lit pendant ces scénarios.
import type { Bot, BotActivity, BotFact, BotGoal, BotNotification, BotPass, FactKind, PassOperation, Trust } from "../../../gui/src/protocol/bots.ts";

/** Mardi 29 décembre 2026, 14 h 20 à Paris. */
export const BOT_NOW = "2026-12-29T13:20:00.000Z";
export const BOT_ZONE = "Europe/Paris";
/** Instant de décembre 2026, à l'heure de Paris. */
export const december = (day: number, clock = "15:00") => new Date(`2026-12-${String(day).padStart(2, "0")}T${clock}:00+01:00`).toISOString();

const KINDS: Record<string, FactKind> = { p: "preference", d: "decision", f: "fact", l: "lesson", h: "person" };
const TRUST: Record<string, Trust> = { o: "owner", a: "agent", x: "external" };
type Extra = Partial<BotFact>;
const fact = (id: string, subject: string, kind: string, trust: string, day: number, label: string, reads: number, text: string, extra: Extra = {}): BotFact => ({
  id, text, subject, kind: KINDS[kind]!, trust: TRUST[trust]!, status: "active", essential: "no", createdAt: december(day), validFrom: december(day),
  source: { label, at: december(day) }, reads, ...(reads ? { lastReadAt: december(28, "18:12") } : {}), ...extra });
const always: Extra = { essential: "yes" };

const talk = "Conversation";
const facts = (): BotFact[] => [
  fact("reservation", "escale/réservation", "d", "o", 11, talk, 31, "Une réservation se garde 15 minutes avant paiement.", always),
  fact("creneaux", "escale/réservation", "f", "a", 14, talk, 9, "Le calendrier lit les créneaux dans la table slots, jamais dans bookings."),
  fact("service", "escale/architecture", "d", "o", 11, talk, 18, "L’API reste en un seul service. Pas de découpage avant 1 000 réservations par jour.", always),
  fact("node", "escale/architecture", "f", "a", 11, talk, 12, "Le service tourne avec Node 24 et PostgreSQL 17."),
  fact("tri", "escale/recherche", "f", "a", 15, talk, 4, "La recherche trie par distance, puis par prix."),
  fact("catalogue", "escale/recherche", "l", "a", 22, talk, 3, "Une recherche sans date renvoyait tout le catalogue. La date est devenue obligatoire."),
  fact("mobile", "escale/mobile", "f", "a", 17, "Morning report", 6, "Quatre réservations sur dix viennent du mobile."),
  fact("native", "escale/mobile", "d", "o", 17, talk, 5, "Pas d’application native en 2027."),
  fact("erreurs", "escale/textes", "p", "o", 12, "Added by you", 14, "Les messages d’erreur disent quoi faire, sans s’excuser."),
  fact("annulee", "escale/réservation", "f", "a", 24, talk, 2, "Une réservation annulée libère son créneau en moins d’une minute."),
  fact("photos", "escale/photos", "f", "a", 21, talk, 2, "Les photos de plus de 2 Mo ralentissent la fiche d’un lieu."),
  fact("remboursements", "paiements/remboursements", "d", "o", 12, talk, 22, "Les remboursements partent sous 5 jours ouvrés, sans que le client ait à demander.", always),
  fact("v2", "paiements/prestataire", "f", "x", 22, "Hook · Payment provider", 7, "Le prestataire de paiement coupe son API v2 le 31 mars 2027."),
  fact("doublon", "paiements/webhooks", "l", "a", 16, talk, 11, "Un webhook de paiement peut arriver deux fois. L’identifiant d’événement évite le doublon."),
  fact("acompte", "paiements/acompte", "f", "a", 28, talk, 1, "L’acompte est de 30 % pour tous les lieux."),
  fact("cartes", "paiements/cartes", "d", "o", 12, talk, 8, "Aucune carte n’est stockée chez nous."),
  fact("factures", "paiements/factures", "f", "a", 18, talk, 3, "Les factures portent un numéro continu, remis à 1 chaque année."),
  fact("plafond", "paiements/cartes", "l", "a", 28, "Refused payments", 1, "Les paiements refusés le dimanche soir viennent surtout du plafond hebdomadaire des cartes."),
  fact("cle", "paiements/prestataire", "f", "a", 25, talk, 2, "La clé de test du prestataire expire tous les 90 jours."),
  fact("vallon", "clients/hôtes", "p", "x", 23, "Hook · Support desk", 4, "Le refuge du Vallon demande une facture par mois, pas par séjour."),
  fact("dixlieux", "clients/hôtes", "f", "a", 15, "Morning report", 3, "Trois hôtes gèrent plus de dix lieux chacun."),
  fact("pins", "clients/hôtes", "p", "x", 26, "Hook · Support desk", 1, "L’auberge des Pins préfère être appelée avant 10 h."),
  fact("ponts", "clients/aide", "l", "a", 27, "Weekly pass", 2, "Les demandes d’aide montent de moitié la veille des ponts."),
  fact("question", "clients/aide", "f", "a", 21, talk, 5, "La question la plus fréquente : comment changer une date."),
  fact("journee", "clients/aide", "d", "o", 12, talk, 16, "On répond à un client dans la journée.", always),
  fact("combe", "clients/hôtes", "f", "x", 24, "Hook · Support desk", 1, "Le gîte de la Combe ferme en janvier."),
  fact("courtes", "préférences", "p", "o", 11, "Added by you", 44, "Tu veux des réponses courtes, la conclusion d’abord.", always),
  fact("accord", "préférences", "p", "o", 11, "Added by you", 38, "Rien ne part vers un client sans ton accord.", always),
  fact("matin", "préférences", "p", "a", 18, talk, 9, "Tu lis les bilans le matin, avant 9 h."),
  fact("dates", "préférences", "p", "o", 14, talk, 6, "Les dates s’écrivent en toutes lettres."),
  fact("fil", "préférences", "p", "a", 23, talk, 4, "Tu préfères un seul fil par sujet."),
  fact("dimanche", "préférences", "d", "o", 12, talk, 7, "Pas de travail programmé le dimanche."),
  fact("reco", "préférences", "p", "a", 27, "Weekly pass", 6, "Quand deux options se valent, tu veux une recommandation, pas un tableau.", { essential: "proposed" }),
  fact("vendredi", "déploiement", "d", "o", 12, talk, 19, "Pas de mise en production le vendredi.", always),
  fact("sixminutes", "déploiement", "f", "a", 16, talk, 5, "Un déploiement prend 6 minutes, retour arrière compris."),
  fact("cache", "déploiement", "l", "a", 25, talk, 3, "Après une migration, vider le cache évite les créneaux fantômes."),
  fact("sauvegardes", "déploiement", "f", "a", 14, talk, 2, "Les sauvegardes passent à 3 h 30."),
  fact("recette", "déploiement", "f", "a", 21, talk, 1, "L’environnement de recette est remis à zéro chaque lundi."),
  fact("ines", "équipe", "h", "o", 12, "Added by you", 10, "Inès décide des écrans. Lui montrer une capture avant de coder."),
  fact("marc", "équipe", "h", "o", 12, "Added by you", 7, "Marc répond aux hôtes du lundi au jeudi."),
  fact("sacha", "équipe", "h", "a", 17, talk, 4, "Sacha relit les changements de paiement."),
  fact("point", "équipe", "f", "a", 15, talk, 3, "Le point d’équipe est le mardi à 10 h."),
  fact("fuseau", "tests", "l", "a", 24, talk, 2, "Le test du calendrier échouait au changement d’heure. Il fixe maintenant son fuseau."),
  fact("duree", "tests", "f", "a", 16, talk, 6, "La suite complète dure 4 minutes."),
  fact("correction", "tests", "d", "o", 14, talk, 13, "Une correction arrive toujours avec un test."),
  fact("suites", "tests", "l", "a", 29, "Nightly pass", 1, "Lancer deux suites à la fois donne de faux échecs.", { createdAt: december(29, "03:00"), mergedFrom: ["s1", "s2"] }),
  fact("concurrent", "veille", "f", "x", 26, "Hook · News feed", 1, "Un concurrent propose l’annulation gratuite jusqu’à la veille."),
  fact("hiver", "veille", "f", "a", 28, talk, 1, "Les séjours d’hiver se réservent surtout dans la première quinzaine de janvier."),
  fact("acompte20", "paiements/acompte", "f", "a", 13, talk, 12, "L’acompte est de 20 %.", { status: "superseded", validTo: december(28), supersededBy: "acompte" }),
  fact("s1", "tests", "f", "a", 21, talk, 1, "Deux suites lancées ensemble ont échoué le 21 décembre.", { status: "superseded", validTo: december(29, "03:00"), supersededBy: "suites" }),
  fact("s2", "tests", "f", "a", 22, talk, 1, "L’échec du 22 ne se répète pas seul.", { status: "superseded", validTo: december(29, "03:00"), supersededBy: "suites" }),
  fact("atelier", "équipe", "f", "a", 15, talk, 2, "L’atelier photo est prévu le 18 décembre.", { status: "archived", validTo: december(18) }),
  fact("promo", "veille", "f", "x", 19, "Hook · News feed", 0, "Une promotion concurrente court jusqu’au 24 décembre.", { status: "archived", validTo: december(24) }),
];

function passes(known: BotFact[]): BotPass[] {
  const text = (id: string) => known.find(item => item.id === id)!.text;
  const last: PassOperation[] = [
    { op: "add", fact: "plafond", text: text("plafond") }, { op: "add", fact: "hiver", text: text("hiver") },
    { op: "merge", fact: "suites", text: text("suites"), from: [{ id: "s1", text: text("s1") }, { id: "s2", text: text("s2") }] },
    { op: "replace", fact: "acompte", text: text("acompte"), before: text("acompte20") },
    { op: "retire", fact: "atelier", text: text("atelier"), reason: "The date has passed" },
    { op: "page", subject: "paiements" }];
  return Array.from({ length: 18 }, (_, i): BotPass => {
    const day = 29 - i, kind: BotPass["kind"] = [28, 21, 14].includes(day) ? "week" : "night";
    const base = { id: `c${day}`, kind, startedAt: december(day, "03:00"), finishedAt: new Date(Date.parse(december(day, "03:00")) + (kind === "week" ? 112_000 : 38_000)).toISOString(), rejected: [], cost: kind === "week" ? 0.11 : 0.02, undoable: false } satisfies Partial<BotPass>;
    if (day === 29) return { ...base, status: "done", summary: "Two learned, two merged, one replaced, one retired.", operations: last, undoable: true,
      rejected: [{ op: "replace", reason: "“Pas de mise en production le vendredi.” comes from you. Only you can change it." }] };
    if (day === 19) return { ...base, status: "failed", summary: "The model did not answer. Nothing changed, and the next pass picked up the day.", operations: [] };
    const operations: PassOperation[] = known.filter(item => item.status === "active" && item.trust !== "owner" && item.id !== "acompte" && item.createdAt.startsWith(`2026-12-${day - 1}`)).map(item => ({ op: "add", fact: item.id, text: item.text }));
    if (day === 14) operations.push({ op: "add", fact: "acompte20", text: text("acompte20") });
    if (day === 25) operations.push({ op: "retire", fact: "promo", text: text("promo"), reason: "The date has passed" });
    if (day === 28) operations.push({ op: "page", subject: "clients" }, { op: "page", subject: "déploiement" });
    return { ...base, status: operations.length ? "done" : "nothing", summary: operations.length ? "" : "Nothing new to keep.", operations };
  });
}

const goals = (): BotGoal[] => [
  { id: "matin", status: "proposed", title: "Répondre aux hôtes avant midi", why: "Six demandes sur dix arrivent avant 10 h et attendent l’après-midi.",
    doneWhen: "Pendant deux semaines, aucune demande reçue avant 10 h n’attend après midi.", review: "weekly", budget: 5, used: 0, stalled: 0, createdAt: december(29, "03:01"), log: [] },
  { id: "acompte", status: "claimed", title: "Passer l’acompte à 30 % partout", why: "Moins d’annulations tardives.", doneWhen: "Les 64 lieux affichent 30 %, et un paiement de test passe.",
    review: "weekly", budget: 6, used: 4, stalled: 0, createdAt: december(24), nextReviewAt: "2027-01-03T08:00:00.000Z", log: [
      { at: december(29, "09:12"), kind: "evidence", text: "64 lieux sur 64 affichent 30 %. Paiement de test accepté." },
      { at: december(28, "16:40"), kind: "evidence", text: "Migration passée en recette, 64 lieux à jour." },
      { at: december(27, "09:00"), kind: "review", text: "Reste la vérification en production." }] },
  { id: "v3", status: "active", title: "Quitter l’API v2 du prestataire de paiement", why: "Elle s’arrête le 31 mars 2027.", doneWhen: "Aucun appel à la v2 pendant sept jours, en production.",
    deadline: "2027-03-31", limits: "Ne jamais couper un paiement en cours.", review: "weekly", budget: 8, used: 3, stalled: 0, createdAt: december(22), nextStep: { text: "Migrer les remboursements", at: december(30, "09:00") }, nextReviewAt: "2027-01-03T08:00:00.000Z", log: [
      { at: december(28, "17:20"), kind: "evidence", text: "Les paiements simples passent par la v3 : 212 appels, aucune erreur.", source: "paiements/journal.csv" },
      { at: december(27, "09:00"), kind: "review", text: "Deux flux migrés sur cinq." }, { at: december(23, "11:05"), kind: "step", text: "Liste des cinq flux qui appellent encore la v2." },
      { at: december(22, "18:00"), kind: "status", text: "Accepted by you." }] },
  { id: "fiche", status: "waiting", title: "Accélérer la fiche d’un lieu", why: "Les hôtes la trouvent lente sur mobile.", doneWhen: "La fiche s’affiche en moins de 2 secondes sur un téléphone moyen.",
    review: "weekly", budget: 6, used: 1, stalled: 2, createdAt: december(17), waitingFor: "Inès : les photos au nouveau format", nextReviewAt: "2027-01-03T08:00:00.000Z", log: [
      { at: december(27, "09:00"), kind: "review", text: "Rien de nouveau, les photos manquent." }, { at: december(20, "09:00"), kind: "review", text: "Rien de nouveau." },
      { at: december(17, "15:30"), kind: "evidence", text: "Mesure de départ : 4,1 secondes." }] },
];

export interface Seed { bot: Bot; facts: BotFact[]; activity: BotActivity[]; notifications: BotNotification[] }

/** Réglages d'un bot neuf, tels que le service les choisit. */
export const defaults = (name: string): Bot["settings"] => ({ name, soul: "", folder: "", model: "", effort: "", timezone: BOT_ZONE, recall: 8,
  consolidation: { model: "", time: "03:00", nightly: true, weekly: true, monthly: true }, notifications: { desktop: true, muted: [] }, outbox: "ask", sessions: 3 });

export function emptyBot(id: string, name: string): Seed {
  return { facts: [], activity: [], notifications: [], bot: { id, name, state: "idle", model: "openai/gpt-essai", unread: 0, waiting: 0, started: [], settings: defaults(name), goals: [], sessions: [], automations: [],
    channels: [{ id: "gui", type: "gui", name: "gui", enabled: true }], links: [], passes: [], proposals: [], outbox: [] } };
}

export function seasonedBot(id: string, name: string): Seed {
  const known = facts(), seed = emptyBot(id, name);
  const cron = (expression: string) => ({ type: "cron" as const, expression, timezone: BOT_ZONE });
  Object.assign(seed.bot.settings, { soul: `Tu es ${name}. Tu suis Escale, une application de réservation de refuges et de gîtes.\nTu écris court, la conclusion d’abord.\nTu ne promets rien à un client sans mon accord.` });
  Object.assign(seed.bot, { nextAt: december(29, "16:00"), passes: passes(known), goals: goals(),
    automations: [
      { id: "refus", name: "Refused payments", instruction: "Regarde les paiements refusés depuis le dernier passage. Préviens-moi si un même hôte en a plus de trois.", trigger: cron("0 */2 * * *"), enabled: true, createdBy: "owner", nextAt: december(29, "16:00"), lastAt: december(29, "14:00"), lastResult: "delivered" },
      { id: "bilan", name: "Morning report", instruction: "Résume la veille en cinq lignes : réservations, paiements refusés, demandes sans réponse.", trigger: cron("0 8 * * 1-5"), enabled: true, createdBy: "owner", nextAt: december(30, "08:00"), lastAt: december(29, "08:00"), lastResult: "delivered" },
      { id: "demande", name: "New support request", instruction: "Classe la demande et prépare une réponse. Ne l’envoie pas.", trigger: { type: "hook", url: "http://127.0.0.1:4517/hooks/a_5c1d09e2b7" }, enabled: true, createdBy: "owner", lastAt: december(29, "11:42"), lastResult: "delivered" },
      { id: "cle", name: "Test key renewal", instruction: "Rappelle de renouveler la clé de test du prestataire.", trigger: { type: "once", at: "2027-01-12T08:00:00.000Z" }, enabled: true, createdBy: "agent", nextAt: "2027-01-12T08:00:00.000Z" },
      { id: "vendredi", name: "Friday review", instruction: "Fais le point sur les objectifs en cours.", trigger: cron("0 17 * * 5"), enabled: false, createdBy: "owner", lastAt: december(18, "17:00"), lastResult: "delivered" },
    ],
    channels: [...seed.bot.channels, { id: "support", type: "webhook", name: "Support desk", url: "https://support.exemple.test/messages", enabled: true }, { id: "equipe", type: "webhook", name: "Team channel", url: "https://equipe.exemple.test/bilan", enabled: true }],
  } satisfies Partial<Bot>);
  return { ...seed, facts: known,
    activity: [
      { type: "in", id: "i5", at: december(29, "14:00"), source: "Refused payments", text: "Passage de 14:00 : rien à signaler.", status: "answered" },
      { type: "out", id: "reponse", at: december(29, "13:58"), channel: "Support desk", text: "Bonjour, c’est noté : votre séjour passe du 4 au 11 janvier, sans frais.", status: "waiting" },
      { type: "in", id: "i4", at: december(29, "13:56"), source: "Hook · Support desk", text: "Demande de l’auberge des Pins : changer une date de séjour.", status: "answered" },
      { type: "out", id: "facture", at: december(29, "11:50"), channel: "Support desk", text: "Votre facture mensuelle part le 31 décembre.", status: "sent", decidedAt: december(29, "11:49") },
      { type: "in", id: "i3", at: december(29, "11:42"), source: "Hook · Support desk", text: "Demande du refuge du Vallon : facture de décembre.", status: "answered" },
      { type: "out", id: "o1", at: december(29, "08:01"), channel: "Team channel", text: "Bilan du matin.", status: "failed", error: "The address answered 503.", decidedAt: december(29, "08:01") },
      { type: "in", id: "i2", at: december(29, "08:00"), source: "Morning report", text: "Passage de 08:00.", status: "answered" },
    ],
    notifications: [
      { id: "n1", at: december(29, "13:58"), kind: "approval", title: "A reply waits for your word", text: "Réponse à l’auberge des Pins sur le changement de date.", read: false, target: { view: "activity", id: "reponse" } },
      { id: "n2", at: december(29, "09:12"), kind: "goal", title: `Goal finished, says ${name}`, text: "Passer l’acompte à 30 % partout.", read: false, target: { view: "goals", id: "acompte" } },
      { id: "n3", at: december(29, "08:01"), kind: "automation", title: "Morning report", text: "14 réservations, 2 paiements refusés, 1 demande sans réponse.", read: true, target: { view: "conversation" } },
      { id: "n4", at: december(29, "03:01"), kind: "memory", title: "Memory: 6 changes overnight", text: "Two learned, two merged, one replaced, one retired.", read: true, target: { view: "passes", id: "c29" } },
    ] };
}
