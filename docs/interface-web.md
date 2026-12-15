# Interface web

L’interface web suit une session d’Octave dans le navigateur : fil de la conversation, agents, cellules, questions. Elle parle au moteur détaché par le [protocole WebSocket v1](protocole-moteur.md) et ne lui ajoute rien.

## Lancer

```bash
npm run gui
```

La commande construit la page, lance le moteur, puis ouvre le navigateur. Tout reste sur `127.0.0.1`. **Ctrl+C** arrête le moteur et l’interface. Dans un terminal, **Entrée** donne un nouveau lien pour un autre onglet.

| Option | Effet |
| --- | --- |
| `--port N` | Port local de la page. Par défaut, un port libre. |
| `--no-open` | Affiche le lien au lieu d’ouvrir le navigateur. |
| `--resume [id]`, `--compaction on\|off`, `--subagents on\|off`, `--max-depth 1\|2` | Transmises au moteur. |

Exemple : `npm run gui -- --no-open --resume`. Le modèle se choisit comme pour `npm run serve` (`PI_MODEL`, connexions de `~/.harness`).

Le dossier de travail de la session est celui du processus. `npm run` se place toujours dans le dépôt d’Octave : pour travailler dans un autre dossier, placez-vous-y, construisez une fois la page avec `npm run gui:build` depuis le dépôt, puis lancez `node /chemin/vers/octave/gui/server/launch.ts`. Le choix du dossier depuis l’interface viendra avec le lanceur de sessions.

## Ce que la page montre

- **Barre latérale** : le principal et ses agents, avec leur état. Un clic sur un agent ouvre ses cellules.
- **Fil** : messages, cellules du principal (repliables, avec code et sortie), délégations, remises des workers et des branches, questions `user.ask` avec options et réponse libre, échecs et interruptions de tour.
- **Zone de saisie** : **Entrée** envoie au repos et réoriente pendant un tour (`steer`). **Maj+Entrée** ajoute une ligne. Le bouton carré arrête le tour (`interrupt`). Deux menus changent le modèle et l’effort du principal entre deux tours.
- **Cellules** : liste et détail de toutes les cellules de la session, filtrables par agent et par erreur.
- **Lots** : tableaux de lots partagés (état, propriétaire, version, titre), noms et versions des espaces, droits délégués à chaque worker, messages et progressions de l’équipe, rappels en attente. Relu à l’ouverture, à chaque changement d’activité et toutes les 2 s pendant un tour. Aucune valeur d’espace n’arrive dans la page.
- **Branches** : pendant un tour, les branches isolées des workers, leurs fichiers modifiés et le diff de chacun avec le point de départ. Une branche terminée s’intègre au projet ou s’abandonne, après confirmation, tant que le tour dure : à la fin du tour, le moteur supprime les branches non réglées. Le diff d’une branche qui travaille encore se lit à la demande. Ses vérifications et ce qui reste à faire viennent de sa remise.
- **Variables** : noms, types, taille et aperçu des variables du Python d’un agent, relus au repos sans appel au modèle. Un clic ouvre le contenu, par tranches, et descend dans les listes et dictionnaires. Un worker fermé garde l’aperçu pris à sa fermeture, sans détail. La colonne Taille ne s’affiche que pour les collections intégrées (listes, tuples, dictionnaires, ensembles, octets) : le moteur ne mesure rien d’autre sans risquer d’exécuter du code utilisateur. Une lecture attend la fin de la sauvegarde de reprise du tour précédent, et un tour attend la fin d’une lecture en cours.

- **Réglages** : état de chaque fournisseur, connexion et déconnexion, modèle et effort de la session, modèle et effort par défaut. Chaque ligne dit où sa valeur est enregistrée.

Les sessions récentes, le lanceur de sessions et les rubriques Délégation, Stockage, Environnement et Diagnostic des réglages sont visibles mais désactivés, avec la mention « à venir ».

## Premier lancement et fournisseurs

Quand aucun fournisseur n’est connecté, la page s’ouvre sur deux étapes : connecter un fournisseur, puis choisir le modèle et l’effort par défaut. « Plus tard » ferme ces étapes ; elles restent accessibles par les réglages.

