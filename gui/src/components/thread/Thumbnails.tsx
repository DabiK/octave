import { createContext } from "preact";
import { useContext, useId, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { CellImage } from "../../store/state.ts";
import { Close } from "../content/icons.tsx";

/** Agrandit une image. Tenue par le fil : la ligne d'où elle vient peut se replier pendant qu'on la regarde. */
export const ViewImage = createContext<(image: CellImage) => void>(() => {});

/**
 * Images jointes pour le modèle. `limit` : au bout d'une ligne, les dernières seulement, avec le compte des autres.
 * Sur une ligne étroite, le style ne laisse que la dernière, et le compte qui va avec.
 */
export function Thumbnails({ images = [], limit = Infinity }: { images?: CellImage[]; limit?: number }) {
  if (!images.length) return null;
  const capped = limit < Infinity, hidden = images.length - limit;
  return (
    <div class={`thumbs ${capped ? "capped" : ""}`} role="group" aria-label="Images for the model">
      {hidden > 0 && <span class="step-facts wide">+{hidden}</span>}
      {capped && images.length > 1 && <span class="step-facts narrow">+{images.length - 1}</span>}
      {images.slice(-limit).map(image => <Thumbnail key={image.id} image={image} />)}
    </div>
  );
}

function Thumbnail({ image }: { image: CellImage }) {
  const [hovered, setHovered] = useState(false);
  const view = useContext(ViewImage), anchor = `--image-${useId()}`;
  return <>
    <button type="button" class="thumb" aria-label={`Enlarge ${image.name}`} aria-haspopup="dialog" style={{ anchorName: anchor }}
      onPointerEnter={event => setHovered(event.pointerType === "mouse")} onPointerLeave={() => setHovered(false)}
      onClick={() => { setHovered(false); view(image); }}><img alt="" src={image.src} /></button>
    {hovered && <ImageCard image={image} anchor={anchor} />}
  </>;
}

/** Au survol : l'image en plus grand et son nom, au-dessus de tout pour ne rien déplacer ni être coupée par le fil. */
function ImageCard({ image, anchor }: { image: CellImage; anchor: string }) {
  const card = useRef<HTMLElement>(null);
  useLayoutEffect(() => { card.current!.showPopover(); }, []);
  return (
    <figure ref={card} popover="manual" class="image-card" aria-hidden="true" style={{ positionAnchor: anchor }}>
      <img alt="" src={image.src} />
      <figcaption class="ellipsis">{image.name}</figcaption>
    </figure>
  );
}

/** Image agrandie : un clic n'importe où, Échap ou le bouton la ferment. */
export function ImageDialog({ image, onClose }: { image: CellImage; onClose(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  return (
    <dialog ref={dialog} class="image-dialog" aria-label={image.name} onClick={onClose} onCancel={event => { event.preventDefault(); onClose(); }}
      // Échap ne ferme que l'image, pas les panneaux qui l'écoutent sur la page.
      onKeyDown={event => { if (event.key === "Escape") event.stopPropagation(); }}>
      <img alt={image.name} src={image.src} />
      <div class="image-caption"><span class="ellipsis">{image.name}</span><button type="button" class="icon-btn" aria-label="Close image"><Close /></button></div>
    </dialog>
  );
}
