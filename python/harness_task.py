"""Task handoff and foreground completion waits on the existing host bridge."""
import json
import math
import re
import reprlib
import unicodedata
from pathlib import Path
from rlm import host_request, RLMSpawnHandle
from rlm.repl import current_cell_id
import harness_fork
from harness_record import Record, record
from harness_wait import wait_request


# Plus grand délai d'une minuterie Node (environ 24 jours), en secondes entières. Au-delà, attendre sans timeout.
_MAX_WAIT_SECONDS = 2_147_483

_NAME_STOP_WORDS = set('a au aux avec ce ces d dans de des du en et la le les l ou pour sur un une the and of to in for objectif'.split())


def _worker_name(objective):
    normalized = unicodedata.normalize('NFKD', objective).casefold().replace('œ', 'oe').replace('æ', 'ae')
    ascii_words = ''.join(char for char in normalized if not unicodedata.combining(char))
    words = [word for word in re.findall('[a-z0-9]+', ascii_words) if word not in _NAME_STOP_WORDS]
    parts = []
    for word in words[:4]:
        if parts and len('-'.join([*parts, word])) > 24:
            break
        parts.append(word[:24])
    return '-'.join(parts) or 'tache'


def _selector(target):
    selector = target if isinstance(target, str) else getattr(target, 'rlm_child_id', None)
    if not isinstance(selector, str):
        raise TypeError("Cible attendue : la poignée rendue par task.spawn ou task.fork, ou le nom d'un enfant listé par task.list().")
    return selector


def _short(value, limit=160):
    text = reprlib.repr(value)
    return text if len(text) <= limit else text[:limit - 3] + '...'


def _excerpt(text, limit, field):
    """Texte entier s'il est court, sinon son début, sa longueur et le champ à lire en entier."""
    if len(text) <= limit:
        return repr(text)
    return f'{text[:limit]!r}… [{len(text)} caractères : r.{field}]'


class Remise(Record):
    """Remise d'un enfant. Champs transmissibles : status, artifact, checks, remaining.

    r.name, r.error, r.answer_text et r.duration_ms décrivent l'enfant et restent hors de la remise :
    await task.finish(r) ne transmet que les quatre champs. Ils se lisent aussi par r['error'] ou r.get('error').
    status vaut done, partial ou blocked (déclaré par l'enfant), running, error, cancelled, ou unstructured
    pour une réponse libre lisible dans r.answer_text.
    print(r) montre aussi r.error quand il existe, et le début de r.answer_text pour une réponse libre.
    """
    _extra_fields = ('name', 'error', 'answer_text', 'duration_ms')
    # Une affectation r.note = … reste un attribut : elle n'ajoute jamais de champ à la remise.
    __setattr__ = object.__setattr__
    __delattr__ = object.__delattr__

    def __init__(self, row):
        status = row['status']
        result = row['result'] if status == 'done' else None
        if result is None:
            super().__init__(status='unstructured' if status == 'done' else status,
                             artifact=None, checks=[], remaining=[])
        else:
            super().__init__((field, result[field]) for field in ('status', 'artifact', 'checks', 'remaining'))
        # Métadonnées en attributs réels : elles ne voyagent pas avec task.finish(r).
        for name, key in (('name', 'session_name'), ('error', 'error'), ('answer_text', 'answer_text'), ('duration_ms', 'duration_ms')):
            setattr(self, name, row[key])

    def __missing__(self, key):
        # r['error'] et r.get('error') lisent la métadonnée sans l'ajouter aux champs transmis.
        if key in self._extra_fields and key in vars(self):
            return vars(self)[key]
        raise KeyError(key)

    def get(self, key, default=None):
        """Lire un champ ou une métadonnée (name, error, answer_text, duration_ms), sinon default."""
        try:
            return self[key]
        except KeyError:
            return default

    def __repr__(self):
        extra = ''
        if self.error:
            extra += f', error={_excerpt(self.error, 400, "error")}'
        if self.status == 'unstructured' and self.answer_text:
            extra += f', answer_text={_excerpt(self.answer_text, 200, "answer_text")}'
        return (f'Remise(status={self.status!r}, artifact={_short(self.artifact)}, '
                f'checks={reprlib.repr(self.checks)}, remaining={reprlib.repr(self.remaining)}{extra})')


