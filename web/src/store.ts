import { useSyncExternalStore } from "react"
import { END } from "./data"

/* Le temps de la session : une seule source, lue par toutes les vues. */
type Play = { t: number; playing: boolean; speed: number }
let state: Play = { t: 230000, playing: false, speed: 30 }
const subs = new Set<() => void>()
const emit = () => subs.forEach((f) => f())
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f) } }

export const player = {
  get: () => state,
  setT(t: number) { state = { ...state, t: Math.max(0, Math.min(END, t)) }; emit() },
  setSpeed(speed: number) { state = { ...state, speed }; emit() },
  pause() { if (state.playing) { state = { ...state, playing: false }; emit() } },
  toggle() {
    const restart = !state.playing && state.t >= END
    state = { ...state, playing: !state.playing, t: restart ? 0 : state.t }
    emit()
    if (state.playing) loop()
  },
}

let last = 0, raf = 0
function loop() {
  cancelAnimationFrame(raf)
  last = performance.now()
  const step = (now: number) => {
    if (!state.playing) return
    const dt = now - last
    if (dt >= 33) {
      last = now
      const t = Math.min(END, state.t + dt * state.speed)
      state = { ...state, t, playing: t < END }
      emit()
    }
    if (state.playing) raf = requestAnimationFrame(step)
  }
  raf = requestAnimationFrame(step)
}

export const usePlay = () => useSyncExternalStore(subscribe, () => state)
export const useT = () => useSyncExternalStore(subscribe, () => state.t)

/* Durée d'une transition, en temps de session : n secondes réelles à la vitesse courante. */
export const rt = (sec: number) => sec * 1000 * state.speed

export const REDUCED = typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches
