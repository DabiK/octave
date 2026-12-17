# Interface web

L’interface web suit une session d’Octave dans le navigateur : fil de la conversation, agents, cellules, questions. Elle parle au moteur détaché par le [protocole WebSocket v1](protocole-moteur.md) et ne lui ajoute rien.

## Lancer

```bash
npm run gui
```

La commande construit la page, lance le moteur, puis ouvre le navigateur. Tout reste sur `127.0.0.1`. **Ctrl+C** arrête tous les moteurs et l’interface. Après la première ouverture, gardez l’adresse affichée en favori. Vous pouvez fermer l’onglet et rouvrir cette adresse dans le même profil de navigateur tant que le lanceur et le moteur restent ouverts. Pour autoriser un autre navigateur, appuyez sur **Entrée** dans le terminal du lanceur et ouvrez le nouveau lien dans ce navigateur. Si le stockage local est bloqué ou effacé, il faut aussi un nouveau lien.

| Option | Effet |
| --- | --- |
| `--port N` | Port local de la page. Par défaut, un port libre. |
| `--no-open` | Affiche le lien au lieu d’ouvrir le navigateur. |
| `--resume [id]`, `--compaction on\|off`, `--subagents on\|off`, `--max-depth 1\|2` | Transmises au moteur. |

Exemple : `npm run gui -- --no-open --resume`. Le modèle se choisit comme pour `npm run serve` (`PI_MODEL`, connexions de `~/.harness`).

La première session travaille dans le dossier du processus, c’est-à-dire le dépôt d’Octave avec `npm run gui`. Pour une autre, ouvrez l’accueil par **Nouvelle session** :

- saisissez le chemin absolu d’un dossier, ou un chemin qui commence par `~`, puis un premier message si vous voulez ;
- le lanceur y démarre un moteur, avec les mêmes options de délégation et de compaction, et le fichier `.env.local` du dossier d’où le lanceur est parti ;
- la page se recharge sur ce moteur, puis envoie le premier message dès que le moteur l’accepte.

La barre latérale n’a qu’une liste, **Sessions** : la session de la page d’abord, puis les quinze plus récentes de ces dossiers. On parle à la session elle-même : un clic sur la session de la page ouvre son fil. Une session qui a lancé des sous-agents se replie ou se déplie (flèche) sur eux, indentés selon leur profondeur. Un clic sur une session passée la relit dans la page, lue dans son journal sans lancer de moteur, avec un bouton **Reprendre cette session** ; ses agents se déplient sous elle et chacun s’ouvre en lecture. Une session déjà ouverte par ce lanceur s’ouvre dans sa page.

L’accueil liste les dossiers déjà ouverts et les sessions de leurs journaux, titrées par leur premier message, tel que le journal l’a gardé (extrait borné et masqué). Une session passée se reprend comme avec `--resume`, si elle a une sauvegarde ou une demande admise sur disque ; sinon la page affiche le refus du moteur. Une session ouverte ou reprise par un moteur vivant de ce lanceur se rouvre sans seconde reprise. Un lanceur ouvre au plus huit sessions en plus de la première. Les autres moteurs restent disponibles si le premier disparaît. Pour rouvrir le moteur perdu, sélectionnez sa session depuis l’accueil. Si tous les moteurs sont arrêtés, relancez `npm run gui -- --resume UUID` depuis le dossier concerné. La liste des dossiers est dans `dossiers.json`, dans le dossier privé des réglages (`HARNESS_AUTH_DIR`, `~/.harness` par défaut). Aucun point d’accès ne liste le contenu d’un dossier.

Chaque session écrit son journal dans `.harness-state/sessions` de son dossier, sauf `HARNESS_SESSION_LOG_DIR`. Ce dossier n’est pas exclu de Git dans les autres projets : ajoutez-le à leur `.gitignore` si besoin.

## Ce que la page montre

- **Barre latérale** : les sessions avec leur état ; celles qui ont des sous-agents se replient sur eux. Un clic sur un agent ouvre sa conversation. Le champ **Rechercher** garde les sessions dont le titre ou le nom du dossier contient chacun des mots tapés, sans tenir compte des majuscules ni des accents. Il parcourt aussi les sessions trop anciennes pour la liste, dans la limite des trente plus récentes que le lanceur connaît. **Échap** vide le champ. Le bord droit de la barre se tire pour l’élargir ou la resserrer, de 200 à 480 pixels. Au clavier, on peut aussi le régler avec les flèches, **Début** et **Fin**. Un double-clic revient à la largeur d’origine. La largeur reste dans ce navigateur.
- **Fil** : messages, cellules de la session (repliables, avec code et sortie), délégations, remises des workers et des branches, échecs et interruptions de tour.
- **Nouveaux essais et échecs du fournisseur** : pendant l’attente d’un nouvel essai, le bas du fil de l’agent concerné dit « Nouvel essai 2/3 dans 4 s · limite de débit (429) » à la place de « Réflexion… ». La ligne disparaît à la réponse. Un tour ou un worker en échec affiche la catégorie de l’erreur et son statut HTTP, jamais le message du fournisseur.
- **Accès rapide aux cellules** : le bouton « Cellules » en haut à droite du fil ouvre un panneau flottant avec les cellules de l’agent affiché, la plus récente d’abord. Chacune se déplie sur place ; « Tout déplier » et « Tout replier » agissent sur toutes. Échap le ferme.
- **Questions en attente.** Pendant le tour, les questions `user.ask` restent au-dessus de la zone de saisie, même quand le fil défile. Choisis une option ou écris une réponse libre. Les flèches permettent de passer d’une question à l’autre sans perdre ton brouillon. Une fois la question traitée ou expirée, son statut apparaît dans le fil.
- **Zone de saisie** : **Entrée** envoie au repos et réoriente pendant un tour (`steer`). Une réorientation acceptée s’affiche tout de suite dans le fil, en pointillés et « en attente » : l’agent la lit à sa prochaine décision, donc après la cellule en cours. Quand le journal la publie, elle devient un message ordinaire. Si le tour se termine avant de l’avoir lue, elle revient dans la zone de saisie avec un avis. **Maj+Entrée** ajoute une ligne. Le bouton carré arrête le tour (`interrupt`). Deux menus changent le modèle et l’effort de la session entre deux tours. À droite, l’indicateur de contexte donne les jetons utilisés, la fenêtre du modèle et la part occupée (« 117,9 k / 400 k · 29 % »).
- **Contexte** : un clic sur cet indicateur ouvre la répartition de ce que le principal envoie au modèle : invite système, définitions d’outils, messages de l’utilisateur, réponses et raisonnement de l’assistant, appels d’outil, résultats d’outil (cellules), résumé de compaction, espace libre. Chaque ligne donne un nombre de jetons, sa part de la fenêtre et le nombre d’éléments ; une barre segmentée les résume, avec un repère au seuil du compactage automatique. La page ne reçoit que des compteurs, jamais le contexte. Le panneau se relit à l’ouverture, à chaque nouvelle mesure et à chaque changement d’activité, y compris pendant un tour. Échap le ferme.
- **Compactage automatique à …** : en bas du même panneau, un menu choisit à partir de combien de jetons le contexte est résumé : le seuil d’origine (85 % de la fenêtre) ou un palier plus bas (50 k, 100 k, 150 k, 200 k, 300 k, 500 k, 750 k, sous le seuil d’origine). Le choix vaut pour la session et se fait entre deux tours ; les réglages gardent un seuil par défaut pour les prochaines sessions. La fenêtre affichée reste celle du modèle. Avec `--compaction off`, le panneau dit que la session n’a pas de seuil à régler.
- **Fournisseur** : à droite de l’indicateur de contexte, un second indicateur nomme le fournisseur du modèle sélectionné (« ChatGPT », « OpenCode Go »), suivi de la part utilisée de sa fenêtre la plus entamée quand il en annonce une. Un clic ouvre ses quotas et sa consommation : pour chaque fenêtre annoncée, une barre fine, le restant ou la part utilisée, et la remise à zéro en temps relatif ; puis, par modèle, le nombre d’appels et les jetons d’entrée (dont cache lu) et de sortie depuis le lancement du moteur, sous-agents et compaction compris. Les limites viennent des en-têtes des réponses déjà reçues. Pour OpenCode Go, le moteur lit en plus le point d’usage du fournisseur : le panneau montre alors, sous « Point d’usage du fournisseur · lu il y a … », les fenêtres « 5 heures », « Semaine » et « Mois » avec leur part utilisée, leur remise à zéro et « limite atteinte » quand le fournisseur le dit ; si la lecture échoue, une ligne dit pourquoi (« Quotas indisponibles : clé refusée », « hors abonnement », « réponse illisible », « fournisseur injoignable », ou « réponse 500 » avec le statut reçu). Tant qu’aucune limite n’est arrivée et qu’aucun point d’usage n’a été lu, le panneau dit « Aucune limite reçue de ce fournisseur pour l’instant : elles apparaissent après le premier appel, si le fournisseur les envoie. ». Les en-têtes de limite que le moteur ne sait pas ranger sont listés tels quels, bornés et masqués. L’indicateur se relit à chaque changement d’activité ou de modèle ; le panneau ouvert, aussi à chaque nouvelle mesure du contexte, y compris pendant un tour. Ouvrir ce panneau ferme celui du contexte, et inversement. Échap le ferme.
- **Conversation d’un sous-agent** : un clic sur un worker dans la barre latérale ouvre son fil : la consigne reçue, ses réponses, ses cellules et ses propres délégations. Sa saisie reste fermée : il reçoit ses consignes de l’agent qui l’a lancé. Pendant un tour, « Arrêter le tour » y interrompt la session et toute son équipe. Les messages viennent des extraits bornés du journal.
- **Cellules** : liste et détail de toutes les cellules de la session, filtrables par agent et par erreur.
- **Lots** : tableaux de lots partagés (état, propriétaire, version, titre), noms et versions des espaces, droits délégués à chaque worker, messages et progressions de l’équipe, rappels en attente. Relu à l’ouverture, à chaque changement d’activité et toutes les 2 s pendant un tour. Aucune valeur d’espace n’arrive dans la page.
- **Branches** : pendant un tour, les branches isolées des workers, leurs fichiers modifiés et le diff de chacun avec le point de départ. Une branche terminée s’intègre au projet ou s’abandonne, après confirmation, tant que le tour dure : à la fin du tour, le moteur supprime les branches non réglées. Le diff d’une branche qui travaille encore se lit à la demande. Ses vérifications et ce qui reste à faire viennent de sa remise.
- **Variables** : noms, types, taille et aperçu des variables du Python d’un agent, relus au repos sans appel au modèle. Pendant un tour, tant que la vue est ouverte, la liste suit l’agent choisi, principal ou worker : elle se met à jour à la fin de chacune de ses cellules, avec l’heure de l’instantané, et un point repère les variables nouvelles ou dont le type ou l’aperçu a changé depuis l’instantané précédent. Vue fermée, le moteur ne lit rien. Un clic ouvre le contenu, par tranches, et descend dans les listes et dictionnaires ; ce détail se lit au repos seulement. Un worker fermé garde l’aperçu pris à sa fermeture, sans détail. La colonne Taille ne s’affiche que pour les collections intégrées (listes, tuples, dictionnaires, ensembles, octets) : le moteur ne mesure rien d’autre sans risquer d’exécuter du code utilisateur. Une lecture attend la fin de la sauvegarde de reprise du tour précédent, et un tour attend la fin d’une lecture en cours.

- **Réglages** : état de chaque fournisseur, connexion et déconnexion, quotas et consommation de chaque fournisseur connecté (ligne dépliable sous son nom, même contenu que le panneau de la zone de saisie), modèle et effort de la session, modèle et effort par défaut, seuil du compactage automatique de la session et par défaut. Chaque ligne dit où sa valeur est enregistrée.

La rubrique Apparence des réglages choisit le thème : Système (par défaut, suit le réglage clair ou sombre de l’ordinateur), Sombre ou Clair. Le choix reste dans ce navigateur.

### Suivre un workflow

Dans le fil, ouvrez **Workflows** à côté de **Cellules**. Les exécutions sont celles du dossier, toutes sessions confondues. Pour une observation Python, chaque étape regroupe les passages successifs de la même fonction sous la racine. Dépliez-la pour examiner un passage, puis un appel, sa durée et son parent. Si une étape revient après une autre, elle reste distincte. Un échec interne reste visible même quand le parent termine normalement.

Les compteurs de la Factory proviennent des appels terminés des fonctions de revue, de contrôle et de traitement d’incident. Un critère vérifié peut être faux. Un incident traité ne prouve aucun envoi. Les exercices sur disque donnent aussi accès au candidat, aux vérifications et au diff de livraison. Les traces Python ne conservent ni arguments ni résultats. Quand le début d’une exécution coïncide avec une seule cellule terminée de l’agent principal, le panneau propose le compte rendu du tour ouvert dans le chat. Ce rapprochement par horaire donne du contexte. Il ne permet pas d’attribuer un fichier à une exécution précise.

