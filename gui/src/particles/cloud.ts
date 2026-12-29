import { ARMS, BODY, EYE } from "./outline.ts";
import { sow } from "./motion.ts";
import type { Point } from "./motion.ts";

const COUNT = 8600, SIDE = 560, SPAN = 1100;
let cloud: Point[] | undefined;

/** Les points du logo, semés une fois dans son vrai contour. Sans canvas, aucun : la page se lit sans eux. */
export function logoCloud(): Point[] {
  if (cloud) return cloud;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SIDE;
  const pen = canvas.getContext("2d", { willReadFrequently: true });
  if (!pen) return cloud = [];
  const scale = SIDE / SPAN;
  // Le contour occupe 1010 × 910 : décalé pour que l'œil tombe au centre de la nage.
  pen.setTransform(scale, 0, 0, scale, -88 * scale, 34 * scale);
  for (const path of [...ARMS, BODY]) pen.fill(new Path2D(path));
  pen.globalCompositeOperation = "destination-out";
  pen.beginPath();
  pen.ellipse(EYE.x, EYE.y, EYE.width, EYE.height, 0, 0, 2 * Math.PI);
  pen.fill();
  const pixels = pen.getImageData(0, 0, SIDE, SIDE).data;
  return cloud = sow(COUNT, (x, y) => pixels[(Math.floor(y * SIDE) * SIDE + Math.floor(x * SIDE)) * 4 + 3]! > 127);
}
