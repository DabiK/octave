// Mémoire d'un bot : de petits faits datés, avec leur origine. Un fait remplacé garde sa valeur ; seul le fait en cours est rappelé.
// La confiance est posée par l'hôte, jamais par le modèle : un texte venu de l'extérieur ne passe pas pour une parole de la personne.
import type { BotFact, BotPage, FactKind, FactStatus, MemoryView, Trust } from "../../gui/bot-contract.ts";
import { AgentRunError } from "../agent-run.ts";
import { maskCredentialPatterns } from "../secrets.ts";
import type { Undo } from "./consolidation.ts";
import { shortId } from "./store.ts";
import type { BotStore } from "./store.ts";

export const FACT_CHARS = 600, ESSENTIAL_TOKENS = 2000, PAGE_CHARS = 6000;
const VIEW_FACTS = 100;
export const KINDS: readonly FactKind[] = ["preference", "decision", "fact", "lesson", "person"];
const RANK: Record<Trust, number> = { external: 0, agent: 1, owner: 2 };
export const lowest = (trusts: readonly Trust[]): Trust => trusts.reduce((low, trust) => RANK[trust] < RANK[low] ? trust : low, "owner");
/** Un texte moins sûr ne remplace, ne retire et n'absorbe pas un fait plus sûr. */
export const mayTouch = (by: Trust, fact: Trust) => RANK[by] >= RANK[fact];
/** Estimation prudente pour du français : 3,5 caractères par jeton. */
export const tokens = (text: string) => Math.ceil(text.length / 3.5);
const refuse = (message: string): never => { throw new AgentRunError(message); };

export interface FactRow { seq: number; id: string; text: string; subject: string; kind: FactKind; trust: Trust; author: "owner" | "agent" | "pass"; status: FactStatus;
  essential: BotFact["essential"]; created_at: string; valid_from: string; valid_to: string | null; superseded_by: string | null; merged_from: string | null;
  source_label: string; source_at: string; source_session: string | null; source_exchange: number | null; reads: number; last_read_at: string | null; version: number }
export interface Origin { trust: Trust; author: FactRow["author"]; label: string; at?: string; session?: string; exchange?: number }

export function factView(row: FactRow): BotFact {
  return { id: row.id, text: row.text, subject: row.subject, kind: row.kind, trust: row.trust, status: row.status, essential: row.essential,
    createdAt: row.created_at, validFrom: row.valid_from, ...(row.valid_to ? { validTo: row.valid_to } : {}), ...(row.superseded_by ? { supersededBy: row.superseded_by } : {}),
    ...(row.merged_from ? { mergedFrom: JSON.parse(row.merged_from) as string[] } : {}),
    source: { label: row.source_label, at: row.source_at, ...(row.source_session ? { session: row.source_session } : {}) },
    reads: row.reads, ...(row.last_read_at ? { lastReadAt: row.last_read_at } : {}) };
}

export function cleanText(value: unknown, mask: (text: string) => string = text => text): string {
  if (typeof value !== "string" || !value.trim()) return refuse("A memory needs a nonempty text.");
  const text = value.replace(/\s+/g, " ").trim();
  if (text.length > FACT_CHARS) return refuse(`A memory holds one short fact (${FACT_CHARS} characters at most). Split it.`);
  if (maskCredentialPatterns(text) !== text || mask(text) !== text) return refuse("Memory refuses passwords, keys and tokens.");
  return text;
}
export function cleanSubject(value: unknown): string {
  const subject = typeof value === "string" ? value.normalize("NFC").toLowerCase().trim().replace(/\s+/g, "-").replace(/\/{2,}/g, "/").replace(/^\/|\/$/g, "") : "";
  if (!/^[\p{L}\p{N}][\p{L}\p{N}._/-]{0,79}$/u.test(subject)) return refuse("about must be a short path such as 'octave/service'.");
  return subject;
}
export function cleanKind(value: unknown): FactKind {
  return KINDS.find(kind => kind === value) ?? refuse(`kind must be one of ${KINDS.join(", ")}.`);
}

