"""Standard compaction on the existing host bridge; no kernel restart or local writes."""
from rlm import host_request
import json
from harness_record import record


class Compaction:
    """Principal uniquement, avec compaction active. Synthèse du contexte et relecture de ses sources. print(compaction) donne l'aide-mémoire."""

    # Un alias hérité retrouve les droits du kernel courant.
    _available = False

    def __repr__(self):
        if not self._available:
            return "compaction indisponible (réservée au principal avec compaction active)."
        return ("compaction : await compaction.status() ; await compaction.compact('éléments à garder') ; "
                "page = await compaction.sources(cursor=0, limit=8) puis await compaction.read_json(source.ref).")

    async def compact(self, instructions=None):
        """Demande une synthèse pour le prochain appel, avec une consigne facultative."""
        if instructions is not None and (not isinstance(instructions, str) or len(instructions) > 2000):
            raise ValueError("La consigne de compaction doit être un texte de 2 000 caractères au plus.")
        return record(await host_request("compaction.compact", {"instructions": instructions}))

    async def status(self):
        """Principal avec compaction active. Occupation du contexte et référence de la dernière synthèse."""
        return record(await host_request("compaction.status"))

    async def sources(self, cursor=0, limit=8):
        """Lister les sources de la session, sans aperçu de leur contenu.

        page.sources contient des entrées role et ref (id et digest) ; page.next donne le curseur suivant ou None.
        await compaction.read_json(source.ref) recharge une source sous la forme {'message': …}.
        """
        return record(await host_request("compaction.sources", {"cursor": cursor, "limit": limit}))

    async def read(self, ref, offset=0, limit=4096):
        """Lire une page de texte d'une source par sa référence id et digest. Préférer read_json."""
        return record(await host_request("compaction.read", {"ref": ref, "offset": offset, "limit": limit}))

    async def read_json(self, ref, max_chars=131072):
        """Recharger en Python le JSON complet d'une source, page par page, avec contrôles stricts.

        Plafond de 1 048 576 unités UTF-16 : une source plus grande échoue, sans troncature.
        payload = await compaction.read_json(source.ref)
        # Pour un message toolResult, payload['message']['content'] contient les blocs de texte.
        # Garde payload en Python et affiche seulement les champs utiles, avec l'id et le digest.
        """
        if (not isinstance(ref, dict) or not isinstance(ref.get('id'), str)
                or not isinstance(ref.get('digest'), str) or len(ref['digest']) != 64
                or any(c not in '0123456789abcdef' for c in ref['digest'])):
            raise ValueError("ref : référence exacte id et digest requise, telle que rendue par compaction.sources().")
        if type(max_chars) is not int or not 1 <= max_chars <= 1048576:
            raise ValueError("max_chars : 1 à 1 048 576 unités UTF-16 requis.")
        pinned = dict(id=ref['id'], digest=ref['digest'])
        pieces, offset, total = [], 0, None
        while True:
            page = await self.read(pinned, offset=offset, limit=min(8192, max_chars - offset))
            size = page.get('totalChars')
            if type(size) is not int or not 0 <= size <= max_chars:
                raise ValueError("Source plus grande que max_chars ou de taille invalide.")
            if total is None:
                total = size
            if page.get('ref') != pinned or page.get('offset') != offset or size != total:
                raise ValueError("La source a changé pendant la lecture (référence, taille ou offset).")
            fragment = page.get('text')
            if not isinstance(fragment, str):
                raise ValueError("Page de source sans texte.")
            width = len(fragment.encode('utf-16-le', 'surrogatepass')) // 2
            end = offset + width
            expected_next = end if end < total else None
            if (width > min(8192, max_chars - offset) or end > total
                    or page.get('next') != expected_next
                    or page.get('truncated') is not (expected_next is not None)
                    or (expected_next is not None and width == 0)):
                raise ValueError("Pagination de la source incomplète ou incohérente.")
            pieces.append(fragment)
            if expected_next is None:
                # JSON transport can split a surrogate pair across pages. Recombine before parsing.
                raw = ''.join(pieces).encode('utf-16-le', 'surrogatepass').decode('utf-16-le')
                return json.loads(raw)
            offset = expected_next


compaction = Compaction()
