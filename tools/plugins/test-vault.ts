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
  async save(id: string, key: Buffer) {
    if (this.available) this.keys.set(id, Buffer.from(key));
    return this.available;
  }
  async remove(id: string) {
    if (this.available) this.keys.delete(id);
    return this.available;
  }
}
