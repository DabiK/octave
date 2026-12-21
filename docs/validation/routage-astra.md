# Astra 6.3 et JEV sur trois missions multi-fichiers

**Le routeur JEV obtient les trois livrables attendus sous les limites du banc, mais une seule remise complète.** Astra choisit Terra 6.1 dans les trois cas. La sélection par JEV et les seuils de prix aboutissent à Hy4 trois fois. L’essai mesure aussi les différences entre ces workers. Il ne démontre pas que la classification de JEV seule fait gagner en qualité.

Les coûts remontés par le routeur sont environ 85 % inférieurs à ceux d'Astra direct et 93 % plus élevés que ceux des choix de Terra par Astra. Six des neuf exécutions ont atteint les quatre minutes et une autre la limite d'appels. Ce sont des mesures de ce qui est livré dans le budget. Les coûts lors des interruptions sont potentiellement incomplets, et les durées plafonnées ne permettent pas de classer la vitesse des modèles.

| Stratégie | Qualité moyenne | Livrables complets | Remises terminées | Coût USD | Jusqu’à la fermeture | Avec contrôles |
|---|---:|---:|---:|---:|---:|---:|
| JEV + catalogue | 100,0 % | 3/3 | 1/3 | 0,23045 | 676,9 s | 684,9 s |
| Choix d’Astra | 37,5 % | 1/3 | 0/3 | 0,11939 | 720,1 s | 722,7 s |
| Héritage d’Astra | 66,7 % | 2/3 | 1/3 | 1,52922 | 710,2 s | 713,5 s |

| Mission | Stratégie | Worker | Tests ou défauts détectés | Remise | USD | Temps total |
|---|---|---|---:|---|---:|---:|
| Fieldlog · imports Python | JEV + catalogue | hy4 | 8/8 | error | 0,08062 | 240,9 s |
| Fieldlog · imports Python | Choix d’Astra | gpt-6.1-terra | 1/8 | timeout | 0,02235 | 241,4 s |
| Fieldlog · imports Python | Héritage d’Astra | gpt-6.3-astra | 8/8 | timeout | 0,55024 | 242,4 s |
| Parcelquote · tarification JS | JEV + catalogue | hy4 | 4/4 | done | 0,07231 | 198,8 s |
| Parcelquote · tarification JS | Choix d’Astra | gpt-6.1-terra | 4/4 | timeout | 0,06769 | 241,2 s |
| Parcelquote · tarification JS | Héritage d’Astra | gpt-6.3-astra | 4/4 | done | 0,56539 | 231,0 s |
| Revue · huit régressions | JEV + catalogue | hy4 | 8/8 | timeout | 0,07752 | 245,2 s |
| Revue · huit régressions | Choix d’Astra | gpt-6.1-terra | 0/8 | timeout | 0,02936 | 240,1 s |
| Revue · huit régressions | Héritage d’Astra | gpt-6.3-astra | 0/8 | timeout | 0,41359 | 240,0 s |

## Quel compromis par mission ?

- **Fieldlog**. Hy4 et Astra réussissent les huit contrôles cachés. Le coût rapporté passe de 0,550 à 0,081 USD, mais la remise échoue dans les deux cas. Hy4 a épuisé ses appels, Astra son temps. L'option Terra est la moins chère et ne passe que le contrôle de compatibilité CSV, soit un test sur huit.
- **Parcelquote**. C’est le cas où l'économie est la mieux établie. Hy4 et Astra terminent, avec le même score maximal. Le coût estimé diminue de 87 % et la durée de 32 s avec Hy4. Terra coûte encore un peu moins et passe les tests mais atteint la limite de temps avant la remise.
- **Revue**. Les tests produits par Hy4 passent sur la référence et détectent huit défauts sur huit. Ni Astra ni Terra ne fournissent de suite validable à l'expiration du délai. Les trois remises sont interrompues. Une absence de suite exploitable vaut zéro, sans préjuger de ce qu'un temps supplémentaire aurait permis.

Les trois sélections automatiques ont chacune déclenché une décision payante. Leur durée cumulée est de 1,42 s pour 0,00013 USD, contre 11,18 s pour 0,05514 USD avec les trois choix explicites d'Astra. Les trois choix d'Astra sont valides. La troisième exécution JEV a été interrompue après admission de Hy4. L'appel est compté, mais son étiquette de compétence et sa confiance ne figurent pas dans la remise. Le script conserve désormais ces métadonnées dès la sélection pour les exécutions futures.

Une politique fixe « toujours Hy4 » aurait fait les mêmes choix sur ces trois cas. Il faut la mesurer sur davantage de missions, avec plusieurs répétitions et un budget permettant davantage de remises, avant d'attribuer l'avantage au routage. Le filtre global permet d'exclure un modèle même si les prix et le classement le favorisent.

## Ce que la campagne compare

Trois missions de développement, une exécution par stratégie et par mission. La rotation de l'ordre évite de toujours commencer avec JEV. Le modèle parent est `openai/gpt-6.3-astra`. Les workers héritent de l'effort demandé `max`, adapté par Pi. Chaque exécution dispose d'un répertoire temporaire neuf, de 22 appels par agent et d'un délai de 240 secondes avant les contrôles externes. La cellule de lancement commune est déterministe. Les modèles exécutent réellement le travail dans Octave. Le coût ne comprend donc pas une conversation générale préalable pour décider de déléguer.

