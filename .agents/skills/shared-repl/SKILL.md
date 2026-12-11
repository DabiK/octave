---
name: shared-repl
description: Collaborer entre agents du Harness avec des espaces de données partagés, des listes et dictionnaires Python, et des droits par espace. Utiliser pour partager tâches, informations ou résultats entre plusieurs contextes Python.
---

# Espaces REPL partagés

Chaque agent garde son Python. `shared` donne accès aux données communes de la session selon les droits accordés par l'hôte. `shared.me` et `shared.permissions` indiquent ton identité et tes accès.

```python
async with shared('tasks', 'infos') as env:
    env.tasks.append({'title': 'Vérifier les index', 'state': 'todo'})
    env.infos['tables'] = ['users', 'courses']
```

Le principal initialise les espaces absents par affectation (`env.tasks = []`, `env.infos = {}`). Les noms commencent par une lettre et contiennent au plus 64 lettres ASCII, chiffres, `_` ou `-`. La notation `env['nom']` est aussi disponible.

À l'entrée, le bloc reçoit un instantané des seuls espaces demandés. À la sortie sans erreur, l'hôte vérifie droits et versions, puis publie tous les changements ensemble. Une exception abandonne les changements du tableau. Une valeur conservée après le bloc reste une copie locale.

Utilise les opérations Python ordinaires : affectation, indexation, `append`, `extend`, `+=`, `del`, boucles et filtres. Un simple `x = ...` reste local. `+` calcule une valeur; seule une affectation ou mutation du contenu du bloc sera publiée.

## Droits et délégation

```python
h = await task.spawn('Contribue aux tâches communes',
    access={'brief': 'read', 'tasks': 'write', 'infos': 'append'})
# task.fork accepte aussi access=...
```

- `read` : consulter seulement.
- `append` : ajouter en fin de liste ou de nouvelles clés de dictionnaire, sans modifier l'existant.
- `write` : ajouter, remplacer et supprimer, y compris les éléments imbriqués.

Sans `access`, un enfant n'a aucun accès au tableau. Il ne peut transmettre plus de droits qu'il n'en possède. Les forks restent incapables de déléguer, même avec accès à shared. Le tableau reste courant lorsqu'un fork repart d'un ancien checkpoint; ses variables privées restent celles du checkpoint.

## Concurrence et coopération

Garde les blocs courts : lis ou publie les données utiles, puis effectue calculs longs et outils à l'extérieur. Si un espace sélectionné change, la publication peut lever `SharedConflict` et ne publie rien. Ouvre un nouveau bloc, relis et réexamine l'action. Le corps n'est jamais rejoué automatiquement. Un effet extérieur déjà exécuté n'est pas annulé par un conflit.

```python
try:
    async with shared('tasks') as env:
        for row in env.tasks:
            if row.get('owner') is None:
                row['owner'] = shared.me
                row['state'] = 'doing'
                break
except SharedConflict:
    # La liste a changé : relire avant de choisir de nouveau.
    pass
```

Les champs des tâches et leur organisation sont libres. Si un champ désigne un propriétaire, respecte cette convention; le runtime vérifie les droits sur l'espace, pas le sens métier du champ. Publie les sources des observations et le hash ou la version exacte des artefacts testés. Préserve les contradictions utiles plutôt que de remplacer une preuve par une affirmation.

Dans un espace classique, la version est celle de l’espace entier. Deux ajouts indépendants à une même liste peuvent donc entrer en conflit. Pour un tableau de tâches à répartir, utilise les lots versionnés ci-dessous.

## Lots versionnés

Le principal crée un tableau de lots en choisissant un ID stable et unique par lot. Chaque valeur est un dictionnaire de données. Le tableau utilise un nom distinct des espaces classiques. Le principal peut ajouter de nouveaux lots en appelant à nouveau `create` avec des IDs inédits.

```python
await shared.lots.create('jobs', {
    'T1': {'titre': 'Vérifier les index'},
    'T2': {'titre': 'Rejouer les tests'},
})
h = await task.spawn('Prendre un lot et publier son résultat',
    access={'jobs': 'write'}, team_brief='Analyser les requêtes')
```

Le worker peut lister les états, choisir un lot disponible puis le réserver. Fais le travail coûteux après la confirmation de la réservation.

