"""Ask a stronger model for advice on the work in progress."""
import asyncio
import json
import os
from rlm import file_guard, host_request
from harness_record import record


def load_session(directory):
    """Load the audited agent's session, given to an advisor and its workers."""
    with file_guard.suppress(), open(os.path.join(directory, 'session.json'), encoding='utf-8') as source:
        return record(json.load(source))


def _text(handoff):
    advice = handoff.answer_text if handoff.status == 'unstructured' else handoff.artifact
    if isinstance(advice, dict) and set(advice) == {'answer'}:
        advice = advice['answer']
    if advice in (None, '', {}, []):
        raise RuntimeError(f"Advisor {handoff.model} returned no advice (status {handoff.status}). Continue without it.")
    if not isinstance(advice, str):
        advice = json.dumps(advice, ensure_ascii=False, indent=2)
    if handoff.remaining:
        advice += '\n\nNot verified by the advisor: ' + '; '.join(str(item) for item in handoff.remaining)
    return advice


# Keeps each stop alive through a second cancellation of its call.
_stopping = set()


async def _stop(admission):
    from harness_task import task
    try:
        await task.cancel((await admission)['rlm_child_id'])
    except RuntimeError:
        pass  # The host refused the advisor or already forgot it.


class Advise:
    """Ask your advisor, a worker meant to be stronger than you that reads your full session. Run print(advise) for a quick reference.

    advice = await advise('question') returns text. See help(advise.__call__) for details.
    """

    # Model selected by the host for this agent, None when it cannot consult one.
    _advisor = None

    def _configure(self, advisor):
        self.__class__._advisor = advisor

    def __repr__(self):
        if self._advisor is None:
            return "advise unavailable. The advisor is off, its model has no access or this agent cannot delegate."
        return f"advise — get advice from your advisor, {self._advisor}" + """
  advice = await advise('question')      returns text. Display it with print(advice)
The advisor reads your session (messages, code and retained output) and the project files. It does not see your Python
variables. Put any data it needs in the question. On failure, RuntimeError is raised and you can continue without it.
Workers that can delegate inherit your advisor. For them, task.spawn and task.run accept advisor='provider/model' or
advisor='off'. See help(advise.__call__) for details."""

    async def __call__(self, question):
        """Start the advisor on a frozen copy of your session, wait for it and return its advice as text.

        Private reasoning and known secrets are removed from the copy. The advisor counts toward the child agent limit.
        Cancelling this call stops the advisor. A new user message only interrupts the wait with RuntimeError: the advisor
        keeps running, and await task.wait(name) returns its handoff. Find its name with await task.list().
        """
        if not isinstance(question, str) or not question.strip():
            raise ValueError('question must be nonempty text.')
        from harness_task import task
        # asyncio.wait never cancels what it waits for: a call cancelled before its reply still learns which advisor to stop.
        admission = asyncio.ensure_future(host_request('task.advise', {'question': question}))
        try:
            await asyncio.wait([admission])
            handoff = await task.wait(admission.result()['rlm_child_id'])
        except asyncio.CancelledError:
            stopping = asyncio.ensure_future(_stop(admission))
            _stopping.add(stopping)
            stopping.add_done_callback(_stopping.discard)
            await asyncio.wait([stopping])
            raise
        if handoff.status in ('error', 'cancelled'):
            raise RuntimeError(f"Advisor {handoff.model} failed. {handoff.error or 'It was cancelled.'} You can also continue without it.")
        return _text(handoff)


advise = Advise()