class Soumission(Record):
    """Retour de await task.finish(…) : la remise soumise (status, artifact, checks, remaining) et pending.

    pending=True : remise acceptée. Elle part à la fin du lot de cellules si toutes réussissent ;
    sinon elle est annulée et le parent reçoit status='error' avec la raison dans r.error.
    pending=False : remise différée (boîte d'équipe ou rappel de fin) : lire message, puis rappeler task.finish.
    """
    __slots__ = ()

    def __repr__(self):
        fields = [f'pending={self.pending!r}', f'status={self.status!r}', f'artifact={_short(self.artifact)}',
                  f'checks={reprlib.repr(self.checks)}', f'remaining={reprlib.repr(self.remaining)}']
        fields += [f'{key}={value!r}' for key, value in self.items() if key not in
                   ('pending', 'status', 'artifact', 'checks', 'remaining')]
        return f'Soumission({", ".join(fields)})'


def _task_handle(solo):
    # Une référence copiée par dill doit redonner la façade du kernel destinataire.
    return solo_task if solo else task


class TaskLifecycle:
    """Demande et remise de cet agent : await task.request(), await task.finish(dict(status=…, artifact=…, checks=[…], remaining=[…]))."""

    def __repr__(self):
        return ("task : await task.request() relit la demande, await task.finish(dict(status='done', artifact=…, checks=[…], remaining=[…])) "
                "remet le travail en fin de cellule et rend la Soumission (r.pending). Détail : help(task.finish).")

    def __reduce__(self):
        if self is task or self is solo_task:
            return (_task_handle, (self is solo_task,))
        return super().__reduce__()

    async def finish(self, result):
        """Remettre un objet JSON avec status (done, partial ou blocked), artifact, checks et remaining.
        La copie est immédiate. Rend une Soumission : r.status, r.artifact… et r.pending.
        La remise part si tout le lot de cellules réussit : termine la cellule par cet appel.
        """
        copied = json.loads(json.dumps(result, allow_nan=False))
        reply = await host_request('task.finish', {'cell': current_cell_id(), 'result': copied})
        fields = {'pending': reply['pending'], **{key: copied[key] for key in ('status', 'artifact', 'checks', 'remaining')}}
        fields.update((key, value) for key, value in reply.items() if key != 'pending')
        return Soumission(fields)

    async def request(self):
        """Relire la demande exacte du tour ou la mission de cet agent."""
        return await host_request('task.request')


