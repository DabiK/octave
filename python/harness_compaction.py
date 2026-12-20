"""Standard compaction on the existing host bridge; no kernel restart or local writes."""
from rlm import host_request
import json
from harness_record import record


class Compaction:
    """Main agent only, with compaction enabled. Summarize context and reread its sources. Run print(compaction) for a quick reference."""

    # Un alias hérité retrouve les droits du kernel courant.
    _available = False

    def __repr__(self):
        if not self._available:
            return "compaction unavailable (main agent only, with compaction enabled)."
        return ("compaction: await compaction.status(), await compaction.compact('what to keep'). "
                "page = await compaction.sources(cursor=0, limit=8), then await compaction.read_json(source.ref).")

    async def compact(self, instructions=None):
        """Request a summary at the next model call, optionally with instructions."""
        if instructions is not None and (not isinstance(instructions, str) or len(instructions) > 2000):
            raise ValueError("Compaction instructions must be a string of at most 2,000 characters.")
        return record(await host_request("compaction.compact", {"instructions": instructions}))

    async def status(self):
        """Main agent only, with compaction enabled. Get context usage and the reference to the latest summary."""
        return record(await host_request("compaction.status"))

    async def sources(self, cursor=0, limit=8):
        """List session sources without previewing their contents.

        Each entry in page.sources has a role and a ref (id and digest). page.next is the next cursor or None.
        await compaction.read_json(source.ref) reloads a source as {'message': …}.
        """
        return record(await host_request("compaction.sources", {"cursor": cursor, "limit": limit}))

    async def read(self, ref, offset=0, limit=4096):
        """Read one page of source text by id and digest. Prefer read_json for a complete source."""
        return record(await host_request("compaction.read", {"ref": ref, "offset": offset, "limit": limit}))

    async def read_json(self, ref, max_chars=131072):
        """Load the complete source JSON into Python one page at a time, checking each page.

        Sources larger than 1,048,576 UTF-16 code units fail without truncation.
        payload = await compaction.read_json(source.ref)
        # For a toolResult, payload['message']['content'] contains the text blocks.
        # Keep payload in Python and print only the fields you need, along with the id and digest.
        """
        if (not isinstance(ref, dict) or not isinstance(ref.get('id'), str)
                or not isinstance(ref.get('digest'), str) or len(ref['digest']) != 64
                or any(c not in '0123456789abcdef' for c in ref['digest'])):
            raise ValueError("ref must contain the exact id and digest returned by compaction.sources().")
        if type(max_chars) is not int or not 1 <= max_chars <= 1048576:
            raise ValueError("max_chars must be between 1 and 1,048,576 UTF-16 code units.")
        pinned = dict(id=ref['id'], digest=ref['digest'])
        pieces, offset, total = [], 0, None
        while True:
            page = await self.read(pinned, offset=offset, limit=min(8192, max_chars - offset))
            size = page.get('totalChars')
            if type(size) is not int or not 0 <= size <= max_chars:
                raise ValueError("Source exceeds max_chars or has an invalid size.")
            if total is None:
                total = size
            if page.get('ref') != pinned or page.get('offset') != offset or size != total:
                raise ValueError("Source changed while reading (reference, size or offset).")
            fragment = page.get('text')
            if not isinstance(fragment, str):
                raise ValueError("Source page has no text.")
            width = len(fragment.encode('utf-16-le', 'surrogatepass')) // 2
            end = offset + width
            expected_next = end if end < total else None
            if (width > min(8192, max_chars - offset) or end > total
                    or page.get('next') != expected_next
                    or page.get('truncated') is not (expected_next is not None)
                    or (expected_next is not None and width == 0)):
                raise ValueError("Source pagination is incomplete or inconsistent.")
            pieces.append(fragment)
            if expected_next is None:
                # JSON transport can split a surrogate pair across pages. Recombine before parsing.
                raw = ''.join(pieces).encode('utf-16-le', 'surrogatepass').decode('utf-16-le')
                return json.loads(raw)
            offset = expected_next


compaction = Compaction()
