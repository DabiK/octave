"""Reminders belong to the current turn and use no Python timers."""
from rlm import host_request
from rlm.repl import current_cell_id
from harness_record import record


async def _call(action, **fields):
    return record(await host_request("reminder." + action, dict(cell=current_cell_id(), **fields)))


class Reminder:
    """Private, passive reminders that expire at the end of the request. Run print(reminder) for a quick reference."""
    __slots__ = ()

    # Un alias hérité retrouve les droits du kernel courant.
    _available = False

    def __repr__(self):
        if not self._available:
            return "reminder unavailable (reminders disabled)."
        from harness_shared import shared
        change = "await reminder.on_change('space', message='…') on an authorized space, " if shared.permissions else ""
        return ("reminder: id = await reminder.after(calls=3, message='…') or use minutes=10. "
                "await reminder.every(minutes=15, count=4, message='…'), " + change +
                "await reminder.before('finish', message='…'), await reminder.list(), await reminder.cancel(id).")

    async def after(self, *, message, minutes=None, calls=None):
        """Show a passive notice at the next opportunity. Specify minutes or calls."""
        return await _call("after", message=message, minutes=minutes, calls=calls)

    async def every(self, *, minutes, count, message):
        """Schedule a fixed number of passive notices. Missed notices are combined."""
        return await _call("every", minutes=minutes, count=count, message=message)

    async def before(self, event, *, message):
        """Request a check before submission. Each agent can defer submission once per turn."""
        return await _call("before", event=event, message=message)

    async def on_change(self, space, *, message, lot=None):
        """Send one notice when the space or lot version changes. Requires shared access."""
        return await _call("on_change", space=space, lot=lot, message=message)

    async def list(self):
        """List your pending reminders."""
        return await _call("list")

    async def cancel(self, id):
        """Cancel a reminder using the id returned when it was created."""
        return await _call("cancel", id=id)


reminder = Reminder()
