# Rendu et navigation sous Electron

Mesures locales sur Apple M5 Max, macOS arm64, Node 24.12.0 et Electron 45.8.2. Chaque paire donne la référence `c68333b2e` puis cette branche. Deux moteurs simulés utilisent les vrais journaux, hub, WebSockets, serveur local et composants de la page. Le lanceur de test fournit 30 sessions en mémoire. La fenêtre Electron reste cachée, sans bridage en arrière-plan. Aucun modèle n’est appelé.

## Changement de session active

| Tours par session | Délai médian | Baisse | Maximum observé |
| ---: | ---: | ---: | ---: |
| 5 | 144,5 → 59,5 ms | 59 % | 152 → 61 ms |
| 100 | 147,5 → 59,5 ms | 60 % | 160 → 77 ms |
| 400 | 156 → 100,5 ms | 36 % | 161 → 132 ms |

Chaque ligne correspond à dix allers simples entre deux moteurs déjà lancés. Le chronomètre part du clic automatisé et s’arrête quand le titre, les réponses et le statut sont prêts, après deux rappels de `requestAnimationFrame`. La lecture d’une archive et le retour au fil servent de témoins et restent hors de ces dix changements.

Avant, les 30 bascules chargeaient un nouveau document. Après, les 30 gardent le même document, le même élément `nav` et la recherche saisie. Un essai supplémentaire de 50 bascules à 100 tours se termine avec une connexion au hub et un worker de session. Chaque changement ouvre une nouvelle connexion et rejoue le journal. Le coût du montage initial des longs fils reste visible.

## Réponse en cours

| Tours précédents | Appels Markdown | Script | Tâches du renderer | Mise en page |
| ---: | ---: | ---: | ---: | ---: |
| 5 | 90 → 15 | 12 → 3 ms | 29 → 16 ms | 2 → 2 ms |
| 100 | 1515 → 15 | 31 → 3 ms | 57 → 29 ms | 6 → 5 ms |
| 400 | 6015 → 15 | 85 → 3 ms | 146 → 56 ms | 16 → 14 ms |

Médiane de trois séries par taille. Chaque série envoie 60 mises à jour espacées de 22 ms après l’apparition du texte et vérifie le dernier contenu affiché. Le hub regroupe les envois. Les compteurs mesurent les appels de composants, y compris lorsque Preact réutilise ensuite le DOM. Les durées cumulées proviennent de `Performance.getMetrics` dans Chromium. Le script et la mise en page sont inclus dans les tâches, ces colonnes ne s’additionnent pas.

Sur 400 tours, les mesures détaillées confirment que les mises à jour restent localisées.

| Séquence | Composant | Nombre d’appels avant → après |
| --- | --- | ---: |
| Réponse en cours | Fil | 15 → 0 |
| Réponse en cours | Barre latérale | 15 → 0 |
| Huit cellules successives | Markdown | 3208 → 0 |
| Un tic du chronomètre | Markdown | 401 → 0 |
| Six mises à jour de réflexion dépliée | Markdown | 2412 → 6 |

Le test vérifie également le suivi de la fin du fil, la lecture sans saut vers le bas et le texte en direct des sous-agents.

Les mesures concernent cette charge synthétique et la page instrumentée. Elles excluent la latence d’un fournisseur, le parcours réel des dossiers par le lanceur, le coût CPU du worker et le GPU. Elles ne mesurent ni les images par seconde ni la mémoire retenue. Les seuils automatiques portent sur la continuité de la page et le travail évité. Les temps varient d’une machine à l’autre.

## Reproduire

Installer les dépendances à la racine et dans `desktop` de chaque worktree avec `npm ci` et `npm --prefix desktop ci`. Depuis cette branche, avec la référence dans `../avant`, exécuter les séries l’une après l’autre.

```sh
bench="$PWD/desktop/bench-render.mjs"
for n in 5 100 400
do
  (cd ../avant && node "$bench" "$n" 10)
done
for n in 5 100 400
do
  node "$bench" "$n" 10 --verify
done
node "$bench" 100 50 --verify
```

Le script lit le code de la racine courante, construit le frontend instrumenté dans un dossier temporaire et écrit une ligne JSON par étape. Il supprime le profil et les journaux d’essai à la fermeture.
