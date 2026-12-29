// Page object des particules : deux canvas décoratifs, sans rôle ni nom, le logo derrière la page et les grains au-dessus.
import type { Locator, Page } from "playwright";

export class ParticlesView {
  readonly page: Page;

  constructor(page: Page) { this.page = page; }

  /** Canvas du logo, derrière la page. */
  get logo() { return this.page.locator("canvas.particles.sky"); }
  /** Canvas des grains, au-dessus de la page ; masqué quand rien ne vole. */
  get grains() { return this.page.locator("canvas.particles.air"); }

  /** Deux images du logo prises à une demi-seconde d'écart : est-il dessiné, a-t-il bougé ? */
  async watchLogo(): Promise<{ drawn: boolean; moved: boolean }> {
    return this.logo.evaluate(async element => {
      const canvas = element as HTMLCanvasElement;
      const picture = () => canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data;
      const before = picture();
      await new Promise(resolve => setTimeout(resolve, 500));
      const after = picture();
      return { drawn: after.some(value => value > 0), moved: before.length !== after.length || before.some((value, index) => value !== after[index]) };
    });
  }

  /** Pose la souris sur l'endroit le plus dense du logo. Rend le nombre de points à moins de 14 pixels d'elle, avant et après. */
  async pointAtLogo(): Promise<{ before: number; after: number }> {
    await this.page.mouse.move(2, 2);
    await this.page.waitForTimeout(1500);
    const count = (at?: { x: number; y: number }) => this.logo.evaluate((element, at) => {
      const canvas = element as HTMLCanvasElement, { data, width, height } = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
      const scale = width / canvas.clientWidth, near = (x: number, y: number) => {
        let lit = 0;
        for (let v = Math.max(0, Math.round((y - 14) * scale)); v < Math.min(height, (y + 14) * scale); v++) for (let u = Math.max(0, Math.round((x - 14) * scale)); u < Math.min(width, (x + 14) * scale); u++)
          if (data[(v * width + u) * 4 + 3]! > 6 && Math.hypot(u / scale - x, v / scale - y) < 14) lit++;
        return lit;
      };
      if (at) return { ...at, lit: near(at.x, at.y) };
      let best = { x: 0, y: 0, lit: 0 };
      for (let x = 14; x < canvas.clientWidth; x += 14) for (let y = 14; y < canvas.clientHeight; y += 14) { const lit = near(x, y); if (lit > best.lit) best = { x, y, lit }; }
      return best;
    }, at);
    const spot = await count();
    await this.page.mouse.move(spot.x, spot.y, { steps: 5 });
    await this.page.waitForTimeout(1000);
    return { before: spot.lit, after: (await count(spot)).lit };
  }

  /** Éclat total du logo le plus faible des `duration` millisecondes qui suivent le prochain clic, rapporté à celui qu'il a à la fin, une fois posé. */
  async dimmestLogo(duration: number): Promise<number> {
    return this.logo.evaluate(async (element, duration) => {
      const canvas = element as HTMLCanvasElement, light = () => {
        const { data } = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
        let sum = 0;
        for (let i = 3; i < data.length; i += 4) sum += data[i]!;
        return sum;
      };
      await new Promise(resolve => addEventListener("click", resolve, { once: true, capture: true }));
      const end = performance.now() + duration;
      let lowest = Infinity;
      while (performance.now() < end) {
        await new Promise(requestAnimationFrame);
        lowest = Math.min(lowest, light());
      }
      return lowest / light();
    }, duration);
  }

  /** Petit logo animé à côté du texte d'attente. */
  get waitingLogo() { return this.page.locator(".working canvas"); }

