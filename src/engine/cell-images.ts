import type { ReplImages } from "../repl-images.ts";
import type { EngineMessage } from "./protocol.ts";

type CellImage = Extract<EngineMessage, { type: "cell_image" }>;

/** Au-delà, les aperçus les plus anciens sont oubliés (caractères en base64) : il en reste 32 au moins. */
export const KEPT_PREVIEW_CHARS = 4 * 1024 * 1024;

/**
 * Aperçus des images jointes par `repl.image`, gardés en mémoire le temps du moteur. Ils ne passent ni par le journal
 * ni par les traces : seuls les clients connectés les reçoivent.
 */
export class CellImages {
  private readonly log: { readonly lastSeq: number; mask(text: string): string };
  private readonly publish: (frame: CellImage) => void;
  private readonly kept: { seq: number; frame: CellImage }[] = [];
  private chars = 0;
  private last = 0;

  constructor(log: CellImages["log"], publish: CellImages["publish"]) { this.log = log; this.publish = publish; }

  watch(images: ReplImages, agentId: string): void {
    images.onPreview = ({ cell, name, mimeType, data }) => {
      // Le nom vient d'un fichier, il se masque ; masquer des pixels en base64 ne ferait que les abîmer.
      const frame: CellImage = { type: "cell_image", agentId, cellId: cell, id: ++this.last, name: this.log.mask(name), mimeType, data };
      this.kept.push({ seq: this.log.lastSeq, frame });
      this.chars += data.length;
      while (this.chars > KEPT_PREVIEW_CHARS) this.chars -= this.kept.shift()!.frame.data.length;
      this.publish(frame);
    };
  }

  /**
   * Aperçus à rendre à un client qui a lu le journal jusqu'à `since`, par numéro après lequel les placer : son curseur
   * avance avec eux, et une coupure pendant la relecture n'en perd aucun. Ceux de `since` ont pu se perdre : `id` permet de les ignorer.
   */
  after(since: number): Map<number, CellImage[]> {
    const places = new Map<number, CellImage[]>();
    for (const { seq, frame } of this.kept) if (seq >= since) places.set(seq, [...places.get(seq) ?? [], frame]);
    return places;
  }
}
