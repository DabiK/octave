import type { ComponentChildren } from "preact";
import { Check } from "../content/icons.tsx";
import { useLayoutEffect, useRef } from "preact/hooks";

export interface SessionMenuItem {
  label: string;
  /** Pourquoi le geste est impossible pour l'instant, écrit sous son nom. */ blocked?: string;
  icon?: ComponentChildren;
  role?: "menuitemradio" | "menuitemcheckbox";
  checked?: boolean;
  danger?: boolean;
  separated?: boolean;
  run(): void;
}

export function MenuItem({ label, icon, danger, separated, role, checked, blocked, run }: SessionMenuItem) {
  return <div role="none" class={separated ? "nav-menu-section" : undefined}>
    <button class={`nav-menu-item${danger ? " danger" : ""}`} type="button" role={role ?? "menuitem"} aria-checked={checked} aria-disabled={blocked ? true : undefined} tabIndex={-1} onClick={blocked ? undefined : run}>
      {icon}{blocked ? <span>{label}<span class="nav-menu-why">{blocked}</span></span> : label}{checked && <Check size={15} />}
    </button>
  </div>;
}

export function SessionMenu({ id, title, anchor, x, y, above = false, children, onClose }: {
  id: string; title: string; anchor: HTMLElement; x: number; y: number; /** `y` est le bas du menu. */ above?: boolean; children: ComponentChildren; onClose(returnFocus?: boolean): void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useLayoutEffect(() => {
    const element = menu.current!;
    const bounds = element.getBoundingClientRect();
    element.style.left = `${Math.max(8, Math.min(x, innerWidth - bounds.width - 8))}px`;
    element.style.top = `${Math.max(8, Math.min(above ? y - bounds.height : y, innerHeight - bounds.height - 8))}px`;
    element.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });

    const outside = (event: Event) => {
      if (!(event.target instanceof Node) || element.contains(event.target)) return;
      if (event.type === "pointerdown" && anchor.hasAttribute("aria-haspopup") && anchor.contains(event.target)) return;
      close.current();
    };
    const resize = () => close.current();
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("scroll", outside, true);
    window.addEventListener("resize", resize);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("scroll", outside, true);
      window.removeEventListener("resize", resize);
    };
  }, [anchor, x, y, above]);

  return <div ref={menu} id={id} role="menu" aria-label={title} class="nav-session-menu" onContextMenu={event => event.preventDefault()} onKeyDown={event => {
    const { key } = event;
    if (key === "Tab") { onClose(true); return; }
    if (key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose(true);
      return;
    }
    if (key !== "ArrowDown" && key !== "ArrowUp" && key !== "Home" && key !== "End") return;
    event.preventDefault();
    const buttons = Array.from(event.currentTarget.querySelectorAll("button"));
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = key === "Home" ? 0 : key === "End" ? buttons.length - 1
      : (current + (key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next]?.focus();
  }}>
    {children}
  </div>;
}
