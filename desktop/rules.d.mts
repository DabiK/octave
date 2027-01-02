// Types de rules.mjs pour les tests du dépôt (tests/app-bureau.test.ts), typés par le tsconfig racine.
export function launcherLink(value: unknown): string | undefined;
export function removedGuiOption(arg: string): boolean;
export function navigationAllowed(origin: string | undefined, url: string): boolean;
export function externalLink(url: string): string | undefined;
export function permissionAllowed(origin: string | undefined, permission: string, requesting: string, isMainFrame: boolean): boolean;
export function windowFrame(platform: NodeJS.Platform, kept?: boolean): { titleBarStyle?: "hidden"; titleBarOverlay?: { height: number }; trafficLightPosition?: { x: number; y: number } };
export function windowArgs(argv: readonly string[], defaultApp: boolean | undefined): { folder?: string; launcher: string[] };
export function bundledNode(home: string, read: (path: string) => string, exists: (path: string) => boolean, platform?: NodeJS.Platform): string | undefined;
export function bundledEnvironment(env: Record<string, string | undefined>, node: string, platform?: NodeJS.Platform): Record<string, string | undefined>;
export function findHome(env: Record<string, string | undefined>, start: string, exists: (path: string) => boolean, installed?: string): string | undefined;
export function installedCommand(script: string | undefined): { home?: string; node?: string };
export function finderEnvironment(env: Record<string, string | undefined>, user: string, installed: { node?: string }, exists: (path: string) => boolean): Record<string, string | undefined>;
export function openedFromFinder(cwd: string, env: Record<string, string | undefined>): boolean;
export function launcherFailure(code: number | null, signal: string | null, reason: string | undefined): string | undefined;
export function nodeCommand(env: Record<string, string | undefined>, exists?: (path: string) => boolean, platform?: NodeJS.Platform): string;
export function launcherProcess(platform?: NodeJS.Platform): { windowsHide: true; detached: boolean };
export function parentRunning(pid: number, platform?: NodeJS.Platform): boolean;
export function maskKey(text: unknown): string;
export function workFolder(folder: string | undefined, cwd: string): string | undefined;
/** Options de `dialog.showMessageBox`. */
export interface Box { type: string; message: string; detail: string; buttons: string[]; defaultId: number; cancelId: number }
interface ServiceState { pid?: number; startedAt?: string; windows: number; sessions: readonly { folder: string; running: boolean }[] }
export function outdatedDialog(value: unknown): Box & { choices: ("restart" | "keep" | "cancel")[] } | undefined;
export function serviceDialog(state: ServiceState | { pid?: undefined }): Box;
export function stopServiceDialog(state: ServiceState): Box;
