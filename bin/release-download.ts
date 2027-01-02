// Dernière version publiée d'Octave : son identité, puis son archive vérifiée. Lancé en processus court par `octave update`, qui attend la réponse.
//   node bin/release-download.ts latest
//   node bin/release-download.ts fetch <commit> <dossier>
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { copyFile, mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

/** Celles de GitHub, ou un autre dossier pour essayer une version avant de la publier (OCTAVE_RELEASE_URL, https: ou file:). */
export const RELEASES = "https://github.com/DabiK/octave/releases/latest/download";
export function releaseBase(environment: NodeJS.ProcessEnv): string {
  const base = (environment.OCTAVE_RELEASE_URL?.trim() || RELEASES).replace(/\/+$/, "");
  if (!/^(https|file):\/\//.test(base)) throw new Error("OCTAVE_RELEASE_URL must start with https:// or file://.");
  return base;
}
export const archiveName = (platform = process.platform as string, arch = process.arch as string) => `octave-${platform}-${arch}.tar.gz`;

async function save(url: string, path: string) {
  if (url.startsWith("file:")) return void await copyFile(fileURLToPath(url), path);
  const response = await fetch(url, { signal: AbortSignal.timeout(30 * 60_000) });
  if (!response.ok || !response.body) throw new Error(`The download answered HTTP ${response.status}.`);
  await pipeline(Readable.fromWeb(response.body as import("node:stream/web").ReadableStream), createWriteStream(path));
}

export interface Latest { version: string; commit: string }
export async function latestRelease(base: string, folder: string): Promise<Latest> {
  await mkdir(folder, { recursive: true });
  const path = join(folder, "latest.json");
  await save(`${base}/latest.json`, path);
  const { version, commit } = JSON.parse(await readFile(path, "utf8"));
  if (typeof version !== "string" || !/^[\w.-]{1,40}$/.test(version) || !/^[0-9a-f]{40}$/.test(commit)) throw new Error("The published release is not readable.");
  return { version, commit };
}

/** Télécharge, compare l'empreinte publiée, puis seulement extrait. Rend le dossier de la version. */
export async function fetchRelease(base: string, commit: string, folder: string, name = archiveName()): Promise<string> {
  if ((await latestRelease(base, folder)).commit !== commit) throw new Error("A newer version was published in the meantime. Check for updates again.");
  const archive = join(folder, name), sums = join(folder, "SHA256SUMS");
  await save(`${base}/SHA256SUMS`, sums);
  const expected = (await readFile(sums, "utf8")).split("\n").map(line => line.trim().split(/\s+\*?/)).find(([, file]) => file === name)?.[0];
  if (!expected) throw new Error(`No version of Octave is published for ${process.platform} ${process.arch}.`);
  await save(`${base}/${name}`, archive);
  const hash = createHash("sha256");
  await pipeline(createReadStream(archive), hash);
  if (hash.digest("hex") !== expected) throw new Error("The downloaded file does not match its published checksum. Nothing was installed. Try again.");
  // Le tar de Windows, pas celui de Git Bash, qui prendrait « C: » pour une machine distante.
  const tar = process.platform === "win32" ? join(process.env.SystemRoot || "C:/Windows", "System32/tar.exe") : "tar";
  const result = spawnSync(tar, ["-xzf", archive, "-C", folder], { stdio: ["ignore", "ignore", "pipe"], encoding: "utf8", windowsHide: true });
  if (result.error || result.status !== 0) throw new Error("The downloaded file could not be unpacked. Check the free space on this disk.");
  await rm(archive, { force: true });
  return join(folder, "octave");
}

if (import.meta.main) {
  const [action, ...rest] = process.argv.slice(2);
  try {
    const base = releaseBase(process.env);
    if (action === "latest" && rest[0]) console.log(JSON.stringify(await latestRelease(base, rest[0])));
    else if (action === "fetch" && rest[0] && rest[1]) console.log(JSON.stringify({ stage: await fetchRelease(base, rest[0], rest[1]) }));
    else process.exitCode = 2;
  } catch (error) {
    // Une panne de réseau n'a pas de phrase à elle : `fetch failed` n'aiderait personne.
    const text = error instanceof Error && !(error instanceof TypeError) && !("code" in error) ? error.message : "Could not reach the Octave releases. Check your connection and try again.";
    console.log(JSON.stringify({ error: text })); process.exitCode = 1;
  }
}
