"""Standard compaction on the existing host bridge; no kernel restart or local writes."""
from rlm import host_request
import json


class Compaction:
    async def compact(self, instructions=None):
        """Demande une synthèse pour le prochain appel, avec une consigne facultative."""
        if instructions is not None and (not isinstance(instructions, str) or len(instructions) > 2000):
            raise ValueError("La consigne de compaction doit être un texte de 2 000 caractères au plus.")
        return await host_request("compaction.compact", {"instructions": instructions})

    async def status(self):
        return await host_request("compaction.status")

    async def sources(self, cursor=0, limit=8):
        """Return {'sources': [{'role': ..., 'ref': {'id': ..., 'digest': ...}}],
        'next': cursor_or_None}. Iterate page['sources']; pass next as cursor.
        No document previews. read_json(ref) returns {'message': ...}.
        """
        return await host_request("compaction.sources", {"cursor": cursor, "limit": limit})

    async def read(self, ref, offset=0, limit=4096):
        return await host_request("compaction.read", {"ref": ref, "offset": offset, "limit": limit})

    async def read_json(self, ref, max_chars=131072):
        """Reconstruct one JSON payload in Python via strict, bounded compaction.read pages.

        Hard maximum 1,048,576 UTF-16 units; oversized sources fail, never truncate.
        payload = await compaction.read_json(source)
        # For a toolResult message: payload['message']['content'] contains text blocks.
        # Keep payload in Python; print only selected fields, plus source ID/digest.
        """
        if (not isinstance(ref, dict) or not isinstance(ref.get('id'), str)
                or not isinstance(ref.get('digest'), str) or len(ref['digest']) != 64
                or any(c not in '0123456789abcdef' for c in ref['digest'])):
            raise ValueError("Source requires an exact id+digest reference")
        if type(max_chars) is not int or not 1 <= max_chars <= 1048576:
            raise ValueError("max_chars must be 1..1048576 UTF-16 units")
        pinned = dict(id=ref['id'], digest=ref['digest'])
        pieces, offset, total = [], 0, None
        while True:
            page = await self.read(pinned, offset=offset, limit=min(8192, max_chars - offset))
            size = page.get('totalChars')
            if type(size) is not int or not 0 <= size <= max_chars:
                raise ValueError("Source exceeds recovery budget or has invalid size")
            if total is None:
                total = size
            if page.get('ref') != pinned or page.get('offset') != offset or size != total:
                raise ValueError("Source page identity/size/offset changed")
            fragment = page.get('text')
            if not isinstance(fragment, str):
                raise ValueError("Source page text required")
            width = len(fragment.encode('utf-16-le', 'surrogatepass')) // 2
            end = offset + width
            expected_next = end if end < total else None
            if (width > min(8192, max_chars - offset) or end > total
                    or page.get('next') != expected_next
                    or page.get('truncated') is not (expected_next is not None)
                    or (expected_next is not None and width == 0)):
                raise ValueError("Source pagination is incomplete or inconsistent")
            pieces.append(fragment)
            if expected_next is None:
                # JSON transport can split a surrogate pair across pages. Recombine before parsing.
                raw = ''.join(pieces).encode('utf-16-le', 'surrogatepass').decode('utf-16-le')
                return json.loads(raw)
            offset = expected_next


compaction = Compaction()