class ManagerTask(TaskLifecycle):
    """Lancer des workers vierges et suivre ses enfants directs. print(task) résume les opérations."""

    _workers = """  r = await task.run('mission')                  worker vierge, attend sa Remise
  h = await task.spawn('mission')                worker vierge en parallèle, puis r = await task.wait(h)"""
    _tracking = """  await task.list()                              enfants directs et statuts ; task.collect(h) lit sans attendre
  task.steer(h, '…'), task.follow_up(h, '…') avec keep=True, task.cancel(h), task.delete(h)
Remise : r.status, r.artifact, r.checks, r.remaining ; r.error en cas d'échec, r.answer_text pour une réponse libre.
Remettre ton propre travail : await task.finish(dict(status='done', artifact=…, checks=[…], remaining=[…])) en fin de cellule ;
il rend la Soumission (r.pending) ; une erreur dans le lot annule la remise.
Détail d'une méthode : help(task.spawn)."""

    def __repr__(self):
        return "task — déléguer à des feuilles :\n" + self._workers + "\n" + self._tracking

    async def spawn(self, objective=None, *, scope=None, deliverable=None, success=None, partial=None,
                    constraints=None, name=None, model=None, thinking=None, access=None, team_brief=None, cwd=None, keep=False, authorize=None):
        """Démarrer un agent avec un Python neuf et rendre sa poignée sans attendre.

        Sans objectif, transmettre la demande exacte. Modèle et effort hérités par défaut.
        keep=True conserve le worker pour task.follow_up pendant la demande et occupe une place.
        cwd choisit un dossier existant, relatif au dossier initial du parent ou absolu.
        Choisir team_brief dès le lancement pour rendre la mission visible à l’équipe.
        access={'donnees': 'read'} accorde la lecture dans la limite de tes droits shared.permissions.

        authorize(action) est un filtre facultatif du principal, pour spawn, run et fork.
        Sandbox compatible obligatoire si fourni. Seul True autorise, dans les limites de l’hôte.
        Sans filtre, un enfant de la VM Gondolin modifie son dossier et accède au web public.
        Un enfant filtré n'a pas decide : ses données sortiraient par l'hôte, hors de son filtre.
        La fonction (def ou async def) est copiée au lancement et exécutée côté hôte dans un Python
        dédié, pas dans ton REPL. Au-delà de 2 s par décision, le filtre cesse de donner des accords.
        Utilise une fonction autonome, rapide et sans effets de bord, sans secret ni appel à task.
        Fichier : action.type == 'filesystem', action.path est un PurePosixPath invité
        écrit avec les noms du disque (sur macOS, .ENV arrive en .env),
        action.operation vaut exactement 'read', 'stat', 'list' ou 'write' ; toute modification
        (écrire, tronquer, créer, supprimer, renommer, lier, dossiers, droits) vaut 'write'. Liens et renommages :
        action.old_path et action.new_path si disponibles. HTTP : action.type == 'http',
        action.method, action.origin et action.pathname. Aucun contenu, en-tête ou paramètre de requête.
        Exemple :
            def authorize(action):
                return (action.type == 'filesystem' and not action.path.name.startswith('.env')
                        and action.operation in {'read', 'stat', 'list'})
            h = await task.spawn('Analyse le projet', authorize=authorize)
        """
        if objective is None:
            objective = await self.request()
        if not isinstance(objective, str) or not objective.strip():
            raise ValueError('objective : texte non vide requis.')
        if model is not None and (not isinstance(model, str) or not model.strip()):
            raise ValueError('model : omettre pour hériter, ou donner un sélecteur listé par task.models().')
        fields = [('Périmètre', scope), ('Livrable / format', deliverable), ('Critères de réussite', success),
                  ('Retour partiel ou bloqué légitime', partial), ('Contraintes', constraints)]
        if any(v is not None and (not isinstance(v, str) or not v.strip()) for _, v in fields):
            raise ValueError('scope, deliverable, success, partial, constraints : omettre ou donner un texte non vide.')
        additions = [f'{k}: {v}' for k, v in fields if v is not None]
        # A minimal request goes through verbatim; preserve the old labelled contract when supplied.
        prompt = '\n\n'.join([f'Objectif: {objective}', *additions]) if additions else objective
        options = dict(name=name, access=access, team_brief=team_brief, model=model, thinking=thinking)
        data = {'prompt': prompt, 'kwargs': {k: v for k, v in options.items() if v is not None}, 'keep': keep}
        if authorize is not None:
            from harness_authorize import encode
            data['authorize'] = encode(authorize)
        if cwd is not None:
            data['cwd'] = str(cwd)
        if name is None:
            data['defaultName'] = _worker_name(objective)
        payload = await host_request('task.spawn', data)
        return RLMSpawnHandle(payload['rlm_child_id'], payload['name'], Path(payload['session_dir']), payload['model'])

    async def models(self, query='', limit=8):
        """Chercher les modèles configurés. Utiliser model=m.selector au lancement."""
        payload = await host_request('task.models', {'query': query, 'limit': limit})
        return record(payload['models'])

    async def list(self):
        """Lister les enfants directs avec leur nom, modèle et statut de mission, sans leurs livrables."""
        payload = await host_request('task.list')
        return record(payload['children'])

    async def run(self, objective=None, **options):
        """Lancer puis attendre un agent. Options et droits de spawn (help(task.spawn)), et remise de wait."""
        return await self.wait(await self.spawn(objective, **options))

    async def follow_up(self, target, text):
        """Relancer un enfant déjà attendu avec keep=True. Attendre à nouveau avec task.wait."""
        return record(await host_request('task.follow_up', {'target': _selector(target), 'text': text}))

    async def steer(self, target, text):
        """Corriger la mission d'un enfant actif à sa prochaine décision."""
        return record(await host_request('task.steer', {'target': _selector(target), 'text': text}))

    async def cancel(self, target):
        """Arrêter cet enfant et ses descendants, garder la remise consultable."""
        return Remise(await host_request('task.cancel', {'target': _selector(target)}))

    async def delete(self, target):
        """Arrêter et retirer un enfant. Rendre sa dernière remise avant de l’oublier."""
        return Remise(await host_request('task.delete', {'target': _selector(target)}))

    async def collect(self, targets=None):
        """Lire les remises disponibles sans attendre. Un enfant actif a le statut running."""
        return await self._remises('task.collect', targets)

    async def wait(self, targets=None, *, timeout=None):
        """Attendre la remise. Sans timeout, task.wait attend la remise sans limite, même pour un worker long.
        timeout en secondes rend l’état courant à expiration (running si l’enfant travaille encore), sans l’arrêter.
        Une cible donne une Remise, plusieurs ou aucune donnent une liste.
        Lire r.status et r.artifact. Pour une réponse libre (unstructured), lire r.answer_text.
        En cas d’échec, lire r.error.
        """
        if timeout is None:
            return await self._remises('task.wait', targets)
        if type(timeout) not in (int, float) or not 0 <= timeout <= _MAX_WAIT_SECONDS:
            raise ValueError(f'timeout : durée en secondes de 0 à {_MAX_WAIT_SECONDS} (24 jours) requise. '
                             'Sans timeout, task.wait attend la remise, même longue.')
        return await self._remises('task.wait', targets, timeout_ms=math.ceil(timeout * 1000))

    async def _remises(self, operation, targets, **options):
        single = targets is not None and not isinstance(targets, (list, tuple))
        selected = [targets] if single else targets
        selectors = [_selector(target) for target in selected] if selected is not None else []
        request = wait_request if operation == 'task.wait' else host_request
        payload = await request(operation, {'targets': selectors, **options})
        results = [Remise(row) for row in payload['results']]
        return results[0] if single else results