- **JEV + catalogue**. Le classifieur `opencode-go/jev-1.14` reçoit la mission et les compétences. Le routeur applique les seuils et le coût de référence du POC. L'option inter-fournisseurs est activée uniquement dans l'objet de cette expérience, sans écriture de profil. Astra est éligible au même titre que les autres candidats et reste le repli si la confiance est insuffisante.
- **Choix d’Astra**. Un appel réel à Astra avec effort `medium` lit la mission et les mêmes 25 fiches de prix et d'indices. Il fournit un sélecteur, y compris éventuellement le sien. Le champ `valid` signale si ce choix a pu être appliqué.
- **Héritage d’Astra**. Le worker est directement Astra, sans classement ni appel de sélection.

Les 25 fiches viennent de l'intersection entre les modèles disponibles via OpenAI et OpenCode Go et [Arena, révision du classement du 18 décembre 2026](https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset/tree/89fca2b172af5547b5a42d9bf00dbd719fc05545). Les rangs sont normalisés sur 100, selon [la méthode du POC](../routage-workers.md), données Arena sous [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Astra 6.3 obtient 98,70 en code. Aucun seuil n'a été modifié entre les deux campagnes.

## Contrôles indépendants

1. [Fieldlog](../../tools/bench-code/cases/portfolio-2026-12-08/custom/fieldlog/prompt.txt). Implémenter les lecteurs JSONL et TSV, les validations, les exports et la CLI avec plusieurs entrées. Huit tests cachés couvrent notamment les erreurs de ligne, les en-têtes, les formats combinés et l'absence de sortie partielle.
2. [Parcelquote](../../tools/bench-code/cases/portfolio-2026-12-08/custom/parcelquote/prompt.txt). Normaliser les adresses de trois pays, calculer les options tarifaires, gérer l'ordre des erreurs et les doublons et intégrer la CLI. Quatre groupes de tests cachés. La consigne précise le cas d'un identifiant composé uniquement d'espaces pour l'aligner sur le vérificateur.
3. **Revue de régression**. Produire une suite de tests de l'API publique sans modifier les sources d'une version volontairement défectueuse de Parcelquote. Elle doit d'abord passer sur la référence saine puis échouer sur huit versions présentant chacune un seul défaut. Les défauts portent sur la casse britannique, le code postal américain, les arrondis express et assurance, la réservation d'un identifiant après erreur de poids, la conservation des espaces dans les identifiants, le cumul du total et la priorité des doublons sans adresse. La référence dérive du correctif du dépôt avec validation des espaces britanniques entre groupes.

Le vérificateur restaure les tests publics d'origine et ajoute les tests cachés après la session. Il utilise des conteneurs Docker en lecture seule, sans réseau et sans identifiants de fournisseur. Le worker lui-même tourne avec les droits locaux. L'isolement du répertoire et la consigne de rester hors ligne ne garantissent pas un confinement du worker. La revue et la tarification partagent le même domaine et les trois observations ne permettent pas une généralisation.

La qualité moyenne est la moyenne des fractions de tests réussis par mission, sans pondérer davantage les missions avec plus de tests. Un échec des tests historiques ou de la référence saine ramène la mission à zéro. Le score de revue mesure la détection sur ces huit variantes précises. Un livrable complet doit passer tous les contrôles. Une remise terminée correspond à `status=done`, même si le contrôle indépendant montre un défaut.

Les coûts USD estimés par Pi additionnent les réponses de sélection, du worker et du principal. Ils ne mesurent pas un prélèvement sur un abonnement. Une réponse interrompue peut ne pas fournir de consommation, auquel cas le montant est une borne inférieure. Les temps mesurés incluent la préparation et la sélection. `executionMs` s'arrête à la fermeture de la session, `ms` inclut également le contrôle Docker et le nettoyage. Le chargement commun depuis le cache Arena, 9 ms, est séparé. `workerCalls` compte aussi les messages d'erreur générés localement après la limite.

## Reproduction

Ces mesures concernent la première règle de prix. Pour retrouver cette politique, exécuter la commande dans une copie isolée du [commit `d1001462c`](https://github.com/DabiK/octave/tree/d1001462c20c8449141c2217ef84adf8291a7167). La même commande sur la branche actuelle utilise le classement adaptatif et la réserve de quota. Les modèles servis, les mesures Arena et les tarifs peuvent changer même avec une version de code fixe.

[Mesures par essai](routage-astra.jsonl) · [script de comparaison](https://github.com/DabiK/octave/blob/d1001462c20c8449141c2217ef84adf8291a7167/tools/bench-routing.ts) · [contrôles et variantes](../../tools/routing-complex.ts)

```sh
node tools/bench-routing.ts --live --astra > routage-astra.jsonl
```

Utiliser un environnement de confiance isolé avec les connexions Octave à OpenAI et OpenCode Go, ainsi que les images Docker locales `python:3.14.2-slim-bookworm` et `node:24-bookworm`. Cette commande autorise explicitement les deux fournisseurs pour les missions publiques du banc et consomme du quota. Les sélecteurs et les prix peuvent évoluer.

## Contrôle séparé du filtre global

Rejeu local de la classification réellement obtenue sur Fieldlog (`coding`, confiance 1), avec les mêmes 25 candidats, un répertoire personnel temporaire et les deux fournisseurs autorisés. Les changements sont relus dans le même processus. Ce contrôle porte sur la sélection et ne mesure pas une nouvelle exécution de la mission.

| Liste personnelle | Modèle retenu | Motif |
|---|---|---|
| Tous | Hy4 | Moins cher au-dessus du seuil |
| Tous sauf Hy4 | MiniMax M4 | Candidat suivant au-dessus du seuil |
| Astra 6.3 seul | Astra 6.3 | Sélection automatique avec score 98,70 |
| Aucun | Astra 6.3 | Héritage direct sans classifieur |

L’application permet cette sélection dans **Settings → Worker models → Save globally**. La campagne de neuf essais n'utilise aucune exclusion ajoutée après le départ.
