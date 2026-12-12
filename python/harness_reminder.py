"""Intentions locales au tour courant. Aucune minuterie dans le Python."""
from rlm import host_request
from rlm.repl import current_cell_id


async def _call(action, **fields):
    return await host_request("reminder." + action, dict(cell=current_cell_id(), **fields))


class Reminder:
    __slots__ = ()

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
        return await _call("list")

    async def cancel(self, id):
        return await _call("cancel", id=id)


reminder = Reminder()
