# Routage expérimental des workers

Dans cette branche, les sessions lancées par Octave avec les sous-agents activés disposent du routage. Les clients embarqués peuvent injecter un `WorkerRouter` dans `AgentSession.start`. Sans routeur, ils conservent l'héritage. Voir les essais avec [DeepSeek sur six missions courtes](validation/routage-jev.md), [Astra sur trois missions multi-fichiers](validation/routage-astra.md), [Astra avec apprentissage sur cinq missions](validation/routage-adaptatif.md) et [les trois stratégies sans délai de mission](validation/routage-sans-delai.md).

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
2. Le modèle de décision `opencode-go/jev-1.14` reçoit la mission construite par `spawn` et les descriptions de compétences. Il choisit une compétence. Sa confiance est un signal heuristique. Sous 0,55, si la réponse échoue ou si aucun candidat ne passe le seuil, Octave reprend le parent si sa réserve de quota le permet. Le délai de décision est de six secondes, en plus de la synchronisation éventuelle.
3. Octave estime le coût par mission acceptée pour chaque candidat admissible. Le meilleur rapport est retenu, sous réserve d’une exploration limitée. À coût égal, la probabilité estimée de réussite puis le sélecteur départagent les candidats.

| Compétence | Indicateur Arena | Seuil sur 100 |
|---|---|---:|
| extraction | work | 35 |
| research | work | 50 |
| coding, review | code | 60 |
| reasoning | code | 70 |
| tools | tools | 55 |
| vision | score local et entrée image | 50 |

Les indicateurs sont des approximations. Par exemple, deux modèles au même rang en programmation reçoivent la même estimation en revue de code. Le POC ne calibre ni les seuils ni les probabilités de réussite. Pour la vision, il faut un score local et un modèle compatible. Un noyau invité sans images garde le parent.

## Garder une réserve de quota

Avec le routage activé, Octave écarte les modèles dont le quota restant connu est **inférieur ou égal à 5 %** avant de classer les workers ou d’en essayer un autre. La fenêtre applicable la plus entamée décide. Si un fournisseur partage un abonnement entre ses modèles, tous les modèles de cette réserve sont concernés. Une fenêtre propre à un modèle limite seulement ce modèle.

Le réglage personnel `"quotaReservePercent": 10` dans `~/.octave/routing.json` conserve 10 % pour le travail principal. Les valeurs vont de 0 à 100. Zéro protège uniquement une fenêtre épuisée. Le projet peut augmenter la réserve. Le choix explicite `task.spawn(..., model="provider/model")` reste prioritaire et contourne cette règle. L’ancienne API `rlm.spawn` sans modèle vérifie elle aussi la réserve du parent et conserve son modèle sans appeler JEV. Les forks et les sessions où le routage est désactivé restent inchangés.

- **OpenCode Go** fournit les fenêtres de cinq heures, de la semaine et du mois. Le routeur partage la lecture du panneau Fournisseur et son cache de 60 secondes. Seul le point d’usage est interrogé, sans transmettre la mission.
- **OpenAI** dépend des pourcentages communiqués dans les en-têtes de réponse au moteur courant. Les limites de requêtes ou de jetons par minute ne représentent pas une réserve d’abonnement. Une réponse partielle conserve chaque fenêtre absente avec sa date d’origine. Le panneau Fournisseur indique alors l’âge de la valeur conservée sur la ligne correspondante. Une fenêtre remise à zéro ou une lecture de plus de cinq minutes est ignorée. Un changement de compte efface les limites précédentes. Quand le quota est inconnu, le candidat reste admissible. La protection ne garantit donc pas le solde après des appels simultanés, un changement de session ou une mission longue.
- Si JEV atteint la réserve, Octave évite cet appel et tente de conserver le parent. Un repli sous la réserve échoue avant de créer le worker. Le principal peut continuer lui-même. Le refus ne pénalise aucun modèle dans l’historique.
- `h.routing.quota_status` signale `available` ou `unknown` pour le modèle retenu. `quota_excluded` compte les candidats exclus quand le filtre s’applique. Les motifs `decision_quota_reserve` et `worker_quota_reserve` expliquent un repli. Les soldes précis restent hors de la mission et de l’historique d’apprentissage.

## Apprendre à partir des remises

Une fois la première remise d’une délégation automatique reçue par `task.run`, `task.wait` ou `task.collect`, Octave ajoute une consigne facultative au résultat de la cellule. Le parent peut alors vérifier les tests ou examiner la pièce rendue et donner **un seul avis**. Quand il manque des preuves, il peut s’abstenir.

```python
r = await task.run("Corriger le parseur et vérifier la compatibilité")
print(r)
# Dans une cellule suivante, après vérification du livrable
await r.feedback("accepted")
```

| Avis | Signification | Effet sur le taux de réussite |
|---|---|---|
| `accepted` | Utilisable tel quel | Un succès |
| `rework` | Des corrections sont nécessaires | Une tentative sans succès immédiat |
| `rejected` | Inutilisable | Une tentative sans succès immédiat |
| Aucun avis | Qualité inconnue, même si le worker a déclaré `done` | Aucun |
| Erreur technique du worker | Échec constaté par Octave | Une tentative sans succès immédiat |

Une annulation, par exemple si l’utilisateur interrompt le tour, ne reçoit aucune note et ne contribue pas au coût appris. Les forks, les sélections explicites et les replis par héritage restent en dehors de l’apprentissage. Seul le principal peut noter directement ses workers. Avec `keep=True`, une relance invalide la remise précédente pour la notation. Les dépenses des relances et celles du parent pour relire ou corriger le travail restent hors du score. Le coût total d'une campagne inclut séparément les appels réels du parent.

### Comment lire le classement

