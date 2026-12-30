// Lecture des réponses du service : chaque champ est vérifié, un élément mal formé est écarté, jamais deviné.
// Les types viennent des contrats (gui/*-contract.ts) ; un champ ajouté ou renommé là-bas fait échouer le contrôle de types.

class Malformed extends Error {}
export type Read<T> = (value: unknown) => T;
export const refuse = (): never => { throw new Malformed("Invalid response from the Octave service."); };
export const text: Read<string> = value => typeof value === "string" ? value : refuse();
export const flag: Read<boolean> = value => typeof value === "boolean" ? value : refuse();
export const number: Read<number> = value => typeof value === "number" && Number.isFinite(value) ? value : refuse();
export const record = (value: unknown): Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : refuse();
export const maybe = <T>(read: Read<T>): Read<T | undefined> => value => value === undefined || value === null ? undefined : read(value);
/** Toutes les valeurs d'un type : en oublier une ne passe pas le contrôle de types. */
export const word = <T extends string>(all: Record<T, true>): Read<T> => value => typeof value === "string" && Object.hasOwn(all, value) ? value as T : refuse();
/** Un élément mal formé est écarté, pas deviné. */
export const list = <T>(read: Read<T>): Read<T[]> => value => Array.isArray(value) ? value.flatMap(item => {
  try { return [read(item)]; } catch (cause) { if (cause instanceof Malformed) return []; throw cause; }
}) : refuse();
export const shape = <T>(fields: { [K in keyof T]-?: Read<T[K]> }): Read<T> => value => {
  const source = record(value), out: Record<string, unknown> = {};
  for (const key of Object.keys(fields) as (keyof T & string)[]) {
    const read = fields[key](source[key]);
    if (read !== undefined) out[key] = read;
  }
  return out as T;
};
/** Choix de la forme par un champ : `type` d'un déclencheur, `op` d'une opération. */
export const either = <T, K extends keyof T & string>(key: K, forms: Record<T[K] & string, Read<T>>): Read<T> => value => {
  const name = record(value)[key];
  return typeof name === "string" && Object.hasOwn(forms, name) ? forms[name as T[K] & string](value) : refuse();
};
export const only = <T extends string | true>(value: T): Read<T> => found => found === value ? value : refuse();
