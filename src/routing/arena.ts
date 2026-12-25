import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

// Arena Leaderboard Dataset (CC BY 4.0). Only fixed public queries ever leave the machine.
const sources = {
  code: ["agent_capability", "code"],
  work: ["agent_capability", "work"],
  tools: ["agent_tool_efficiency", "code"],
} as const;
export type Board = keyof typeof sources;
export const boards = Object.keys(sources) as Board[];
export interface Row {
  name: string;
  rank: number;
  date: string;
  score: number;
  lower: number;
  upper: number;
  sessions: number;
}
export interface Snapshot {
  revision: string;
  fetched: number;
  rows: Record<Board, Row[]>;
}
export type ArenaView = { data?: Snapshot; status: "fresh" | "stale" | "offline" | "disabled" };

function validate(snapshot: Snapshot): Snapshot {
  if (!/^[0-9a-f]{40}$/.test(snapshot.revision) || !Number.isFinite(snapshot.fetched) || snapshot.fetched > Date.now() + 60_000)
    throw Error("Invalid Arena snapshot");
  for (const board of boards) {
    const rows = snapshot.rows[board];
    if (
      !Array.isArray(rows) ||
      rows.length < 2 ||
      rows.length > 2000 ||
      new Set(rows.map((r) => r.name)).size !== rows.length ||
      rows.some(
        (r) =>
          typeof r.name !== "string" ||
          !r.name ||
          r.name.length > 200 ||
          !Number.isInteger(r.rank) ||
          r.rank < 1 ||
          r.rank > rows.length ||
          !/^\d{4}-\d{2}-\d{2}$/.test(r.date) ||
          ![r.score, r.lower, r.upper, r.sessions].every(Number.isFinite) ||
          r.lower > r.score ||
          r.score > r.upper ||
          r.sessions < 1,
      )
    )
      throw Error("Invalid Arena rows");
  }
  return snapshot;
}

export async function fetchArena(request = fetch): Promise<Snapshot> {
  const rows = {} as Snapshot["rows"];
  const signal = AbortSignal.timeout(12_000);
  let revision: string | undefined;
  await Promise.all(
    boards.map(async (board) => {
      const [config, category] = sources[board];
      const list: Row[] = [];
      let total: number | undefined;
      for (;;) {
        const query = new URLSearchParams({
          dataset: "lmarena-ai/leaderboard-dataset",
          config,
          split: "latest",
          where: `"category"='${category}'`,
          offset: String(list.length),
          length: "100",
        });
        const res = await request("https://datasets-server.huggingface.co/filter?" + query, { signal, redirect: "error" });
        if (!res.ok) throw Error("Arena unavailable");
        const id = res.headers.get("x-revision");
        if (!id || (revision && id !== revision)) throw Error("Inconsistent Arena revision");
        revision = id;
        const { rows: page, num_rows_total: count } = await res.json();
        if (
          !Number.isInteger(count) ||
          (total !== undefined && total !== count) ||
          count > 2000 ||
          !Array.isArray(page) ||
          !page.length ||
          page.length > 100 ||
          list.length + page.length > count
        )
          throw Error("Incomplete Arena response");
        total = count;
        for (const { row } of page) {
          if (row.category !== category) throw Error("Unexpected Arena category");
          list.push({
            name: row.model_name,
            rank: row.rank,
            date: row.leaderboard_publish_date,
            score: row.index_score,
            lower: row.index_score_ci_lower,
            upper: row.index_score_ci_upper,
            sessions: row.session_count,
          });
        }
        if (list.length === count) break;
      }
      rows[board] = list;
    }),
  );
  return validate({ revision: revision!, fetched: Date.now(), rows });
}

/** One refresh per process and cache file. A failed fetch never replaces a valid snapshot. */
const pending = new Map<string, Promise<Snapshot | undefined>>();
export class ArenaCache {
  private file: string;
  private load: () => Promise<Snapshot>;
  private last?: ArenaView;
  private retryAt = 0;
  constructor(file = join(homedir(), ".octave", "cache", "arena-v1.json"), load = fetchArena) {
    this.file = file;
    this.load = load;
  }
  async get(): Promise<ArenaView> {
    if (this.last && Date.now() < this.retryAt) return this.last;
    let old: Snapshot | undefined;
    try {
      // Lecture synchrone : deux appels simultanés trouvent le même chargement en cours.
      old = validate(JSON.parse(readFileSync(this.file, "utf8")));
    } catch {
      /* cold or damaged cache */
    }
    if (old && Date.now() - old.fetched < 86400_000) return this.keep({ data: old, status: "fresh" });
    const running = pending.get(this.file) ?? this.refresh().finally(() => pending.delete(this.file));
    pending.set(this.file, running);
    const view = running.then((data) =>
      this.keep(data ? { data, status: "fresh" } : old ? { data: old, status: "stale" } : { status: "offline" }),
    );
    // Un serveur muet ne retient pas la délégation : le dernier classement connu suffit, le nouveau sert dès son arrivée.
    return old ? { data: old, status: "stale" } : view;
  }
  private keep(view: ArenaView): ArenaView {
    this.last = view;
    this.retryAt = view.status === "fresh" ? view.data!.fetched + 86400_000 : Date.now() + 300_000;
    return view;
  }
  /** Never rejects: a caller already served by the old snapshot no longer awaits it. */
  private async refresh(): Promise<Snapshot | undefined> {
    let data: Snapshot;
    try {
      data = validate(await this.load());
    } catch {
      return undefined;
    }
    const tmp = this.file + "." + randomUUID();
    try {
      await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
      await writeFile(tmp, JSON.stringify(data), { flag: "wx", mode: 0o600 });
      await rename(tmp, this.file);
    } catch {
      await rm(tmp, { force: true }).catch(() => {});
    }
    return data;
  }
}
