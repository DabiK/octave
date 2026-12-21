# Routage expérimental des workers

Dans cette branche, les sessions lancées par Octave avec les sous-agents activés disposent du routage. Les clients embarqués peuvent injecter un `WorkerRouter` dans `AgentSession.start`. Sans routeur, ils conservent l'héritage. Voir les essais avec [DeepSeek sur six missions courtes](validation/routage-jev.md) et [Astra sur trois missions multi-fichiers](validation/routage-astra.md).

```python
h = await task.spawn("Regrouper les erreurs du fichier build.log par type")
print(h.model, h.routing)
r = await task.wait(h)
print(r.model, r.routing, r.status)
r = await task.run("Examiner le diff", model="opencode-go/deepseek-v4.1-flash")
```

Le parent reçoit une ligne en fin de cellule, même si le handle est affecté sans `print`. Les métadonnées expliquent le choix (`automatic`, `inherited`, `explicit`), sa raison et, le cas échéant, la compétence, la confiance, le score, le rang et la révision. Elles restent en dehors des quatre champs de la remise. Un modèle explicite contourne le classement et JEV. Un sélecteur explicite invalide provoque une erreur. Les forks gardent leur fonctionnement habituel.

## Choix automatique

1. Octave recense les modèles de chat auxquels la connexion donne accès. Il écarte les offres « contributor », les profils désactivés et les prix nuls ou inconnus. Un fournisseur ajouté à Octave entre dans ce catalogue dès que Pi le rend disponible. Une entrée JSON seule ne crée aucune connexion.
2. Le modèle de décision `opencode-go/jev-1.14` reçoit la mission construite par `spawn` et les descriptions de compétences. Il choisit une compétence. Sa confiance est un signal heuristique. Sous 0,55, si la réponse échoue ou si aucun candidat ne passe le seuil, Octave reprend le parent. Le délai de décision est de six secondes, en plus de la synchronisation éventuelle.
3. Le code local choisit le candidat admissible au coût estimé le plus faible pour 4 000 jetons entrants et 1 000 sortants. À coût égal, le meilleur score puis le sélecteur départagent les candidats. La durée réelle, le nombre d'appels et la réutilisation du cache restent inconnus au moment du choix.

| Compétence | Indicateur Arena | Seuil sur 100 |
|---|---|---:|
| extraction | work | 35 |
| research | work | 50 |
| coding, review | code | 60 |
| reasoning | code | 70 |
| tools | tools | 55 |
| vision | score local et entrée image | 50 |

Les indicateurs sont des approximations. Par exemple, deux modèles au même rang en programmation reçoivent la même estimation en revue de code. Le POC ne calibre ni les seuils ni les probabilités de réussite. Pour la vision, il faut un score local et un modèle compatible. Un noyau invité sans images garde le parent.

## Synchronisation

À la première décision implicite éligible puis à la première utilisation après 24 h, Octave interroge [Arena Leaderboard Dataset](https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset), sous licence [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Les trois requêtes publiques portent sur le split `latest` pour `agent_capability/code`, `agent_capability/work` et `agent_tool_efficiency/code`. [Arena décrit ces mesures](https://arena.ai/resources/agent-arena-signals). Aucune mission ni liste de modèles locale ne part vers Hugging Face.

Les trois tableaux doivent avoir la même révision. Les appels concurrents du processus partagent le chargement. Le cache `~/.octave/cache/arena-v1.json` est remplacé par renommage après validation. En cas de panne ou après 12 s, le dernier instantané valide reste utilisable (`stale`). Sans cache, seuls les scores locaux subsistent (`offline`). Une nouvelle tentative est possible après cinq minutes. Aucune commande de mise à jour à lancer.

Octave normalise la casse, les espaces, les tirets et les traits de soulignement. Il exige une correspondance unique et respecte le niveau de raisonnement indiqué par Arena. Le rang devient un indice de 0 à 100 via `100 × (N − rang) / (N − 1)`. Les intervalles de confiance restent dans le cache. Le routeur ne les utilise pas encore. Un suffixe de date ne disparaît jamais automatiquement.

## Choisir les modèles dans l’application

Dans **Settings → Worker models**, rechercher un modèle ou un fournisseur, puis cocher les modèles autorisés. **Save globally** écrit la liste dans `~/.octave/routing.json`. La liste s’applique aux prochaines délégations automatiques de toutes les sessions, y compris celles qui sont déjà ouvertes. Les workers lancés conservent leur modèle. Les scores Arena, les contraintes de connexion et les restrictions du projet affinent ensuite cette sélection.

- Décocher Hy4 l’exclut des candidats automatiques. La liste explicite reste fermée aux nouveaux modèles jusqu'à ce qu'ils soient cochés.
- **Allow all** retire la liste et inclut les futurs modèles compatibles. **Clear all** enregistre une liste vide après sauvegarde. Le worker hérite alors du parent sans appel à JEV ni synchronisation des scores.
- **Allow other providers** autorise le classifieur et le worker à utiliser d'autres fournisseurs connectés. Cette option est désactivée par défaut et n’est jamais cochée par le projet. Elle permet notamment à Astra de confier le classement à JEV.
- La recherche filtre l’affichage. Les boutons de groupe s’appliquent aux résultats visibles du fournisseur. Les modèles sélectionnés qui ne sont plus disponibles restent visibles et peuvent être retirés.

## Personnalisation

Octave lit au démarrage puis avant chaque délégation implicite les réglages personnels de `~/.octave/routing.json` puis ceux de `.octave/routing.json` à la racine Git du projet de lancement, ou dans le répertoire de lancement hors Git. Les deux fichiers sont facultatifs. Exemple de profil projet, avec un score de triage illustratif à remplacer par une mesure locale.

```json
{
  "minConfidence": 0.65,
  "skills": {
    "review": { "minimum": 75 },
    "triage": {
      "description": "Group CI failures by root cause and report the first failing test.",
      "minimum": 70
    }
  },
  "models": {
    "opencode-go/gpt-6-luna": { "scores": { "triage": 85 } }
  }
}
```

- `skills` fusionne par nom. Une nouvelle compétence demande une description et un minimum. `board` accepte `code`, `work` ou `tools`. Sans tableau, seuls les scores locaux comptent. `image: true` exige l'entrée image. Une valeur `null` retire une compétence. JEV a besoin d'au moins deux choix.
- `models` fusionne par sélecteur. Les valeurs de `scores` sur 100 priment par compétence. `arena` peut indiquer le libellé exact d'une version vérifiée, effort compris. Cet alias force la correspondance. `disabled: true` retire un candidat.
- `allow` restreint la sélection automatique à une liste de sélecteurs. Les deux listes éventuelles s'intersectent. Le parent reste le repli. Un choix explicite reste prioritaire.
- `enabled: false` conserve l'héritage. `sync: false` utilise uniquement les scores locaux. Le projet ne peut réactiver le routage, la synchronisation, une compétence ou un modèle désactivés dans le profil personnel. Les seuils sont des paramètres ajustables du projet.
- `decisionModel` désigne un classifieur disponible, visible avec `await decide.models()`. Par défaut, la mission reste chez le fournisseur du parent. Avec un parent OpenAI et JEV chez OpenCode Go, Octave hérite du parent. Seul le profil personnel peut autoriser `crossProvider: true`. Cela permet d'envoyer la mission à un autre fournisseur pour la classer et de confier le travail, avec le contexte transmis au worker, à un autre fournisseur connecté. `allow` limite les workers, pas le classifieur.
- Un fichier illisible ou invalide arrête le démarrage avec son chemin. N'y stockez aucune clé.