- **ChatGPT et ChatGPT pour Codex** : « Se connecter » demande au moteur de lancer la connexion par navigateur. La page affiche le lien d’autorisation à ouvrir, puis se met à jour seule quand la connexion aboutit. « Annuler » l’interrompt.
- **OpenCode Go** : colle la clé puis « Vérifier ». Le moteur l’enregistre dans le dossier privé des réglages (`~/.harness` ou `HARNESS_AUTH_DIR`) et vérifie l’accès. La clé ne revient jamais vers la page et n’entre pas dans le journal.
- **Clé d’environnement** : un fournisseur servi par `OPENAI_API_KEY`, `OPENCODE_GO_API_KEY` ou `OPENCODE_API_KEY` apparaît comme « Clé lue dans l’environnement ». Elle se change dans `.env.local`, pas dans la page.

Tant que le modèle courant n’a pas d’accès, les envois sont refusés et la page affiche la raison donnée par le moteur. Le modèle par défaut vaut pour les prochaines sessions de tous les projets ; `PI_MODEL` et la reprise d’une session passent avant lui.

## Limites connues

- **Sorties des cellules.** Le journal ne garde aucune sortie Python. La page affiche la sortie des cellules vues en direct. Après un rechargement ou une coupure, une cellule passée indique « sortie non observée » et montre seulement les compteurs du journal.
- **Code des cellules du principal.** Avec la compaction active, le journal inscrit le code à la fin de la cellule. Une cellule en cours relue après un rechargement n’a donc pas encore de code.
- **Questions.** Elles sont éphémères. Une question close pendant une coupure est marquée comme telle, sans sa réponse.
- **Texte.** Les réponses s’affichent en texte brut, sans rendu Markdown.
- **Une session par moteur.** La page suit la session du moteur lancé avec elle.

## Pannes et reprises

- Après une coupure, le client se reconnecte seul, d’abord après 0,5 s puis jusqu’à 15 s entre deux essais, sans limite. Il reprend au dernier `seq` reçu et ignore les événements et les résultats déjà vus.
- Un message envoyé hors ligne attend la reconnexion. Une réorientation, une réponse ou un arrêt demandés hors ligne sont refusés tout de suite : ils n’ont de sens que sur l’instant.
- Un envoi dont l’accusé s’est perdu n’est jamais renvoyé d’office. S’il apparaît dans la relecture, il est tenu pour arrivé. Sinon le texte revient dans la zone de saisie.
- Le brouillon est gardé par session dans le navigateur.
- Une trame illisible, inconnue ou mal formée est comptée et ignorée. Une trace réduite par le moteur (`omitted`) est signalée sur sa cellule.
- Chaque vue a sa barrière d’erreur : une vue en panne affiche « Recharger la vue », le reste continue.
- Un moteur d’une autre version de protocole et l’arrêt normal du moteur mettent fin aux essais automatiques.

## Sécurité locale

- Le moteur garde ses contrôles `Host`, `Origin` et jeton. Le lanceur lui déclare les deux origines de la page par `--allow-origin`. La page se connecte directement au moteur, sans relais.
- Le serveur de la page n’écoute que sur `127.0.0.1`, vérifie `Host`, n’envoie aucun en-tête CORS et sert une politique de contenu stricte : scripts, styles et polices du même serveur, connexion au seul moteur.
- Le jeton du moteur n’est écrit ni dans la page, ni dans une URL de la page, ni dans le terminal. Le lien d’ouverture porte dans son fragment une clé à usage unique, valable dix minutes. La page l’échange contre l’adresse et le jeton, puis l’efface de la barre d’adresse. Les identifiants restent dans le stockage de l’onglet.
- Limite sur une machine partagée : la clé de lancement apparaît dans le terminal (avec `--no-open`) ou, un court instant, dans les arguments de la commande qui ouvre le navigateur. Elle ne sert qu’une fois et expire en dix minutes, mais un autre utilisateur de la machine qui la lirait à temps obtiendrait le jeton. Le fichier `engine.json`, lui, n’est lisible que par son propriétaire.
- Les polices Geist sont embarquées. La page ne fait aucune requête hors de la machine.

## Architecture

| Dossier | Rôle |
| --- | --- |
| `gui/src/protocol/` | Client du protocole, sans interface : validation des trames, connexion, reprise, file d’envoi, accusés. |
| `gui/src/store/` | Réducteur pur des trames vers l’état d’affichage, et store qui prévient les vues. |
| `gui/src/views/` | Vues Preact. Elles ne lisent que le store. |
| `gui/server/` | Lanceur (`npm run gui`) et serveur local des fichiers construits. |

Le client et le réducteur se testent sans navigateur (`tests/interface-web.test.ts`). Les vues sont typées par `gui/tsconfig.json`, que `npm run check` vérifie. `npm run gui:build` construit `gui/dist/` avec Vite.