Pour chaque modèle admissible, le score à minimiser est `(coût moyen du worker + coût de la décision JEV) / probabilité de réussite au premier essai`. Par exemple, 0,06 USD avec 80 % de succès donne 0,075 USD par succès. À 0,04 USD avec seulement 40 % de succès, il faut compter 0,10 USD. Cette estimation suppose des tentatives comparables. Elle ne déclenche aucune nouvelle tentative.

- **Démarrage.** Le coût de référence pour 4 000 jetons en entrée et 1 000 en sortie est multiplié par six en l’absence de données, puis par la médiane des rapports coût observé / coût de référence de la compétence dès qu’ils sont disponibles. Un facteur de 0,5 à 1,5 tient compte du percentile d’efficacité d’outillage. Cette estimation initiale pèse deux observations. Pour la réussite, le percentile de compétence divisé par 100 donne un indice `q`. La valeur initiale `0,2 + 0,6 × q` pèse trois avis. Ces paramètres sont heuristiques. Un classement Arena ne mesure pas une probabilité de réussir la mission.
- **Historique.** Octave additionne les coûts déclarés des appels du worker et de ses descendants, y compris leurs décisions. Un prix absent ne vaut pas zéro. Les résultats par compétence, sélecteur et effort effectif alimentent les moyennes avec une demi-vie de 30 jours. Après 180 jours ils sortent du calcul. Le coût de la décision JEV initiale ne figure pas dans la dépense du worker enregistrée sur disque. Le classement ajoute le coût du routage courant une seule fois.
- **Exploration.** Lorsqu’un modèle a déjà reçu des avis, le routeur peut essayer un candidat moins évalué dont le coût par succès estimé est au plus 25 % supérieur. La probabilité par défaut est de 10 %. Seuls les modèles autorisés qui franchissent le seuil de compétence participent. Cette limite porte sur une estimation, le coût réel peut être supérieur.
- **Inspection.** `r.routing` expose notamment `estimated_attempt_usd`, `estimated_success`, `estimated_usd_per_success`, `ratings`, `decision_usd` et `effort`. La raison `bounded_exploration` signale un essai exploratoire.

Les observations sont locales à l’utilisateur, communes à ses projets, dans `~/.octave/routing-history-v1/<compétence>/`. Chaque fichier contient un identifiant horodaté, le modèle, la compétence, l’effort, le tarif de référence, le coût éventuel et le verdict éventuel. Octave conserve au plus 256 observations par compétence, sans mission, texte de réponse ni avis libre. Retirer ce répertoire réinitialise l’historique. Dans `routing.json`, `"learning": false` coupe lecture, écriture et invitation à noter. `"exploration": 0` conserve le classement appris et évite les tirages. Le projet ne peut réactiver l’apprentissage désactivé par l’utilisateur ni dépasser son taux d’exploration explicite.

Cette approche s’inspire du [routage à partir des retours du seul modèle choisi](https://arxiv.org/abs/2510.07429). Le POC utilise des moyennes lissées par compétence. Il ne reproduit pas l’entraînement de BaRP. Les [biais des modèles juges](https://arxiv.org/abs/2306.05685) motivent la priorité aux tests indépendants et la possibilité de s’abstenir.

## Synchronisation

À la première décision implicite éligible puis à la première utilisation après 24 h, Octave interroge [Arena Leaderboard Dataset](https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset), sous licence [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Les trois requêtes publiques portent sur le split `latest` pour `agent_capability/code`, `agent_capability/work` et `agent_tool_efficiency/code`. [Arena décrit ces mesures](https://arena.ai/resources/agent-arena-signals). Aucune mission ni liste de modèles locale ne part vers Hugging Face.

Les trois tableaux doivent avoir la même révision. Les appels concurrents du processus partagent le chargement. Le cache `~/.octave/cache/arena-v1.json` est remplacé par renommage après validation. Un instantané valide de plus de 24 h sert aussitôt (`stale`) pendant que le nouveau se charge en arrière-plan. En cas de panne ou après 12 s, il reste utilisable. Sans instantané, la première décision attend le chargement et, s’il échoue, seuls les scores locaux subsistent (`offline`). Une nouvelle tentative est possible après cinq minutes. Aucune commande de mise à jour à lancer.

Octave normalise la casse, les espaces, les tirets et les traits de soulignement. Il exige une correspondance unique et respecte le niveau de raisonnement indiqué par Arena. Le rang devient un indice de 0 à 100 via `100 × (N − rang) / (N − 1)`. Les intervalles de confiance restent dans le cache. Le routeur ne les utilise pas encore. Un suffixe de date ne disparaît jamais automatiquement.

## Choisir les modèles dans l’application

Dans **Settings → Worker models**, rechercher un modèle ou un fournisseur, puis cocher les modèles autorisés. **Save globally** écrit la liste dans `~/.octave/routing.json`. La liste s’applique aux prochaines délégations automatiques de toutes les sessions, y compris celles qui sont déjà ouvertes. Les workers lancés conservent leur modèle. Si une autre fenêtre a modifié la sélection ou le consentement pendant la saisie, Octave refuse la sauvegarde obsolète. Utiliser **Discard** pour relire le filtre actuel avant de reprendre les modifications. Les scores Arena, les contraintes de connexion et les restrictions du projet affinent ensuite cette sélection.

- Décocher Hy4 l’exclut des candidats automatiques. La liste explicite reste fermée aux nouveaux modèles jusqu'à ce qu'ils soient cochés.
- **Allow all** retire la liste et inclut les futurs modèles compatibles. **Clear all** enregistre une liste vide après sauvegarde. Le worker hérite alors du parent si sa réserve le permet, sans appel à JEV ni synchronisation des scores.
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