```python
available = [lot for lot in await shared.lots.list('jobs') if lot['state'] == 'available']
if available:
    lot_id = available[0]['id']
    try:
        async with shared.lots('jobs', lot_id) as lots:
            lots.reserve(lot_id)
    except SharedConflict as error:
        print(error.details)  # Relire la liste et choisir en fonction du motif.
```

- `lots[lot_id]` contient une copie des données du lot. `lots.metadata(lot_id)` donne l’ID, la version, l’état et le propriétaire vus à l’ouverture.
- L’hôte garde les versions et l’identité de l’appelant. Il vérifie la version de tous les lots sélectionnés avant de publier, y compris les lots lus pour prendre une décision. Deux blocs sur des lots distincts peuvent aboutir si leurs conditions restent valides.
- Un conflit sur un lot donne `space`, `id`, `reason`, `expectedVersion`, `currentVersion` et les métadonnées `current` observées au refus. Un bloc inconnu ou expiré demande une nouvelle lecture.
- `write` permet de modifier un lot libre ou de le réserver. Un lot réservé est modifiable par son propriétaire et le principal. `lots.release(lot_id)` le rend disponible. Le propriétaire ou le principal peut libérer le lot, y compris après la fin du worker pour le principal. Les réservations restent dans le tableau jusqu’à leur libération ou jusqu’à la fin de la session.
- Pour publier un résultat associé à un lot, modifie ses données dans un bloc court. Les changements sur plusieurs lots d’un même bloc s’appliquent ensemble. Sélectionne aussi le lot portant un éventuel quota ou une autre donnée qui conditionne l’opération.

## Coordination ciblée

`team_brief` sur `task.spawn` ou `task.fork` publie un court résumé de mission. Un agent inscrit peut échanger avec son parent et les coéquipiers inscrits auprès du même parent. Un parent peut échanger avec les enfants qu’il a inscrits. Le propriétaire indiqué par `shared.lots.list` utilise le même ID que `team.roster()`.

```python
await team.report('T1 en cours : je vérifie le plan de requête.')
# Depuis un autre agent, retrouver le propriétaire du lot et lui proposer une aide.
lot = next((row for row in await shared.lots.list('jobs') if row['id'] == 'T1'), None)
if lot:
    peer = next((row for row in await team.roster()
                 if row['id'] == lot['owner'] and row['status'] == 'running'), None)
    if peer:
        await team.send(peer['id'], 'J’ai un cas de test utile pour T1.')
messages = await team.messages()
```

Choisis le destinataire concerné et précise le lot et l’information utile. Le prochain appel modèle du destinataire peut afficher un avis avec le nombre de messages non lus et leurs heures d’arrivée en UTC. Lis `await team.messages(unread=True)` au moment utile. Chaque message retourné contient `receivedAt` et son numéro `seq`. Une lecture marque comme reçus les messages entrants effectivement retournés, même avec un filtre. `await team.messages()` donne aussi l’historique des échanges envoyés ou reçus. Utilise `after=dernier_seq` pour parcourir cet historique par pages.

Par défaut, le rappel revient tous les cinq appels modèle du destinataire tant qu’il reste des messages à lire. Les nouvelles arrivées dans une boîte qui a déjà des messages non lus rejoignent le prochain rappel. À la fin du travail, Octave peut différer une fois la remise pour proposer une dernière lecture. Si tu as déjà le nécessaire, tu peux remettre une deuxième fois. Le réglage CLI `HARNESS_TEAM_REMINDER_EVERY` change l’intervalle, et `0` conserve la consultation manuelle. Les missions, progressions et messages de l’équipe vivent le temps du tour. La vue d’équipe montre ce que les agents publient pour se coordonner.

## Valeurs et limites

Partage des listes, dictionnaires à clés texte, chaînes, booléens, nombres finis et `None`. Les entiers doivent tenir exactement sur 53 bits. Fonctions, générateurs, connexions et tâches asyncio restent locaux. Référence les gros fichiers/logs : une vue ou publication est limitée à 1 Mio et à 16 espaces par bloc. Un bloc expire après cinq minutes.

`SharedPermissionError` indique un droit insuffisant; `SharedValueError`, un nom, type ou volume invalide. Les droits concernent le tableau et ne constituent pas une sandbox du Python ou des commandes système. Ils ne retirent pas les données déjà lues.
