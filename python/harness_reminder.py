"""Intentions locales au tour courant. Aucune minuterie dans le Python."""
from rlm import host_request
from rlm.repl import current_cell_id
from harness_record import record


async def _call(action, **fields):
    return record(await host_request("reminder." + action, dict(cell=current_cell_id(), **fields)))


class Reminder:
    """Rappels passifs pour toi seul, effacés en fin de demande. print(reminder) donne l'aide-mémoire."""
    __slots__ = ()

    def __repr__(self):
        return ("reminder : id = await reminder.after(calls=3, message='…') ou minutes=10 ; "
                "await reminder.every(minutes=15, count=4, message='…') ; await reminder.on_change('espace', message='…') ; "
                "await reminder.before('finish', message='…') ; await reminder.list() ; await reminder.cancel(id).")

    async def after(self, *, message, minutes=None, calls=None):
        """Avis passif à la prochaine occasion. Choisir minutes ou calls."""
        return await _call("after", message=message, minutes=minutes, calls=calls)

    async def every(self, *, minutes, count, message):
        """Avis passifs bornés. Les échéances manquées sont regroupées."""
        return await _call("every", minutes=minutes, count=count, message=message)

    async def before(self, event, *, message):
        """Point de contrôle explicite avant la remise, un seul report par agent et par tour."""
        return await _call("before", event=event, message=message)

    async def on_change(self, space, *, message, lot=None):
        """Avis unique quand la version de l'espace ou du lot change."""
        return await _call("on_change", space=space, lot=lot, message=message)

    async def list(self):
        """Lister tes rappels en attente."""
        return await _call("list")

    async def cancel(self, id):
        """Annuler un rappel par l'identifiant rendu à sa création."""
        return await _call("cancel", id=id)


reminder = Reminder()
