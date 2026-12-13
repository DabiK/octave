const fields = ["input", "cacheRead", "cacheWrite", "output"] as const;
const formatNumber = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 6 }).format;

class UsageTotal {
  input = 0;
  cacheRead = 0;
  cacheWrite = 0;
  output = 0;
  delegated = 0;
  partial = false;
  private cost = 0;
  private priced = false;
  private estimated = false;
  private missingCost = false;

  add(value: unknown, worker: boolean, provisional: boolean): void {
    if (provisional) {
      this.partial = true;
      this.missingCost = true;
    }
    const usage = value as Record<string, unknown> | undefined;
    // Pi exclut le cache de input. reasoning et cacheWrite1h sont déjà inclus
    // respectivement dans output et cacheWrite.
    let tokens = 0;
    for (const key of fields) {
      const count = usage?.[key];
      if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) {
        this.partial = true;
        continue;
      }
      this[key] += count;
      tokens += count;
    }
    if (worker) this.delegated += tokens;
    // Les réponses interrompues peuvent contenir uniquement des zéros.
    if (!tokens || (usage?.totalTokens != null && usage.totalTokens !== tokens)) this.partial = true;

    const cost = usage?.cost as { total?: unknown; totalFromProvider?: unknown } | undefined;
    const amount = cost?.total;
    if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0 || (!amount && cost?.totalFromProvider !== true)) {
      this.missingCost = true;
    } else {
      this.cost += amount;
      this.priced = true;
      this.estimated ||= cost?.totalFromProvider !== true;
    }
  }

  private price(): string {
    if (!this.priced) return "coût inconnu";
    const amount = this.cost > 0 && this.cost < 0.000001 ? "< 0,000001" : formatNumber(this.cost);
    return (this.missingCost ? "coût partiel " : "") + (this.estimated ? "≈ " : "") + amount + " USD";
  }

  format(label: string, durationMs?: number): string {
    const input = this.input + this.cacheRead + this.cacheWrite;
    const total = input + this.output;
    const duration = durationMs === undefined ? "" : ` · ${formatNumber(Math.round(durationMs / 100) / 10)} s`;
    if (!total) return `${label} · usage inconnu${duration}`;
    const workers = this.delegated ? ` · dont ${formatNumber(this.delegated)} pour les sous-agents` : "";
    const summary = `${label} · ${formatNumber(total)} tokens${this.partial ? " · partiel" : ""}${workers} · ${this.price()}${duration}`;
    const cache = `hors cache ${formatNumber(this.input)} · cache lu ${formatNumber(this.cacheRead)} · écrit ${formatNumber(this.cacheWrite)}`;
    return `${summary}\nEntrée ${formatNumber(input)} (${cache}) · sortie ${formatNumber(this.output)}`;
  }
}

/** Un tour utilisateur couvre toutes les réponses, délégations et synthèses jusqu'au retour de l'invite. */
export class ChatUsage {
  private session = new UsageTotal();
  private turn?: UsageTotal;
  durationMs?: number;

  reset(): void { this.session = new UsageTotal(); this.turn = undefined; }
  begin(): void { this.turn = new UsageTotal(); this.durationMs = undefined; }

  add(usage: unknown, agentId: string, outcome?: unknown): void {
    if (!this.turn) return;
    // Un flux interrompu peut avoir livré des compteurs positifs avant le dernier delta.
    const provisional = outcome === "aborted" || outcome === "error" || outcome === "summary_incomplete";
    this.turn.add(usage, agentId !== "main", provisional);
    this.session.add(usage, agentId !== "main", provisional);
  }

  finish(elapsedMs?: number): string | undefined {
    if (!this.turn) return;
    const turn = this.turn;
    this.turn = undefined;
    return turn.format("Tour", this.durationMs ?? elapsedMs) + "\n" + this.session.format("Session");
  }
}