Le suivi commence au premier appel annoté, après l’écriture du code. Dans un onglet visible, le panneau ouvert relit les traces environ chaque seconde, puis toutes les 500 ms pendant une exécution détectée. Un appel plus court peut apparaître déjà terminé. Seules les étapes commencées sont connues en Python. La Factory sur disque connaît aussi les étapes à venir.

## Premier lancement et fournisseurs

Quand aucun fournisseur n’est connecté, la page s’ouvre sur deux étapes : connecter un fournisseur, puis choisir le modèle et l’effort par défaut. « Plus tard » ferme ces étapes ; elles restent accessibles par les réglages.

- **ChatGPT** : une seule connexion, par l’abonnement. « Se connecter » demande au moteur de lancer la connexion par navigateur. La page affiche le lien d’autorisation à ouvrir, puis se met à jour seule quand la connexion aboutit. « Annuler » l’interrompt.
- **OpenCode Go** : colle la clé puis « Vérifier ». Le moteur l’enregistre dans le dossier privé des réglages (`~/.harness` ou `HARNESS_AUTH_DIR`) et vérifie l’accès. La clé ne revient jamais vers la page et n’entre pas dans le journal.
- **Clé d’environnement** : un fournisseur servi par `OPENAI_API_KEY`, `OPENCODE_GO_API_KEY` ou `OPENCODE_API_KEY` apparaît comme « Clé lue dans l’environnement ». Elle se change dans `.env.local`, pas dans la page.

Tant que le modèle courant n’a pas d’accès, les envois sont refusés et la page affiche la raison donnée par le moteur. Le modèle par défaut vaut pour les prochaines sessions de tous les projets ; `PI_MODEL` et la reprise d’une session passent avant lui.

## Limites connues

