"""Read retained output of this runtime through the existing host bridge."""
from pathlib import Path
from rlm import host_request
from rlm.repl import current_cell_id
from harness_record import record


class Repl:
    """Sorties conservées et images de ce Python. print(repl) donne l'aide-mémoire."""

    _images = False

    def _configure(self, images):
        Repl._images = images
        Repl.image.__doc__ = ("Joindre une image PNG ou JPEG à la prochaine décision depuis une cellule."
                              if images else "repl.image indisponible avec ce kernel ou ce modèle.")

    def __repr__(self):
        return ("repl : p = await repl.read('cell-3', channel='stdout', offset=0, limit=2000) relit une sortie conservée "
                "(p.text, p.next). " + ("await repl.image('capture.png') joint une image à ta prochaine décision."
                                       if self._images else "repl.image indisponible."))

    async def image(self, path):
        """Joindre une image locale au prochain appel du modèle. La relire si nécessaire."""
        return record(await host_request("repl.image", dict(path=str(Path(path).absolute()), cell=current_cell_id())))

    async def read(self, cell, channel='stdout', offset=0, limit=2000):
        """Relire une page conservée (1 à 32 768 unités UTF-16) sans réexécution.

        Canaux : stdout, stderr, result, error.ename, error.evalue, error.traceback.
        La page se lit par p.text ou p['text'] ; p.next donne l'offset suivant ou None.
        Les identifiants sont locaux à ce Python. Les 64 dernières cellules terminées restent
        lisibles jusqu'à sa fermeture ; une cellule absente ou expirée échoue explicitement.
        captureTruncated et upstreamOmitted signalent des données perdues, que cette API ne restaure pas.
        Garde les pages en Python et affiche les extraits utiles.
        """
        return record(await host_request('repl.read', dict(cell=cell, channel=channel, offset=offset, limit=limit)))


repl = Repl()