class Task(ManagerTask):
    """Déléguer depuis Python. print(task) donne l'aide-mémoire, help(task.spawn) le détail d'une méthode.

    Worker vierge (regard neuf, tâche indépendante) : task.run attend, task.spawn rend une poignée.
    Branche (l'enfant a besoin de ce que tu as déjà établi) : task.fork, réservé au principal.
    Toute poignée ou tout nom d'enfant sert de cible à wait, collect, steer, follow_up, cancel et delete.
    Les retours se lisent par r.champ ou r['champ'] ; print(r) montre leurs champs.
    """

    _filter = ""

    def __repr__(self):
        return "task — déléguer :\n" + self._workers + self._filter + """
  h = await task.fork('mission')                 branche avec cette conversation et tes variables (principal seul)
  h = await task.fork('mission', workspace='isolated')   puis task.diff(h), task.merge(h) ou task.discard(h)
""" + self._tracking

    async def checkpoint(self, name):
        """Figer la conversation et les variables sous un nom pour un prochain fork."""
        if not isinstance(name, str) or not name.strip():
            raise ValueError('name : texte non vide requis.')
        snapshot = harness_fork.snapshot()
        try:
            payload = await host_request('task.checkpoint', {'name': name, 'snapshot': snapshot})
        except BaseException:
            harness_fork.shutil.rmtree(snapshot['directory'], ignore_errors=True)
            raise
        return record(payload)

    async def fork(self, objective, *, at=None, name=None, access=None, team_brief=None, workspace='shared', authorize=None):
        """Copier la conversation et le Python du principal, maintenant ou au checkpoint at.
        La branche ne délègue pas. access, team_brief et authorize ont le même sens que pour spawn.
        Voir help(task.spawn). Le filtre ne retire pas les données déjà héritées par la branche.
        workspace='isolated' copie le projet Git au moment du fork, même avec at.
        Après wait, utiliser diff puis merge ou discard avant la fin du tour.
        Les noms non copiés figurent dans la liste skipped de la poignée.
        """
        if not isinstance(objective, str) or not objective.strip():
            raise ValueError('objective : texte non vide requis.')
        if workspace not in ('shared', 'isolated'):
            raise ValueError("workspace : 'shared' ou 'isolated' requis.")
        if at is not None and not isinstance(at, str):
            at = at.name
        if authorize is not None:
            from harness_authorize import encode
            authorize = encode(authorize)
        snapshot = harness_fork.snapshot() if at is None else None
        args = {'objective': objective, 'at': at, 'workspace': workspace, 'snapshot': snapshot, 'access': access if access is not None else {}}
        if authorize is not None:
            args['authorize'] = authorize
        if name is None:
            args['defaultName'] = _worker_name(objective)
        else:
            args['name'] = name
        if team_brief is not None:
            args['team_brief'] = team_brief
        try:
            payload = await host_request('task.fork', args)
        except BaseException:
            if snapshot:
                harness_fork.shutil.rmtree(snapshot['directory'], ignore_errors=True)
            raise
        return record(payload)

    async def diff(self, target):
        """Lire le patch Git de la branche isolée terminée, depuis sa création."""
        return await host_request('task.diff', {'target': _selector(target)})

    async def merge(self, target):
        """Appliquer le patch au parent sans indexer, puis retirer la copie. Un conflit la conserve."""
        return record(await host_request('task.merge', {'target': _selector(target)}))

    async def discard(self, target):
        """Supprimer la copie de travail de la branche isolée terminée sans toucher au parent."""
        return record(await host_request('task.discard', {'target': _selector(target)}))


