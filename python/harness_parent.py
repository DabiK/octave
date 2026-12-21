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

    async def send(self, text, *, reply=False):
        """Queue a message. Set reply=True to request a reply in the main chat, waking it if idle.
        Repeating the same message in one side turn returns the original receipt.
        """
        if not isinstance(reply, bool):
            raise TypeError("reply must be a boolean")
        return record(await host_request("parent.send", {"text": text, "reply": reply}))


parent = Parent()
