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

La première version valide une version par espace : deux ajouts indépendants peuvent entrer en conflit. Regroupe les changements qui doivent rester cohérents dans un même bloc. Il n'y a pas de notification automatique; relis les espaces utiles à la prochaine étape.

## Valeurs et limites

Partage des listes, dictionnaires à clés texte, chaînes, booléens, nombres finis et `None`. Les entiers doivent tenir exactement sur 53 bits. Fonctions, générateurs, connexions et tâches asyncio restent locaux. Référence les gros fichiers/logs : une vue ou publication est limitée à 1 Mio et à 16 espaces par bloc. Un bloc expire après cinq minutes.

`SharedPermissionError` indique un droit insuffisant; `SharedValueError`, un nom, type ou volume invalide. Les droits concernent le tableau et ne constituent pas une sandbox du Python ou des commandes système. Ils ne retirent pas les données déjà lues.