class Team:
    """Échanges entre agents visibles de la session. print(team) donne l'aide-mémoire."""
    _report = False

    def _configure(self, report):
        Team._report = report

    def __repr__(self):
        return ("team : await team.roster() liste les pairs (champ id), await team.send(id, 'texte') écrit à un pair actif, "
                "await team.messages(unread=True) lit ta boîte. "
                + ("await team.report('progression') publie ton avancement." if self._report else "team.report indisponible."))

    async def roster(self):
        """Lister les agents visibles et leur progression. Utiliser le champ id pour écrire à un pair."""
        return record(await host_request('team.roster'))

    async def report(self, text):
        """Publier sa progression si la mission a été lancée avec team_brief."""
        return record(await host_request('team.report', {'text': text}))

    async def send(self, target, text):
        """Écrire à un agent visible et actif par identifiant ou poignée."""
        return record(await host_request('team.send', {'to': _selector(target), 'text': text}))

    async def messages(self, peer=None, *, after=0, unread=False):
        """Lire les échanges, éventuellement avec un pair, après une séquence ou non lus."""
        return record(await host_request('team.messages', {
            'peer': _selector(peer) if peer is not None else None, 'after': after, 'unread': unread,
        }))


_spawn_doc = ManagerTask.spawn.__doc__
_fork_doc = Task.fork.__doc__


def bind_task(role, authorize, sandbox):
    """Un rôle par kernel. Adapter la documentation sans changer le protocole hôte."""
    global task
    if role == 'solo':
        task = solo_task
    else:
        facade = {'main': Task, 'manager': ManagerTask, 'leaf': TaskLifecycle}[role]
        if type(task) is not facade:
            task = facade()
    # Les signatures restent celles du protocole, y compris en cas de refus.
    Task.fork.__doc__ = _fork_doc
    if authorize:
        Task._filter = "\n  authorize=fonction sur spawn, run et fork    filtre facultatif du principal, help(task.spawn)"
        ManagerTask.spawn.__doc__ = _spawn_doc
    else:
        Task._filter = ""
        reason = "réservé au principal" if role != 'main' else "lanceur sans filtre"
        ManagerTask.spawn.__doc__ = _spawn_doc.partition("        authorize(action)")[0] + f"        authorize indisponible ({reason})."
        Task.fork.__doc__ = _fork_doc + f"\n        authorize indisponible ({reason})."
    if sandbox:
        ManagerTask.spawn.__doc__ += "\n        cwd doit rester dans le projet. L’enfant ne peut pas déléguer."
    return task


team = Team()
solo_task = TaskLifecycle()
task = Task()
