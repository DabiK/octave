// Icône de l'app : le symbole d'Octave (assets/octave-logo.png, sans le mot « Octave ») centré sur un carré clair aux coins
// arrondis, dans la grille des icônes macOS (1024 px, carré utile de 824 px). Écrit icon/octave.png, puis icon/octave.icns
// avec sips et iconutil. À relancer si le logo change : node desktop/icon/make-icon.mjs (macOS, après npm run setup:browser).
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const here = import.meta.dirname, repo = resolve(here, "..", "..");
// Le Chromium du dépôt (npm run setup:browser) dessine l'icône sur un canevas : aucune dépendance de plus.
process.env.PLAYWRIGHT_BROWSERS_PATH ??= join(repo, ".harness-state", "browsers");
const { chromium } = await import("playwright");

const logo = `data:image/png;base64,${readFileSync(join(repo, "assets", "octave-logo.png")).toString("base64")}`;
const browser = await chromium.launch({ channel: "chromium" });
let png;
try {
  const page = await browser.newPage();
  png = await page.evaluate(async source => {
    const image = new Image();
    image.src = source;
    await image.decode();
    const scratch = document.createElement("canvas");
    scratch.width = image.width;
    scratch.height = image.height;
    const pixels = scratch.getContext("2d");
    pixels.drawImage(image, 0, 0);
    const { data, width, height } = pixels.getImageData(0, 0, image.width, image.height);
    const ink = (x, y) => data[(y * width + x) * 4 + 3] > 128;
    const inked = Array.from({ length: height }, (_, y) => { for (let x = 0; x < width; x++) if (ink(x, y)) return true; return false; });
    // Le mot est sous le symbole, après la plus large bande vide de la moitié basse.
    let gap = { start: height, length: 0 };
    for (let y = Math.floor(height / 2), start = -1; y < height; y++) {
      if (!inked[y] && start < 0) start = y;
      if (inked[y] && start >= 0) { if (y - start > gap.length) gap = { start, length: y - start }; start = -1; }
    }
    const top = inked.indexOf(true), bottom = gap.start - 1;
    let left = width, right = 0;
    for (let y = top; y <= bottom; y++) for (let x = 0; x < width; x++) if (ink(x, y)) { left = Math.min(left, x); right = Math.max(right, x); }
    const symbol = { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };

    const size = 1024, inset = 100, body = 824, radius = 185, glyph = 620;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const context = canvas.getContext("2d");
    context.save();
    context.shadowColor = "rgba(0, 0, 0, 0.28)";
    context.shadowBlur = 24;
    context.shadowOffsetY = 10;
    context.beginPath();
    context.roundRect(inset, inset, body, body, radius);
    const fill = context.createLinearGradient(0, inset, 0, inset + body);
    fill.addColorStop(0, "#ffffff");
    fill.addColorStop(1, "#f1efea");
    context.fillStyle = fill;
    context.fill();
    context.restore();
    context.lineWidth = 2;
    context.strokeStyle = "rgba(0, 0, 0, 0.06)";
    context.stroke();
    const scale = Math.min(glyph / symbol.width, glyph / symbol.height);
    const drawn = { width: symbol.width * scale, height: symbol.height * scale };
    context.imageSmoothingQuality = "high";
    context.drawImage(image, symbol.x, symbol.y, symbol.width, symbol.height, (size - drawn.width) / 2, (size - drawn.height) / 2, drawn.width, drawn.height);
    return canvas.toDataURL("image/png");
  }, logo);
} finally {
  await browser.close();
}

const out = join(here, "octave.png");
writeFileSync(out, Buffer.from(png.replace(/^data:image\/png;base64,/, ""), "base64"));
// Jeu d'icônes macOS : chaque taille et son double, de 16 à 512 px (1024 pour 512@2x).
const work = mkdtempSync(join(tmpdir(), "octave-icone-")), iconset = join(work, "octave.iconset");
mkdirSync(iconset);
try {
  for (const size of [16, 32, 128, 256, 512]) for (const [suffix, pixels] of [["", size], ["@2x", size * 2]])
    execFileSync("sips", ["-z", String(pixels), String(pixels), out, "--out", join(iconset, `icon_${size}x${size}${suffix}.png`)], { stdio: "ignore" });
  execFileSync("iconutil", ["--convert", "icns", iconset, "--output", join(here, "octave.icns")]);
} finally {
  rmSync(work, { recursive: true, force: true });
}
process.stdout.write(`Icons written to ${out} and ${join(here, "octave.icns")}\n`);
