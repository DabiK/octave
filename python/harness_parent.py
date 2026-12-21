"""The ephemeral chat's bridge to its own parent session."""
from rlm import host_request
from harness_record import record


class Parent:
    async def status(self):
        """Return session_id, activity and the latest message sequence number."""
        return record(await host_request("parent.status", {}))

    async def messages(self, *, after=0):
        """Read up to 20 public messages after a sequence number, oldest first."""
        return record(await host_request("parent.messages", {"after": after}))

    async def send(self, text):
        """Queue a message without waking the parent. Returns queued and id.
        Repeating the same message in one side turn returns the original receipt.
        """
        return record(await host_request("parent.send", {"text": text}))


parent = Parent()
