import type { PluginVault } from "../../src/plugins/vault.ts";

// Un coffre neuf par démo/scénario, jamais le trousseau du poste.
export class TestVault implements PluginVault {
  available = true;
  private readonly keys = new Map<string, Buffer>();
  get size() { return this.keys.size; }
  async read(id: string) {
    const key = this.keys.get(id);
    return this.available && key ? Buffer.from(key) : undefined;
  }
  private gate?: { open: Promise<void>; release(): void };
  /** Retient l'enregistrement, comme une fenêtre du système laissée ouverte. */
  hold() { let release!: () => void; const open = new Promise<void>(done => { release = done; }); this.gate = { open, release }; }
  release() { this.gate?.release(); this.gate = undefined; }
  async save(id: string, key: Buffer) {
    await this.gate?.open;
    if (this.available) this.keys.set(id, Buffer.from(key));
    return this.available;
  }
  async remove(id: string) {
    if (this.available) this.keys.delete(id);
    return this.available;
  }
}
