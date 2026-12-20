"""The main agent’s conversation with the user following this turn."""
from rlm import host_request, host_request_sync
from harness_wait import wait_request


class Question:
    def __init__(self, identifier):
        self.id = identifier

    def __reduce__(self):
        raise TypeError("This question belongs to the current turn and cannot be transferred.")

    def __repr__(self):
        return f"Question(id={self.id!r}): q.answered, q.answer, await q.wait()"

    @property
    def answer(self):
        """Get the answer or None without waiting for the user."""
        return host_request_sync("user.read", {"id": self.id})

    @property
    def answered(self):
        """True once an answer has arrived."""
        return self.answer is not None

    async def wait(self):
        """Wait for the answer. Cancelling the wait leaves the question open."""
        return await wait_request("user.wait", {"id": self.id})


class User:
    """Talk to the user following the turn. Run print(user) for a quick reference."""

    _mode = "off"

    def _configure(self, mode):
        User._mode = mode
        User.ask.__doc__ = ("Show a question and return its handle immediately. Suggested choices are optional."
                            if mode == 'interactive' else "user.ask unavailable without an interactive interface.")
        User.notify.__doc__ = ("Display an update without interrupting the turn."
                               if mode != 'off' else "user.notify unavailable without a connected interface.")

    def __repr__(self):
        if self._mode == 'off':
            return "user: user.notify and user.ask unavailable without a connected interface."
        if self._mode == 'notify':
            return "user: await user.notify('message') gives a nonblocking update. user.ask unavailable."
        return ("user: await user.notify('message') gives a nonblocking update. q = await user.ask('question', options=['A', 'B']) "
                "returns immediately. Check q.answered, q.answer or await q.wait().")

    async def ask(self, text, options=None):
        """Show a question and return its handle immediately. Suggested choices are optional."""
        return Question(await host_request("user.ask", {"text": text, "options": [] if options is None else options}))

    async def notify(self, text):
        """Display an update without interrupting the turn."""
        await host_request("user.notify", {"text": text})


user = User()
user._configure('off')