- **Sorties des cellules.** Le journal ne garde aucune sortie Python. La page affiche la sortie des cellules vues en direct. Après un rechargement ou une coupure, une cellule passée indique « sortie non observée » et montre seulement les compteurs du journal.
- **Code des cellules de la session.** Avec la compaction active, le journal inscrit le code à la fin de la cellule. Une cellule en cours relue après un rechargement n’a donc pas encore de code.
- **Questions.** Elles sont éphémères. Une question close pendant une coupure est marquée comme telle, sans sa réponse.
- **Variables en direct.** La liste change à la fin d’une cellule, pas pendant : une longue cellule garde l’instantané précédent. Le repère compare les aperçus, qui sont bornés : une modification au-delà des trois premiers éléments d’une liste de même taille n’est pas repérée. Le contenu d’une variable ne se lit pas pendant un tour.
- **Texte.** Les réponses sont mises en forme en Markdown : titres, listes, gras, italique, barré, code, tableaux, citations et liens. Le HTML d’une réponse reste du texte, et seuls les liens `http`, `https` et `mailto` sont cliquables. Les messages de l’utilisateur restent en texte brut.
- **Répartition du contexte.** Le total vient de l’usage mesuré par le fournisseur au dernier appel, quand il est connu ; sinon il est estimé, et le panneau le dit. La répartition est toujours une estimation (caractères du JSON ÷ 4, sans tokenizer), ramenée au total mesuré au prorata. Ce que l’hôte ajoute à chaque appel (environnement, avis, images jointes) n’est pas détaillé. Seul le principal est mesuré. Sans compaction, aucun usage n’est suivi : l’indicateur affiche « Contexte » et le panneau une estimation.
- **Quotas du fournisseur.** Le moteur ne lit que les en-têtes des réponses : limites de débit `x-ratelimit-*` (requêtes, jetons, jetons du projet) documentées par OpenAI, et fenêtres en pourcentage utilisé `x-…-primary-…` et `x-…-secondary-…` que lit le client Codex, nommées d’après leur durée annoncée (300 minutes : « 5 heures » ; 10 080 : « Semaine »). Aucune de ces familles n’a été observée sur une réponse réelle depuis Octave : si le fournisseur n’en envoie pas, le panneau reste sur « Aucune limite reçue ». OpenCode Go ne documente aucun en-tête de limite ; ses fenêtres de 5 heures, de la semaine et du mois se lisent à son point d’usage documenté (`GET https://opencode.ai/inference/go/v1/usage`, <https://opencode.ai/docs/go.md>). C’est le seul appel réseau que l’analytique ajoute : il part du moteur vers OpenCode, avec la clé OpenCode Go que le moteur détient, seulement quand un accès OpenCode Go est configuré et qu’une page demande l’analytique, et au plus une fois toutes les 60 secondes, échec compris (délai de 3 secondes, aucune redirection suivie, réponse lue jusqu’à 16 Kio). Comme l’indicateur de la zone de saisie relit l’analytique à chaque changement d’activité, cet appel peut partir environ une fois par minute pendant qu’une page est ouverte et que l’agent travaille, même si le modèle courant est celui d’un autre fournisseur. La clé ne quitte pas le moteur : elle n’entre ni dans une trame ni dans le journal. La réponse est validée strictement (état `ok` ou `rate-limited`, pourcentage de 0 à 100, date ISO) ; une seule fenêtre mal formée écarte toute la réponse. Changer ou retirer la clé oublie la lecture gardée. Cet appel n’a pas été observé contre le service réel depuis Octave. Aucun point d’usage n’est appelé pour ChatGPT : OpenAI n’en documente pas. Les limites affichées datent de la dernière réponse qui en portait, avec leur âge. La consommation repart de zéro à chaque lancement du moteur, reprise d’une session comprise, et ne compte pas les appels d’une session lancée ailleurs avec le même compte.
- **Seuil de compactage.** Le seuil choisi pour une session n’est pas repris par `--resume` : la session reprise repart du seuil par défaut. Un seuil plus haut que le seuil d’origine du modèle est ramené à celui-ci.
- **Une session par moteur et par page.** Chaque page suit la session de son moteur. Changer de session recharge la page.
- **Arrêt.** Tous les moteurs s’arrêtent avec le lanceur, sur Ctrl+C ou un signal d’arrêt, et quand le premier moteur s’arrête. Un lanceur tué de force (`kill -9`) laisse ses moteurs tourner.

## Pannes et reprises

- Après une coupure, le client se reconnecte seul, d’abord après 0,5 s puis jusqu’à 15 s entre deux essais, sans limite. Il reprend au dernier `seq` reçu et ignore les événements et les résultats déjà vus.
- Un message envoyé hors ligne attend la reconnexion. Une réorientation, une réponse ou un arrêt demandés hors ligne sont refusés tout de suite : ils n’ont de sens que sur l’instant.
- Un envoi dont l’accusé s’est perdu n’est jamais renvoyé d’office. La relecture le confirme par son UUID. Sinon le texte revient dans la zone de saisie.
- Le brouillon est gardé par session dans le navigateur. L’onglet conserve aussi les envois incertains et leurs UUID dans `sessionStorage` si le navigateur l’autorise. Un renvoi explicite inchangé utilise le même UUID dans la session ou ses reprises successives.
- Une trame illisible, inconnue ou mal formée est comptée et ignorée. Une trace réduite par le moteur (`omitted`) est signalée sur sa cellule.
- Chaque vue a sa barrière d’erreur : une vue en panne affiche « Recharger la vue », le reste continue.
- Un moteur d’une autre version de protocole et l’arrêt normal du moteur mettent fin aux essais automatiques.

## Sécurité locale

- Le moteur garde ses contrôles `Host`, `Origin` et jeton. Le lanceur lui déclare les deux origines de la page par `--allow-origin`. La page se connecte directement au moteur, sans relais.
- Le serveur de la page n’écoute que sur `127.0.0.1`, vérifie `Host`, n’envoie aucun en-tête CORS et sert une politique de contenu stricte : scripts, styles et polices du même serveur, connexion au seul moteur.
- Le jeton du moteur n’est écrit ni dans la page, ni dans une URL de la page, ni dans le terminal. Le lien d’ouverture porte dans son fragment une clé à usage unique, valable dix minutes. La page l’échange contre l’adresse et le jeton, puis l’efface de la barre d’adresse. Le jeton du moteur et le secret de la page restent en mémoire.
- Le navigateur garde un droit de réouverture dans `localStorage` par moteur. Ce droit est un secret. Quiconque le détient peut obtenir un accès à ce moteur et aux commandes du lanceur tant que les deux fonctionnent. Chaque réouverture le présente par POST à la même origine et reçoit un nouveau secret de page. Le droit cesse de fonctionner si le moteur change ou si le lanceur redémarre, même sur le même port. Une adresse copiée seule ne donne aucun droit à un autre profil.
- Limite sur une machine partagée : la clé de lancement apparaît dans le terminal (avec `--no-open`) ou, un court instant, dans les arguments de la commande qui ouvre le navigateur. Elle ne sert qu’une fois et expire en dix minutes, mais un autre utilisateur de la machine qui la lirait à temps obtiendrait le jeton. Le fichier `engine.json`, lui, n’est lisible que par son propriétaire.
- L’accueil et le lancement de moteurs (`/api/home`, `/api/start`) demandent, en plus des contrôles `Host`, `Origin` et JSON, un secret propre à la page, remis avec le jeton du moteur et gardé comme lui dans l’onglet. La page n’envoie qu’un chemin et, pour une reprise, un identifiant de session : le lanceur vérifie que le dossier existe, que la session est connue de ce dossier, et bâtit lui-même la commande.
- Chaque page n’autorise par sa politique de contenu que le moteur qu’elle a reçu : passer à une autre session ouvre une nouvelle page avec une nouvelle clé à usage unique.
- Les polices Geist sont embarquées. La page ne fait aucune requête hors de la machine.

## Architecture

| Dossier | Rôle |
| --- | --- |
| `gui/src/protocol/` | Client du protocole, sans interface : validation des trames, connexion, reprise, file d’envoi, accusés. |
| `gui/src/store/` | Réducteur pur des trames vers l’état d’affichage, et store qui prévient les vues. |
| `gui/src/views/` | Vues Preact. Elles ne lisent que le store. |
| `gui/server/` | Lanceur (`npm run gui`) et serveur local des fichiers construits. |

Le client et le réducteur se testent sans navigateur (`tests/interface-web.test.ts`). Les vues sont typées par `gui/tsconfig.json`, que `npm run check` vérifie. `npm run gui:build` construit `gui/dist/` avec Vite.