  /**
   * Part du petit logo qui change en une demi-seconde, regardé par cases de 3 pixels : un point qui glisse dans sa case ne se voit pas à l'œil.
   * Moyenne sur deux secondes.
   */
  async waitingLogoChange(): Promise<number> {
    return this.waitingLogo.evaluate(async element => {
      const canvas = element as HTMLCanvasElement, side = Math.round(3 * canvas.width / canvas.clientWidth), across = Math.ceil(canvas.width / side);
      const look = () => {
        const { data } = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height), cells = new Array<number>(across * across).fill(0);
        for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) cells[Math.floor(y / side) * across + Math.floor(x / side)]! += data[(y * canvas.width + x) * 4 + 3]!;
        return cells;
      };
      let before = look(), change = 0;
      for (let i = 0; i < 4; i++) {
        await new Promise(resolve => setTimeout(resolve, 500));
        const now = look(), total = now.reduce((sum, value) => sum + value, 0) || 1;
        change += now.reduce((sum, value, index) => sum + Math.abs(value - before[index]!), 0) / total / 4;
        before = now;
      }
      return change;
    });
  }

  /** Opacité du point le plus visible du logo, de 0 à 1. */
  async logoStrength(): Promise<number> {
    return this.logo.evaluate(element => {
      const canvas = element as HTMLCanvasElement, { data } = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
      let peak = 0;
      for (let i = 3; i < data.length; i += 4) peak = Math.max(peak, data[i]!);
      return peak / 255;
    });
  }

  /**
   * Compte, à partir de maintenant : les fois où les grains apparaissent, le plus grand nombre de grains d'une image, et les points de la
   * page qu'un canvas couvrirait à ce moment.
   */
  async recordGrains(): Promise<void> {
    await this.grains.evaluate(element => {
      const canvas = element as HTMLCanvasElement, pen = canvas.getContext("2d")!, seen = { shown: 0, most: 0, covered: 0 };
      const { clearRect, fillRect } = CanvasRenderingContext2D.prototype;
      let drawn = 0;
      Object.assign(window, { grainsSeen: seen });
      Object.assign(pen, {
        clearRect(...box: Parameters<typeof clearRect>) { drawn = 0; clearRect.apply(pen, box); },
        fillRect(...box: Parameters<typeof fillRect>) { seen.most = Math.max(seen.most, ++drawn); fillRect.apply(pen, box); },
      });
      new MutationObserver(() => {
        if (canvas.hidden) return;
        seen.shown++;
        for (let x = 5; x < innerWidth; x += 40) for (let y = 5; y < innerHeight; y += 40)
          if (document.elementFromPoint(x, y)?.matches("canvas.particles")) seen.covered++;
      }).observe(canvas, { attributeFilter: ["hidden"] });
    });
  }

  async grainsSeen(): Promise<{ shown: number; most: number; covered: number }> {
    return this.page.evaluate(() => (window as unknown as { grainsSeen: { shown: number; most: number; covered: number } }).grainsSeen);
  }

  /** À appeler avant le chargement de la page : une horloge posée après coup repart de zéro et arrête le dessin à elle seule. */
  static async prepareClock(page: Page): Promise<void> { await page.clock.install(); }

  /** Laisse passer du temps dans la page, la souris posée dessus. */
  async leaveMouse(seconds: number): Promise<void> {
    await this.page.mouse.move(600, 300);
    // Les points s'écartent de la souris avant que la page ne soit délaissée.
    await this.page.waitForTimeout(1000);
    await this.page.clock.fastForward(seconds * 1000);
  }

  async moveMouse(): Promise<void> { await this.page.mouse.move(640, 320, { steps: 4 }); }

  /** Dessins faits sur le logo pendant une demi-seconde. */
  async logoRedraws(): Promise<number> {
    return this.logo.evaluate(async element => {
      const pen = (element as HTMLCanvasElement).getContext("2d")!, { clearRect } = CanvasRenderingContext2D.prototype;
      let count = 0;
      Object.assign(pen, { clearRect(...box: Parameters<typeof clearRect>) { count++; clearRect.apply(pen, box); } });
      await new Promise(resolve => setTimeout(resolve, 500));
      Reflect.deleteProperty(pen, "clearRect");
      return count;
    });
  }

  /** Écart horizontal entre le logo et `title`, et hauteur dont le logo déborde sur lui, en pixels de la page. */
  async logoAgainst(title: Locator): Promise<{ aside: number; over: number }> {
    const box = (await title.boundingBox())!;
    const logo = await this.logo.evaluate(element => {
      const canvas = element as HTMLCanvasElement, { data } = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
      const scale = canvas.width / canvas.clientWidth;
      let left = Infinity, right = -Infinity, bottom = -Infinity;
      for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) if (data[(y * canvas.width + x) * 4 + 3]! > 40) {
        left = Math.min(left, x);
        right = Math.max(right, x);
        bottom = y;
      }
      return { middle: (left + right) / 2 / scale, bottom: bottom / scale };
    });
    return { aside: Math.abs(logo.middle - box.x - box.width / 2), over: Math.max(0, logo.bottom - box.y) };
  }

  /** Fait défiler l'accueil de quelques lignes, dans une fenêtre trop basse pour le montrer en entier. */
  async scrollHome(home: Locator): Promise<number> {
    await this.page.setViewportSize({ width: 1280, height: 480 });
    await home.hover();
    await this.page.mouse.wheel(0, 70);
    await this.page.waitForTimeout(300);
    return home.evaluate(element => element.scrollTop);
  }

  /** La pastille d'une session en cours a-t-elle des points ? */
  async workingDotDrawn(): Promise<boolean> {
    return this.page.locator(".nav-row.session .dot.live canvas").first().evaluate(element => {
      const canvas = element as HTMLCanvasElement;
      return canvas.width > 0 && canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data.some(value => value > 0);
    });
  }

  /** Opacité de la couleur du texte d'attente, tel que le navigateur le peint. */
  async waitingTextOpacity(): Promise<number> {
    return this.page.getByText("Thinking…", { exact: true }).evaluate(element => {
      const color = getComputedStyle(element).getPropertyValue("-webkit-text-fill-color");
      return Number(/^rgba\(.*, ([\d.]+)\)$/.exec(color)?.[1] ?? 1);
    });
  }
}
