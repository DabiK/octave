export type SharedRight = "read" | "append" | "write";
type UsageCost = { total: number; totalFromProvider: boolean };
export type Usage = Partial<CallUsage> & { totalTokens?: number };
type CallUsage = { input: number; output: number; cacheRead: number; cacheWrite: number; cost?: UsageCost };
export type Agent = {
  id: string; name: string; parent: string | null; objective: string; start: number | null; end: number | null;
  status: string | null; result: string; files: string[]; model?: string | null; objLen?: number;
  kind?: "spawn" | "fork"; base?: string; access?: Record<string, SharedRight>; depth?: number; usage?: Usage; calls?: number;
  teamBrief?: string; variables?: string[]; variablesUnavailable?: true;
};
export type Definition = [string, "v" | "f"];
export type Cell = {
  a: string; id: string; s: number; e: number | null; status: string; label: string; code: string;
  len: number; vars: Definition[]; out: number; err: boolean; last: number;
};
export type Call = { a: string; s: number; e: number | null; id: string | null; stop: string | null; u?: CallUsage };
export type CityData = {
  session: string; date: string; model: string | null; end: number; cancelAt: number | null;
  agents: Agent[]; cells: (Cell & { e: number })[]; calls: (Call & { e: number })[];
  convo: { t: number; who: "vous" | "principal"; text: string; len?: number }[];
  checkpoints?: { t: number; agent: string; name: string }[];
  shared?: { t: number; agent: string; spaces: string[]; versions: Record<string, number>; cell?: string; bytes?: Record<string, number> }[];
  messages?: { seq: number; t: number; from: string; to: string; text: string; delivered: number | null }[];
  window?: number; windowSource?: "journal" | "catalogue";
};

