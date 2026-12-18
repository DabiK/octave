// Types de state.mjs pour la commande octave (bin/) et les tests du dépôt, typés par le tsconfig racine.
export type PackagedState = "current" | "stale" | "absent" | "unsupported";
export const APP_FILES: readonly string[];
export function electronBinary(desktop: string): string | undefined;
export function dependenciesReady(desktop: string): boolean;
export function packagedApp(desktop: string, platform?: string, arch?: string): { state: PackagedState; binary?: string };
export function windowAvailable(desktop: string, platform?: string, arch?: string): boolean;
