"""Durable schedules for the main agent. The host stores them with the session and its resumptions."""
from datetime import datetime, timezone
from zoneinfo import ZoneInfo
from rlm import host_request
from harness_record import record


async def _call(action, **fields):
    return record(await host_request("schedule." + action, fields))


def _utc(when, tz):
    if isinstance(when, str):
        when = datetime.fromisoformat(when)
    if not isinstance(when, datetime):
        raise TypeError("when must be a datetime or an ISO 8601 string such as '2026-12-24T09:00'")
    if when.tzinfo is None:
        if not tz:
            raise ValueError("Set tz='Europe/Paris' (IANA name) or give a date with a UTC offset")
        when = when.replace(tzinfo=ZoneInfo(tz))
    elif tz is not None:
        raise ValueError("Set tz only for a date without a UTC offset")
    return when.astimezone(timezone.utc).isoformat(timespec="milliseconds")


class Schedule:
    """Durable schedules that wake you with no user message. They survive the turn and session resumption.

    if_active applies when the date falls during a turn: 'hold' waits for its end, 'deliver' shows the event
    in that turn, 'discard' drops it. if_idle applies between turns: 'wake' opens a turn, 'hold' waits for
    the next one. Occurrences missed while the engine was stopped arrive as a single event with their number.
    Run print(schedule) for a quick reference.
    """
    __slots__ = ()

    # Un alias hérité retrouve les droits du kernel courant.
    _available = False

    def __repr__(self):
        if not self._available:
            return "schedule unavailable (main agent of a saved session only)."
        return ("schedule: id = await schedule.at('2026-12-24T09:00', tz='Europe/Paris', message='…') runs once. "
                "await schedule.cron('0 9 * * 1-5', tz='Europe/Paris', message='…') repeats. "
                "Options: if_active='hold'|'deliver'|'discard', if_idle='wake'|'hold'. "
                "await schedule.list(), await schedule.cancel(id).")

    async def at(self, when, *, message, tz=None, if_active='hold', if_idle='wake'):
        """Schedule one event at a future date and wake the agent then. when is a datetime or an ISO 8601 string. Set tz for a date without an offset."""
        return await _call("at", at=_utc(when, tz), message=message, if_active=if_active, if_idle=if_idle)

    async def cron(self, expression, *, tz, message, if_active='hold', if_idle='wake'):
        """Schedule a recurring event with five cron fields (minute hour day month weekday) in an explicit IANA time zone, such as every weekday at 9."""
        return await _call("cron", cron=expression, tz=tz, message=message, if_active=if_active, if_idle=if_idle)

    async def list(self):
        """List durable schedules with their next date in UTC."""
        return await _call("list")

    async def cancel(self, id):
        """Cancel a durable schedule using the id returned when it was created."""
        return await _call("cancel", id=id)


schedule = Schedule()
