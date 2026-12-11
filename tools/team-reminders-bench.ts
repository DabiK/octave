import { TeamMailbox } from "../src/team-mailbox.ts";
import type { TeamMember, TeamMessage } from "../src/team-mailbox.ts";

const member = (id: string): TeamMember => ({ id, name: id, brief: "Validation synthétique", status: "running" });
const totalCalls = 12;

/** Fixed worker schedule. The scripted reader consults the inbox after a final checkpoint. */
function run(remindEvery: number) {
  const mailbox = new TeamMailbox(remindEvery);
  const notifications: { call: number; kind: string; pending: number }[] = [];
  for (let call = 1; call <= totalCalls; call++) {
    if (call === 2 || call === 4) {
      mailbox.handle("peer", [member("worker")], true, { type: "team.send", to: "worker", text: `indice-${call}` });
    }
    const notice = mailbox.notice("worker");
    if (notice) notifications.push({ call, kind: notice.kind, pending: notice.pending });
  }
  // The worker attempts to finish at call 12 without consulting the inbox.
  const deferred = mailbox.deferFinish("worker") > 0;
  const finalNotice = deferred ? mailbox.notice("worker") : undefined;
  if (finalNotice) notifications.push({ call: totalCalls + 1, kind: finalNotice.kind, pending: finalNotice.pending });
  const read = finalNotice
    ? mailbox.handle("worker", [member("peer")], true, { type: "team.messages", unread: true }) as TeamMessage[] : [];
  return { remindEvery, notifications, afterReadNotice: mailbox.notice("worker") ?? null, retrieved: read.map(message => message.seq) };
}

console.log(JSON.stringify({ kind: "scripted-mailbox-replay", workloadCalls: totalCalls, runs: [0, 1, 2, 5].map(run) }, null, 2));
