"""Dialogue du principal avec la personne qui suit le tour."""
from rlm import host_request, host_request_sync
from harness_wait import wait_request


class Question:
    def __init__(self, identifier):
        self.id = identifier

    def __reduce__(self):
        raise TypeError("Question locale au tour, non transférable")

    def __repr__(self):
        return f"Question(id={self.id!r}) : q.answered, q.answer, await q.wait()"

    @property
    def answer(self):
        """Réponse reçue ou None, sans attendre une intervention humaine."""
        return host_request_sync("user.read", {"id": self.id})

    @property
    def answered(self):
        """Vrai dès qu'une réponse est arrivée."""
        return self.answer is not None

    async def wait(self):
        """Attendre la réponse. Annuler cette attente laisse la question ouverte."""
        return await wait_request("user.wait", {"id": self.id})


class User:
    """Dialogue avec la personne qui suit le tour. print(user) donne l'aide-mémoire."""

    _mode = "off"

    def _configure(self, mode):
        User._mode = mode
        User.ask.__doc__ = ("Afficher une question et rendre immédiatement sa poignée. Les choix sont facultatifs."
                            if mode == 'interactive' else "user.ask indisponible sans interface interactive.")
        User.notify.__doc__ = ("Afficher une information sans interrompre le tour."
                               if mode != 'off' else "user.notify indisponible sans interface connectée.")

    def __repr__(self):
        if self._mode == 'off':
            return "user : user.notify et user.ask indisponibles sans interface connectée."
        if self._mode == 'notify':
            return "user : await user.notify('message') informe sans interrompre. user.ask indisponible."
        return ("user : await user.notify('message') informe sans interrompre ; q = await user.ask('question', options=['A', 'B']) "
                "rend la main tout de suite, puis q.answered, q.answer ou await q.wait().")

    async def ask(self, text, options=None):
        """Afficher une question et rendre immédiatement sa poignée. Les choix sont facultatifs."""
        return Question(await host_request("user.ask", {"text": text, "options": [] if options is None else options}))

    async def notify(self, text):
        """Afficher une information sans interrompre le tour."""
        await host_request("user.notify", {"text": text})


user = User()
user._configure('off')
