// Le Mac est le seul client SSH. Même entre deux serveurs, aucun serveur ne reçoit les accès de l'autre.
import { randomUUID } from "node:crypto";
import { createReadStream, mkdtempSync, realpathSync, rmSync, statfsSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { send, settle, Uncertain } from "../../bin/move.ts";
import type { MoveResult, MoveSteps, ReturnChoice } from "../../bin/move.ts";
import type { MovePlan } from "../../gui/server-contract.ts";
import { PLATFORM } from "../resume-notice.ts";
import type { ExportRequest, Survey } from "./export.ts";
import { download, newFolder, prepareSessions } from "./incoming.ts";
import type { Download } from "./incoming.ts";
import { resumeThere } from "./mark.ts";
import { lookup, remember } from "./origin.ts";
import type { Origin } from "./origin.ts";
import { PREFIX, PROTOCOL } from "./receive.ts";
import type { Aborted, Hello } from "./receive.ts";
import { checkDestination, reconcile, returnFilter, RollbackFailed } from "./reconcile.ts";
import { ConnectionLost, Remote, requireMoveSupport } from "./ssh.ts";
import { pack } from "./tar.ts";

/** Le serveur source garde la copie et publie une marque idempotente avant que la destination ne devienne exécutable. */
async function handoff(source: Remote, request: ExportRequest, commit: () => Promise<string>): Promise<string> {
  try {
    try { await source.run("depart", request, { always: true }); }
    catch (error) {
      if (!(error instanceof ConnectionLost)) throw error;
      await source.run("depart", request, { always: true });
    }
    return await commit();
  } catch (error) {
    if (error instanceof Uncertain) throw error;
    if (error instanceof RollbackFailed) throw new Uncertain(`${error.message} The session on ${source.host} stays marked as moved. Check both computers before continuing.`);
    try { await source.run("revoke", request, { always: true }); }
    catch { throw new Uncertain(`Could not confirm the release of the session on ${source.host}. Check that computer before continuing.`); }
    throw error;
  }
}

async function relay(source: Remote, target: Remote, hello: Hello, operation: ExportRequest, survey: Survey,
  received: Download, steps: MoveSteps, origin?: Origin): Promise<MoveResult> {
  const { project, files, saved } = received, { request } = survey, { signal, say } = steps;
  request.folder = hello.folder;
  request.managed = true;
  const staging = join(dirname(request.folder), PREFIX + randomUUID());
  const abort = () => target.run<Aborted>("abort", { folder: request.folder, inside: request.inside, session: request.session }, { staging, always: true });
  let settled;
  try {
    say(`Preparing the project on ${target.host}…`);
    await target.run("open", request, { staging, hold: true });
    if (request.git) await target.run("code", createReadStream(join(dirname(project), "bundle")), { staging });
    if (files.length) await send(target, "files", "Files", pack(project, files, signal), staging, steps, survey.plan.bytes);
    say("Sending the session…");
    await send(target, "session", "Session", pack(saved.root, saved.files, signal), staging, steps, saved.bytes);
    signal?.throwIfAborted();
    const destination = join(request.folder, request.inside);
    if (origin) remember(steps.service, target.host, destination, origin);
    settled = await handoff(source, { ...operation, folder: destination }, async () => {
      const result = await settle(target, staging, request, abort);
      if (result.remains) say(`A temporary folder remains on ${target.host}: ${staging}`);
      return result.folder;
    });
  } catch (error) {
    if (!(error instanceof Uncertain)) await abort().catch(() => say(`A temporary folder may remain on ${target.host}: ${staging}`));
    throw error;
  }
  return { host: target.host, folder: settled, resume: saved.id, shown: settled,
    command: resumeThere({ host: target.host, folder: settled, command: hello.command }, saved.id) };
}

async function receiveHere(source: Remote, operation: ExportRequest, survey: Survey, received: Download, steps: MoveSteps,
  display: MovePlan, destination: string, origin?: Origin): Promise<MoveResult | undefined> {
  const { environment, signal, service, say } = steps, { project, saved } = received;
  const choice: ReturnChoice = {};
  const review = origin && await reconcile(origin.root, origin.directory, project, survey.plan.left.map(item => item.path), { environment, service, inside: origin.inside });
  if (origin && review) {
    const { changes, conflicts, worktree } = review;
    const returnTo = { folder: origin.root, changes, details: review.details, conflicts, ...(worktree ? { worktree } : {}) };
    const notices = review.excluded.length ? [`Protected paths are excluded: ${review.excluded.join(", ")}. A tracked file left out of a separate worktree appears deleted there. The original stays intact.`] : [];
    if (!await steps.review({ ...display, notices, left: [], returnTo }, () => { throw new Error("Files have already been received."); }, choice)) return;
    if (conflicts.length && !choice.worktree && !choice.overwriteConflicts) throw new Error("Choose how to resolve the conflicts first.");
    if (!lookup(service, source.host, operation.cwd, survey.lineage, environment)) throw new Error("The original session changed during the review.");
  }
  signal?.throwIfAborted();
  if (!origin) checkDestination(destination, survey.request.inside, { environment, service }, project);
  say("Restoring the session…");
  const folder = await handoff(source, { ...operation, folder: "Local computer" }, async () => {
    signal?.throwIfAborted();
    if (origin && review) {
      const root = await review.apply(choice.worktree === true, choice.overwriteConflicts === true, signal,
        target => prepareSessions(received, target, origin.inside, environment, origin));
      return join(root, origin.inside);
    }
    if (newFolder(destination) !== destination) throw new Error("The destination changed during the move.");
    const sessions = await prepareSessions(received, project, survey.request.inside, environment, undefined, destination);
    try { signal?.throwIfAborted(); sessions.publish(); }
    finally { await sessions.close(); }
    return join(destination, survey.request.inside);
  });
  return { host: "", folder, resume: saved.id, command: "", shown: folder };
}

export async function moveFrom(sourceHost: string, host: string, asked: string, steps: MoveSteps): Promise<MoveResult | undefined> {
  requireMoveSupport();
  const { signal, cwd, service, environment, say } = steps;
  const source = new Remote(sourceHost, signal, steps.ssh), target = host ? new Remote(host, signal, steps.ssh) : undefined;
  const operation: ExportRequest = { cwd, asked, host, transfer: randomUUID(), include: [] };
  let temporary: string | undefined;
  try {
    say(`Connecting to ${sourceHost}…`);
    await source.connect();
    await target?.connect();
    let hello: Hello | undefined, survey: Survey, origin: Origin | undefined, display: MovePlan, destination = "";
    for (;;) {
      say("Checking and saving the remote session…");
      survey = await source.run<Survey>("survey", operation);
      const { name, plan, model, lineage } = survey;
      if (!name || name === "." || name === ".." || basename(name) !== name) throw new Error("Invalid remote project name.");
      origin = lookup(service, sourceHost, cwd, lineage, environment);
      if (origin && origin.inside !== survey.request.inside) throw new Error("The original project's folder layout changed.");
      hello = target && await target.run<Hello>("hello", { name, model });
      if (hello && (hello.protocol !== PROTOCOL || !isAbsolute(hello.folder))) throw new Error("Update Octave on both computers before moving this session.");
      const disk = statfsSync(tmpdir()), free = disk.bavail * disk.bsize;
      if (survey.bytes * 1.1 > Math.min(free, hello?.free ?? free)) throw new Error("There is not enough free space for this move.");
      const notices = [...plan.notices, "Only continue sessions from a server you trust. Restoring Python can run code from that server."];
      if (hello && !hello.model) notices.push(`${model} is not connected on ${host}.`);
      if (origin && !target) notices.push("Next, review file changes. Your original project stays untouched until you confirm. Remote commits and staging remain with the project on the server.");
      // Le serveur ne peut ni suggérer un chemin local, ni fournir son propre état de revue.
      display = { ...plan, session: survey.request.session, host, folder: hello?.folder ?? origin?.root ?? destination,
        free: hello?.free ?? free, platform: hello?.platform ?? PLATFORM, notices };
      delete display.returnTo;
      if (origin && !target) {
        const canReturn = returnFilter(origin.root, origin.directory, { environment, service });
        const excluded = plan.left.filter(item => !canReturn(item.path));
        if (excluded.length) notices.push(`Protected paths are excluded from the return: ${excluded.map(item => item.path).join(", ")}.`);
        display.left = plan.left.filter(item => canReturn(item.path));
      }
      if (!target && !origin && !destination) display.returnTo = { folder: "", changes: [], conflicts: [] };
      const choice: ReturnChoice = {}, selected = new Set<string>();
      if (!await steps.review(display, paths => {
        for (const path of paths) {
          if (!display.left.some(item => item.path === path)) throw new Error("Select a file from the review.");
          selected.add(path);
        }
        return display;
      }, choice)) return;
      if (!target && !origin && !destination) destination = newFolder(choice.to);
      if (!selected.size) break;
      operation.include.push(...selected); // Une nouvelle revue inventorie les dossiers ajoutés sur la source.
    }
    operation.fingerprint = survey.fingerprint;
    signal?.throwIfAborted();
    if (destination) checkDestination(destination, "", { environment, service });
    temporary = realpathSync(mkdtempSync(join(destination ? dirname(destination) : tmpdir(), PREFIX)));
    say(`Receiving the project and session from ${sourceHost}…`);
    let last = 0;
    const received = await download(source, operation, survey, temporary, bytes => {
      if (Date.now() - last > 100) { last = Date.now(); steps.sending?.("Files", bytes); }
    });
    if (target && hello) return await relay(source, target, hello, operation, survey, received, steps, origin);
    return await receiveHere(source, operation, survey, received, steps, display, destination, origin);
  } finally {
    await Promise.all([source.close(), target?.close()]);
    if (temporary) try { rmSync(temporary, { force: true, recursive: true }); }
    catch { say(`A temporary folder remains on this computer: ${temporary}`); }
  }
}
