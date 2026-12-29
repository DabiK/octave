"""Memory, goals and outbox of a persistent agent. The host stores them outside the session and stamps their origin."""
from datetime import datetime
from rlm import host_request
from harness_record import record

NAMES = ('memory', 'goals', 'outbox')


async def _call(action, **fields):
    return record(await host_request("bot." + action, fields))


def _date(when):
    if when is None or isinstance(when, str):
        return when
    if isinstance(when, datetime):
        if when.tzinfo is None:
            raise ValueError("Give a date with a UTC offset, such as '2026-12-24T09:00+01:00'")
        return when.isoformat(timespec="seconds")
    raise TypeError("Dates must be a datetime or an ISO 8601 string such as '2026-12-24T09:00+01:00'")


class _Facade:
    __slots__ = ()
    # Un alias hérité retrouve les droits du kernel courant.
    _available = False
    _help = ""

    def __repr__(self):
        return self._help if self._available else f"{type(self).__name__.lower()} unavailable (main session of a persistent agent only)."


class Memory(_Facade):
    """Lasting facts that outlive this conversation. Each fact keeps its date, its origin and its past values."""
    __slots__ = ()
    _help = ("memory: f = await memory.note('one lasting fact', about='octave/service', kind='preference'|'decision'|'fact'|'lesson'|'person', essential=False). "
             "facts = await memory.search('words', about=None, limit=8, history=False) is a list. page = await memory.read('subject') has page.body and page.facts. await memory.subjects(), "
             "await memory.replace(f.id, 'new value'), await memory.forget(f.id).")

    async def note(self, text, *, about, kind='fact', essential=False):
        """Keep one short, self-contained fact. about is a path such as 'octave/service'. essential=True proposes it for the memory you always see; the person decides."""
        return await _call("memory.note", text=text, about=about, kind=kind, essential=essential)

    async def replace(self, id, text, *, essential=False):
        """Give a fact its new value. The old value stays in the history."""
        return await _call("memory.replace", id=id, text=text, essential=essential)

    async def forget(self, id):
        """Remove a fact that is wrong or no longer useful. The person can restore it."""
        return await _call("memory.forget", id=id)

    async def search(self, query, *, about=None, limit=8, history=False):
        """List the facts that match these words, closest first. history=True also returns replaced and archived facts."""
        return await _call("memory.search", query=query, about=about, limit=limit, history=history)

    async def read(self, about):
        """Read everything known about one subject: r.body and r.facts."""
        return await _call("memory.read", about=about)

    async def subjects(self):
        """List the subjects and their number of facts."""
        return await _call("memory.subjects")


class Goals(_Facade):
    """Long-running goals. The person defines, accepts and closes them. You propose them, record evidence and plan the next step."""
    __slots__ = ()
    _help = ("goals: await goals.list(), await goals.get(id), await goals.propose('title', done_when='observable criterion', why='', deadline=None, limits=None, review='daily'|'weekly'|'monthly', budget=5), "
             "await goals.log(id, 'what was obtained', source='where to check it'), await goals.next(id, 'next step', at='2026-12-24T09:00+01:00'), "
             "await goals.wait(id, 'what blocks it'), await goals.claim_done(id, 'proof').")

    async def list(self):
        """List open goals."""
        return await _call("goals.list")

    async def get(self, id):
        """Read a goal with its evidence log, newest first."""
        return await _call("goals.get", id=id)

    async def propose(self, title, *, done_when, why='', deadline=None, limits=None, review='weekly', budget=5):
        """Suggest a goal to the person. It starts only once they accept it. budget is the number of turns allowed between two reviews."""
        return await _call("goals.propose", title=title, done_when=done_when, why=why, deadline=_date(deadline), limits=limits, review=review, budget=budget)

    async def log(self, id, text, *, source=None):
        """Record evidence: what was obtained and where to check it."""
        return await _call("goals.log", id=id, text=text, source=source)

    async def next(self, id, text, *, at=None):
        """Plan the next step. With at, a turn opens on that date to do it."""
        return await _call("goals.next", id=id, text=text, at=_date(at))

    async def wait(self, id, text):
        """Say what blocks the goal."""
        return await _call("goals.wait", id=id, text=text)

    async def claim_done(self, id, proof):
        """Say that the done criterion is met, with the proof. The person confirms."""
        return await _call("goals.claim", id=id, proof=proof)


class Outbox(_Facade):
    """Messages to the person or to the outside. The host sends them, sometimes after the person's approval."""
    __slots__ = ()
    _help = ("outbox: m = await outbox.send('text') notifies the person in Octave. await outbox.send('text', to='channel') sends it outside. "
             "await outbox.status(m.id) gives waiting, sending, sent, rejected, failed or unknown. await outbox.channels() lists the destinations.")

    async def send(self, text, *, to='gui', title=None):
        """Ask the host to send a message. m.status is 'waiting' while the person has not approved it. Never send secrets."""
        return await _call("outbox.send", text=text, to=to, title=title)

    async def status(self, id):
        """Read what happened to a message. 'unknown' means the send was cut: check the destination, do not send it again blindly."""
        return await _call("outbox.status", id=id)

    async def channels(self):
        """List the names of the destinations the person enabled."""
        return await _call("outbox.channels")


memory, goals, outbox = Memory(), Goals(), Outbox()


def _enable():
    _Facade._available = True