/** Comparés avec leurs accents : « thé » n'est pas « the ». */
const STOP = new Set(("à a ai as au aux avec ca ce ces cet cette comme dans de des donc du elle elles en es est et eu fait il ils j je l la le les leur lui ma mais me mes moi mon ne nos notre nous on ou par pas peux peut plus pour qu quand que quel quelle qui quoi sa sans se ses si son sont sur ta te tes toi ton tout tous tres tu un une vos votre vous y où même mêmes très été être déjà ça là après maintenant encore aussi alors merci bonjour "
  + "about all an and any are at be but by can could did do does for from had has have her him his how i if in into is it its just like me my no not of on or our out so some that the their them then there they this to up us was we were what when where which who why will with would you your now also please thanks hello").split(" "));
const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
/** Mots utiles d'une phrase, ramenés à un début commun : « déploiements » retrouve « déploiement ». */
export function terms(text: string): string[] {
  const words = text.normalize("NFC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const useful = words.filter(word => !STOP.has(word) && (word.length > 1 || /\p{N}/u.test(word))).map(fold);
  return [...new Set(useful.map(word => word.length > 4 && !/\p{N}/u.test(word) ? word.replace(/(?:ements?|ments?|ations?|ees?|es|er|ing|ed|s|x|e)$/u, stem => word.length - stem.length >= 4 ? "" : stem) : word))].slice(0, 40);
}

/** Un même début s'écrit de deux façons : « déploie » et « déployé ». */
const forms = (term: string) => (term.length > 3 && /[iy]$/.test(term) ? [term, term.slice(0, -1) + (term.endsWith("y") ? "i" : "y")] : [term]).map(form => `"${form}"${form.length > 2 ? "*" : ""}`).join(" OR ");

export class Memory {
  private readonly store: BotStore;
  private readonly mask: (text: string) => string;
  constructor(store: BotStore, mask: (text: string) => string = text => text) { this.store = store; this.mask = mask; }

  fact(id: unknown): FactRow {
    const row = typeof id === "string" ? this.store.get<FactRow>("SELECT * FROM facts WHERE id = ?", id) : undefined;
    return row ?? refuse("This memory does not exist.");
  }
  active(id: unknown): FactRow {
    const row = this.fact(id);
    if (row.status === "active") return row;
    return refuse(`This memory is ${row.status}.${row.superseded_by ? ` ${row.superseded_by} replaced it.` : ""}`);
  }

  /** Nouveau fait. Un fait identique et encore valable est rendu tel quel. */
  note(input: { text: unknown; subject: unknown; kind?: unknown; essential?: boolean }, origin: Origin): FactRow {
    const text = cleanText(input.text, this.mask), subject = cleanSubject(input.subject), kind = cleanKind(input.kind ?? "fact");
    return this.store.write(() => {
      const known = this.same(text, subject);
      if (known) {
        this.confirm(known, origin);
        if (input.essential) this.keep(this.fact(known.id), origin);
        return this.fact(known.id);
      }
      const row = this.insert({ text, subject, kind }, origin);
      if (input.essential) this.keep(row, origin);
      return this.fact(row.id);
    });
  }

  /** La personne garde, le bot propose. Un tour ouvert par l'extérieur ne pousse pas vers l'essentiel un souvenir plus sûr que lui. */
  private keep(row: FactRow, { trust }: Origin): void {
    if (trust !== "external" || row.trust === "external") this.setEssential(row, trust === "owner" ? "yes" : "proposed");
  }

  /** Redit : la personne lui donne sa confiance, et un passage annulé ensuite ne le retire plus. */
  private confirm(row: FactRow, origin: Origin): void { this.patch(row, origin.trust === "owner" ? { trust: "owner" } : { trust: row.trust }); }

  /** Valeur en cours de ce qu'un fait disait, après autant de remplacements qu'il y en a eu. */
  current(row: FactRow): FactRow | undefined {
    const seen = new Set<string>();
    for (let at: FactRow | undefined = row; at && !seen.has(at.id); at = at.superseded_by ? this.store.get<FactRow>("SELECT * FROM facts WHERE id = ?", at.superseded_by) : undefined) {
      if (at.status === "active") return at;
      seen.add(at.id);
    }
    return undefined;
  }

  same(text: string, subject: string): FactRow | undefined {
    const wanted = fold(text);
    return this.store.all<FactRow>("SELECT * FROM facts WHERE status = 'active' AND subject = ?", subject).find(row => fold(row.text) === wanted);
  }

  /** Le même fait, retiré depuis `at`. */
  removed(text: string, at: string): boolean {
    const bare = (text: string) => fold(text).replace(/[\s.!…]+$/u, ""), wanted = bare(text);
    return this.store.all<FactRow>("SELECT * FROM facts WHERE status = 'forgotten' AND valid_to >= ?", at).some(row => bare(row.text) === wanted);
  }

  insert(fact: { text: string; subject: string; kind: FactKind; mergedFrom?: string[] }, origin: Origin): FactRow {
    const id = shortId("f"), at = this.store.iso();
    this.store.insert("facts", { id, text: fact.text, subject: fact.subject, kind: fact.kind, trust: origin.trust, author: origin.author, created_at: at, valid_from: at,
      merged_from: fact.mergedFrom ? JSON.stringify(fact.mergedFrom) : null, source_label: origin.label, source_at: origin.at ?? at, source_session: origin.session ?? null,
      source_exchange: origin.exchange ?? null });
    return this.fact(id);
  }

  patch(row: FactRow, change: Partial<Pick<FactRow, "trust" | "status" | "essential" | "valid_to" | "superseded_by" | "last_read_at">>): void {
    const names = Object.keys(change) as (keyof typeof change)[];
    this.store.run(`UPDATE facts SET ${names.map(name => `${name} = ?`).join(", ")}, version = version + 1 WHERE id = ?`, ...names.map(name => change[name] ?? null), row.id);
  }

  /** L'ancien fait est fermé et garde sa valeur. Le nouveau n'hérite de l'essentiel qu'avec l'accord de la personne. */
  replace(id: unknown, input: { text: unknown; subject?: unknown; kind?: unknown; essential?: boolean }, origin: Origin, by: Trust = origin.trust): FactRow {
    const text = cleanText(input.text, this.mask);
    return this.store.write(() => {
      const old = this.active(id);
      if (!mayTouch(by, old.trust)) refuse(old.trust === "owner" ? "The owner wrote or confirmed this memory. Only they can change it here. Note the new value separately and tell them."
        : "An outside event cannot change this memory.");
      const subject = input.subject === undefined ? old.subject : cleanSubject(input.subject), kind = input.kind === undefined ? old.kind : cleanKind(input.kind);
      const essential = input.essential ?? old.essential === "yes";
      if (text === old.text && subject === old.subject && kind === old.kind) {
        if (origin.trust === "owner" && old.trust !== "owner") this.patch(old, { trust: "owner" });
        if (essential) this.keep(this.fact(old.id), origin);
        return this.fact(old.id);
      }
      // Une correction de casse ou d'accent est une nouvelle valeur, pas le même fait redit.
      const same = this.same(text, subject), known = same?.id === old.id ? undefined : same, fresh = known ?? this.insert({ text, subject, kind }, origin);
      if (known) this.confirm(known, origin);
      // Une valeur finit à l'instant où la suivante commence : l'historique distingue ainsi un remplacement d'un doublon retiré.
      this.patch(old, { status: "superseded", valid_to: known ? this.store.iso() : fresh.created_at, superseded_by: fresh.id, essential: "no" });
      if (essential) this.keep(this.fact(fresh.id), origin);
      return this.fact(fresh.id);
    });
  }

  forget(id: unknown, by: Trust): FactRow {
    return this.store.write(() => {
      const row = this.active(id);
      if (!mayTouch(by, row.trust)) refuse("Only the owner can forget this memory here.");
      this.patch(row, { status: "forgotten", valid_to: this.store.iso(), essential: "no" });
      this.store.settleNotifications(row.id);
      return this.fact(row.id);
    });
  }

  /** Réservé à la personne. */
  restore(id: unknown): FactRow {
    return this.store.write(() => {
      const row = this.fact(id);
      if (row.status === "active") return row;
      if (row.status === "superseded") refuse("A newer value replaced this memory. Edit the newer one instead.");
      // Rétabli, il vient de servir : le passage du mois ne le range pas aussitôt.
      this.patch(row, { status: "active", valid_to: null, last_read_at: this.store.iso() });
      return this.fact(row.id);
    });
  }

  /** Réservé à la personne. Retire le fait, ceux qu'il a réunis, les échanges dont ils viennent, leur page et leurs copies dans les passages. */
  erase(id: unknown): void {
    this.store.write(() => {
      const row = this.fact(id);
      // Les faits réunis disent la même chose que lui. Une fusion annulée les a rendus à eux-mêmes : ils restent.
      for (const merged of row.merged_from ? JSON.parse(row.merged_from) as string[] : [])
        if (this.store.get("SELECT 1 FROM facts WHERE id = ? AND superseded_by = ?", merged, row.id)) this.erase(merged);
      this.store.run("DELETE FROM facts WHERE id = ?", row.id);
      this.store.run("UPDATE facts SET superseded_by = NULL WHERE superseded_by = ?", row.id);
      this.store.run("DELETE FROM pages WHERE subject = ?", row.subject);
      this.store.run("DELETE FROM notifications WHERE ref = ?", row.id);
      if (row.source_exchange !== null) this.store.run("DELETE FROM exchanges WHERE id = ?", row.source_exchange);
      for (const pass of this.store.all<{ id: string; operations: string; undo: string | null }>("SELECT id, operations, undo FROM passes WHERE instr(operations, ?) OR instr(coalesce(undo, ''), ?)", row.id, row.id)) {
        const clean = (JSON.parse(pass.operations) as { fact?: string; text?: string; before?: string; from?: { id: string; text: string }[] }[]).map(item => ({ ...item,
          ...(item.fact === row.id ? { text: "[erased]", ...(item.before === undefined ? {} : { before: "[erased]" }) } : {}),
          ...(item.from ? { from: item.from.map(from => from.id === row.id ? { ...from, text: "[erased]" } : from) } : {}),
          ...(item.before === row.text ? { before: "[erased]" } : {}) }));
        // Le retour arrière garde les autres faits : un passage en cours doit encore pouvoir s'annuler.
        const undo = pass.undo && JSON.stringify((JSON.parse(pass.undo) as Undo[]).map(({ created, before, after, page, aside }) => ({ ...(aside ? { aside } : {}),
          ...(created && created.id !== row.id ? { created } : {}), before: before.filter(item => item.id !== row.id).map(item => item.superseded_by === row.id ? { ...item, superseded_by: null } : item),
          after: Object.fromEntries(Object.entries(after).filter(([id]) => id !== row.id)), ...(page ? { page: page.row?.facts.includes(row.id) ? { ...page, row: null } : page } : {}) })));
        // Son résumé et sa notification sont écrits par le modèle : ils peuvent redire le souvenir.
        this.store.run("UPDATE passes SET operations = ?, undo = ?, summary = CASE status WHEN 'running' THEN summary ELSE 'A memory it used was erased.' END WHERE id = ?", JSON.stringify(clean), undo, pass.id);
        this.store.run("DELETE FROM notifications WHERE ref = ?", pass.id);
      }
    });
  }

  essentialTokens(): number {
    return this.essentials().reduce((total, row) => total + tokens(row.text) + 4, 0);
  }
  essentials(): FactRow[] { return this.store.all<FactRow>("SELECT * FROM facts WHERE status = 'active' AND essential = 'yes' ORDER BY subject, seq"); }
  proposals(): FactRow[] { return this.store.all<FactRow>("SELECT * FROM facts WHERE status = 'active' AND essential = 'proposed' ORDER BY seq DESC"); }

  /** Un fait essentiel a toujours la confiance de la personne : elle l'a écrit ou accepté. */
  setEssential(row: FactRow, essential: BotFact["essential"]): void {
    if (row.essential === essential || row.essential === "yes" && essential === "proposed") return;
    if (essential === "yes") {
      if (this.essentialTokens() + tokens(row.text) + 4 > ESSENTIAL_TOKENS) refuse("Essential memory is full. Remove something from it first.");
      this.patch(row, { essential, trust: "owner" });
    } else this.patch(row, { essential });
    if (essential === "proposed") this.store.notify("memory", "Keep this in essential memory?", `${row.text}${row.trust === "external" ? "\nProposed after an outside event. Check it before you accept." : ""}`, { view: "memory", id: row.id });
    else this.store.settleNotifications(row.id);
  }

  /**
   * Faits en cours les plus proches d'un texte. La note est la part des mots de la question retrouvée, les mots rares comptant plus :
   * elle se compare d'une question à l'autre, ce que BM25 ne permet pas.
   */
  search(query: string, options: { subject?: string; limit?: number; minimum?: number; count?: boolean; statuses?: readonly FactStatus[] } = {}): (FactRow & { score: number })[] {
    const wanted = terms(query);
    if (!wanted.length) return [];
    const statuses = options.statuses ?? ["active"], marks = statuses.map(() => "?").join(", ");
    const total = this.store.get<{ n: number }>("SELECT count(*) AS n FROM facts WHERE status = 'active'")!.n;
    const found = new Map<number, number>(), { subject } = options, limit = options.limit ?? 8;
    // Filtré avant tout tri : cent anciennes valeurs du même fait ne cachent pas celle en cours.
    const where = `status IN (${marks})${subject === undefined ? "" : " AND (subject = ? OR substr(subject, 1, ?) = ?)"}`, only = [...statuses, ...(subject === undefined ? [] : [subject, subject.length + 1, `${subject}/`])];
    let possible = 0;
    for (const term of wanted) {
      const rows = this.store.all<{ rowid: number }>(`SELECT seq AS rowid FROM facts WHERE seq IN (SELECT rowid FROM facts_text WHERE facts_text MATCH ?) AND ${where}`, forms(term), ...only);
      const weight = Math.log(1 + (total + 1) / (rows.length + 0.5));
      possible += weight;
      for (const { rowid } of rows) found.set(rowid, (found.get(rowid) ?? 0) + weight);
    }
    const now = this.store.now();
    const kept = [...found].sort((a, b) => b[1] - a[1] || b[0] - a[0]).slice(0, Math.max(200, limit)).flatMap(([seq, weight]) => {
      const row = this.store.get<FactRow>("SELECT * FROM facts WHERE seq = ?", seq)!, score = weight / possible;
      if (score < (options.minimum ?? 0)) return [];
      // Départage seulement : un fait récent, relu ou confirmé passe devant un autre aussi proche.
      const age = Math.max(0, now - Date.parse(row.valid_from)) / 86_400_000;
      return [{ ...row, score: score * (1 + 0.1 / (1 + age / 30) + Math.min(row.reads, 10) / 100 + RANK[row.trust] / 50) }];
    }).sort((a, b) => b.score - a.score || b.seq - a.seq).slice(0, limit);
    if (options.count) this.count(kept);
    return kept;
  }

  /** Rappel de secours si plusieurs sujets du même projet sont évoqués, sans correspondance forte.
   * Ne pas trancher entre projets ou entre plusieurs restrictions. */
  scopedDecision(query: string, subjects: MemoryView["subjects"]): FactRow | undefined {
    const words = new Set(query.normalize("NFC").toLowerCase().match(/[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)*/gu));
    const roots = new Set(subjects.map(s => s.subject.split("/")[0]!).filter(root => words.has(root)));
    if (roots.size !== 1) return;
    const [root] = roots;
    if (!root) return;
    const project = terms(root);
    if (!project.length) return;
    const rows = this.store.all<FactRow>(`SELECT * FROM facts WHERE status = 'active' AND trust != 'external'
      AND (subject = ? OR subject GLOB ?) LIMIT 101`, root, `${root}/*`);
    if (rows.length > 100) return;
    const wanted = new Set(terms(query)), topics = new Map<string, Set<string>>(), hits = new Set<string>();
    for (const word of project) wanted.delete(word);
    for (const row of rows) {
      if (row.kind === "decision") continue;
      for (const term of terms(row.text)) if (wanted.has(term)) {
        if (!topics.has(row.subject)) topics.set(row.subject, new Set());
        topics.get(row.subject)!.add(term);
        hits.add(term);
      }
    }
    if (topics.size < 2 || hits.size < 2) return;
    // Si un dossier recoupe plusieurs termes, un mot isolé ne suffit plus à en désigner un autre.
    const minimum = [...topics.values()].some(words => words.size > 1) ? 2 : 1;
    // Délimiter la portée avant de compter. Une négation ne départage jamais deux décisions.
    const relevant = (row: FactRow) => {
      if (row.subject === root || (topics.get(row.subject)?.size ?? 0) >= minimum) return true;
      const colon = row.text.indexOf(":");
      if (colon < 1) return false;
      const heading = row.text.slice(0, colon).trim().toLowerCase();
      return heading.split(/\s+/).at(-1) === root && terms(heading).join(" ") === project.join(" ");
    };
    const decisions = rows.filter(row => row.kind === "decision" && relevant(row));
    const [rule] = decisions;
    if (decisions.length !== 1 || !rule || !/(?<!\p{L})(?:(?:aucune?s?|ne|jamais|never|no|not)(?!\p{L})|n['’])/iu.test(rule.text)) return;
    // Un fait de même portée reprend le sujet de la règle : ne pas arbitrer un conflit possible.
    const subject = new Set(terms(rule.text).filter(term => !project.includes(term)));
    if (rows.some(r => r.id !== rule.id && (r.subject === rule.subject || relevant(r)) && terms(r.text).some(term => subject.has(term)))) return;
    return rule;
  }

  /** Une lecture par l'agent garde un fait en vie : la consolidation du mois archive ceux que rien ne relit. */
  count(rows: readonly FactRow[]): void {
    if (rows.length) this.store.write(() => { for (const row of rows) this.store.run("UPDATE facts SET reads = reads + 1, last_read_at = ? WHERE id = ?", this.store.iso(), row.id); });
  }

  bySubject(subject: string): FactRow[] { return this.store.all<FactRow>("SELECT * FROM facts WHERE status = 'active' AND subject = ? ORDER BY seq", subject); }
  subjects(): MemoryView["subjects"] {
    return this.store.all<{ subject: string; facts: number }>("SELECT subject, count(*) AS facts FROM facts WHERE status = 'active' GROUP BY subject ORDER BY subject").map(row => ({ ...row }));
  }

  /** Vue d'un sujet : la page de la dernière consolidation tenue à jour, ou la liste de ses faits. */
  page(subject: string): BotPage {
    const name = cleanSubject(subject), facts = this.bySubject(name), saved = this.store.get<{ body: string; generated_at: string; facts: string }>("SELECT body, generated_at, facts FROM pages WHERE subject = ?", name);
    if (!facts.length) refuse("Nothing is known about this subject.");
    const list = (rows: readonly FactRow[], cite = false) => rows.map(row => `- ${row.text}${cite ? ` [${row.id}]` : ""}`).join("\n");
    if (!saved) return { subject: name, body: list(facts), generatedAt: this.store.iso(), facts: facts.map(factView) };
    // Depuis son écriture, des faits ont pu changer : leurs lignes partent, les nouveaux s'ajoutent.
    const live = new Set(facts.map(row => row.id)), known = new Set(JSON.parse(saved.facts) as string[]);
    const lines = saved.body.split("\n").filter(line => [...line.matchAll(/f_[0-9a-f]+/g)].every(([id]) => live.has(id))).join("\n").trim();
    const added = list(facts.filter(row => row.trust !== "external" && !known.has(row.id)), true);
    return { subject: name, body: [lines, added].filter(Boolean).join("\n\n") || list(facts), generatedAt: saved.generated_at, facts: facts.map(factView) };
  }

  /** D'où vient la valeur d'un fait : celles qu'elle a remplacées, de la plus récente à la plus ancienne, et les faits qu'elle a réunis. */
  trace(id: unknown): { fact: BotFact; before: BotFact[]; merged: BotFact[] } {
    const fact = this.fact(id), seen = new Set([fact.id]), before: FactRow[] = [];
    const closed = (row: FactRow) => {
      const union = new Set(row.merged_from ? JSON.parse(row.merged_from) as string[] : []);
      const rows = this.store.all<FactRow>("SELECT * FROM facts WHERE superseded_by = ? ORDER BY seq DESC", row.id).filter(item => !seen.has(item.id));
      return { replaced: rows.find(item => !union.has(item.id) && item.valid_to === row.created_at), rows };
    };
    const { replaced, rows } = closed(fact);
    for (let row = replaced; row; row = closed(row).replaced) { seen.add(row.id); before.push(row); }
    return { fact: factView(fact), before: before.map(factView), merged: rows.filter(row => row !== replaced).map(factView) };
  }

  view(filter: { query?: string; subject?: string; status?: FactStatus; kind?: FactKind; essential?: boolean; offset?: number }): MemoryView {
    const status = filter.status ?? "active", offset = Math.max(0, Math.trunc(filter.offset ?? 0));
    const rows = (filter.query?.trim() ? this.search(filter.query, { statuses: [status], limit: 1000 })
      : this.store.all<FactRow>("SELECT * FROM facts WHERE status = ? ORDER BY seq DESC", status))
      .filter(row => (filter.subject === undefined || row.subject === filter.subject || row.subject.startsWith(filter.subject + "/")) && (filter.kind === undefined || row.kind === filter.kind) && (!filter.essential || row.essential === "yes"));
    return { facts: rows.slice(offset, offset + VIEW_FACTS).map(factView), total: rows.length, subjects: this.subjects(), essential: { tokens: this.essentialTokens(), limit: ESSENTIAL_TOKENS } };
  }
}
