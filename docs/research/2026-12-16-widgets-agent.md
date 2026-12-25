# Widgets de l'agent : conception du POC

16 décembre 2026. Branche `claude/widgets-poc`, fusionnée dans `main` le 17 décembre derrière `OCTAVE_WIDGETS=on`, coupé par défaut. Le même jour, ils deviennent actifs par défaut dans les moteurs de la GUI (`--widgets on`, passé par le lanceur) ; `OCTAVE_WIDGETS=off` les coupe.

## But

Donner à l'agent une surface qu'il compose lui-même pour expliquer (schéma, tableau, comparaison) ou montrer un avancement. Cette surface se met à jour toute seule à partir de l'état du harnais et des données que pousse son Python, et elle renvoie des événements à l'agent. Le POC cherche la forme sous laquelle l'agent s'en sert de lui-même et avec succès.

Choix arrêtés avec Dabi :
- **Forme** : HTML et JavaScript libres, plus un objet `octave` qui sert de kit de développement.
- **Placement** : le widget apparaît dans le fil, sous la cellule qui l'a créé, et on peut l'épingler.
- **Retour** : des événements que lit le Python de l'agent, et un brouillon proposé dans la zone de saisie. Le widget ne parle jamais à l'agent à la place de la personne.
- **Cadre** : branche à part, widgets éphémères.

## Modèle de référence

Le standard MCP Apps (spécification du 26 janvier 2026) fonctionne ainsi :
- un outil désigne une page HTML (`ui://`) ;
- l'hôte l'affiche dans une iframe isolée, derrière un relais ;
- les deux dialoguent en JSON-RPC par `postMessage`, et la page peut rappeler l'hôte.

Octave n'est pas un serveur MCP, et l'agent n'a qu'un outil. Le POC reprend donc la mécanique, et non le protocole : l'iframe isolée et les messages viennent de MCP Apps, l'API vient de la façade Python habituelle.

## Côté agent : la façade `ui`

Elle suit le modèle de `user` (`harness_user.py`) : des `host_request` vers l'hôte, et une attente annulable par `wait_request`.

```python
w = await ui.show(html, title="Avancement", data={"fait": 0, "total": 8}, pin=False)
await w.update({"fait": 3, "total": 8})   # remplace data, le widget reçoit on('data')

@w.on("choisir")                           # répond seul, même après le tour, sans appel au modèle
async def choisir(e):                      # e = {'name', 'value', 'at'}
    await w.update({"choix": e["value"]})

w.wake_on("approfondir")                   # ce clic, hors tour et sans gestionnaire, ouvre un tour (wake=[…] dans ui.show)
e = await w.next_event(timeout=None)       # pendant la cellule seulement ; None à expiration
w.events()                                 # vide la file sans attendre
await w.pin(True); await w.close(); await ui.list()
```

- **Lien avec l'outil d'attente.** `wait_any` accepte une poignée de widget, car `w.wait()` équivaut à `next_event()`.
- **Gestionnaires.** `w.on(nom, f)` installe dans le kernel une écoute qui répond seule à `octave.emit(nom, …)`, voir « Gestionnaires autonomes » plus bas.
- **Événements en attente.** Un événement qu'aucun gestionnaire ne prend et qu'aucune cellule n'attend s'annonce à l'appel modèle suivant (`notice()`, comme les réponses aux questions). Hors tour, cet appel n'arrive qu'au prochain message de la personne, sauf pour un nom de réveil, voir « Réveil par un widget » plus bas.
- **Durée de vie.** Un widget survit au tour, et ses gestionnaires avec lui : seules les attentes des cellules finissent avec elles. Le moteur garde le HTML et la dernière donnée en mémoire, et les renvoie à toute page qui se connecte, comme les questions ouvertes.
- **Sans interface.** La façade n'existe que dans un moteur lancé avec `--widgets on`, ce que fait le lanceur de la GUI depuis le 17 décembre 2026 (`OCTAVE_WIDGETS=off` la coupe, `OCTAVE_WIDGETS=on` l'impose à `npm run serve`) : en `npm start`, dans le chat ou dans un moteur détaché rejoint par la TUI, `ui` n'existe pas. Si aucune page n'est branchée au moteur, `ui.show` refuse clairement.

## Côté page : l'objet `octave`

Le HTML est un fragment. Ses `<script>` s'exécutent dans l'iframe, qui fournit :

| API | Effet |
| --- | --- |
| `octave.data`, `octave.on('data', f)` | Dernière donnée poussée par Python ; `f` est rappelée à chaque `w.update`. |
| `octave.subscribe(sujet, f)` | État du harnais, poussé à chaque changement. Sujets : `session`, `agents`, `cells` (métadonnées sans sortie), `workflows`, `lots`. Rend une fonction de désabonnement. |
| `octave.emit(nom, valeur)` | Événement vers le Python de l'agent (16 Kio au plus). |
| `octave.draft(texte)` | Propose un texte dans la zone de saisie ; la personne l'envoie elle-même. |
| `octave.theme` + variables CSS `--bg`, `--text`, `--muted`, `--line`, `--green`, `--red`, `--amber`… | Thème de la page, mis à jour au changement. |

La hauteur de l'iframe suit son contenu. Un widget doit pouvoir être remonté à tout moment (rechargement, épinglage) : tout son état vient de `data` et des abonnements.

## Schémas de flux et styles du kit

Écrire un schéma en HTML/SVG libre coûte cher à l'agent : à l'essai 1, il a préféré une liste numérotée. Le kit offre donc un schéma prêt à remplir.

- **`w = await ui.flow(spec)`** prend la spec de [flow-explainer](https://github.com/DabiK/flow-explainer) : `nodes`, `edges`, `steps` avec `show`, `hide`, `highlight`, `focus`, `flows`. Une spec écrite pour le skill s'affiche donc telle quelle.
- **Contrôle avant l'envoi.** La spec est vérifiée en Python, comme le fait la CLI du skill : ids inconnus ou en double, lien montré avant ses blocs, surlignage ou paquet sur un élément invisible. L'erreur cite l'étape et les ids en cause. Une erreur du cadre n'atteindrait que la page, pas la cellule de l'agent.
- **Pilotage en direct.** `await w.goto(n)` change d'étape. `await w.status(id, 'running' | 'done' | 'error')` marque un bloc. `await w.redraw(spec)` remplace le schéma. Sans `steps`, tout est visible, ce qui sert de tableau d'état piloté par l'agent ou par `octave.subscribe`.
- **Côté page.** `octave.flow(élément, spec)` dessine le même schéma dans un widget écrit à la main.
- **Pas de nouveau protocole.** `ui.flow` est un `ui.show` avec un fragment fixe et la spec en donnée. Le journal ne garde toujours que les tailles.

Le rendu est volontairement plus sobre que celui du skill :

| flow-explainer | Widgets d'Octave |
|---|---|
| Vue isométrique, formes en volume | SVG plat : rectangles arrondis, liseré de couleur, petit signe pour `store`, `queue`, `document`, `gate`, `cache` ; halo pointillé pour `agent` |
| Placement ELK (2 Mo) calculé par la CLI | Placement en couches écrit à la main, quelques Ko, calculé dans le cadre ; ordre d'écriture puis deux passes de barycentre, liens retour contournés par-dessous |
| Caméra isométrique, zoom jusqu'à ×2,4 | Cadrage par `viewBox`, zoom jusqu'à ×2,2 |
| `at`, `icon`, `spread`, `actions` | Acceptés, ignorés |

Les couleurs du skill (`orange`, `blue`, `green`, `violet`, `red`, `teal`, `yellow`, `slate`) deviennent des variables `--o-*`, réglées pour le thème sombre et le thème clair. Le vert et le rouge reprennent ceux de l'app.

Le cadre intègre les polices de l'app, Geist et Geist Mono (alphabet latin, licence OFL), en `data:`. C'est la seule source de police que sa politique de contenu autorise. Les caractères hors de cet alphabet retombent sur la police du système.

Le cadre fournit aussi des styles prêts, aux couleurs de l'interface : `button`, `.o-card`, `.o-row`, `.o-stack`, `.o-muted`, `.o-tag`, `.o-dot` (`.ok`, `.err`, `.run`), `.o-bar > i` (avec `--v`), `.o-table`.

## Isolation

- **Route dédiée.** Le serveur de la page sert `widget-frame.html` avec sa propre politique de contenu : scripts et styles en ligne permis, `connect-src 'none'`, `frame-ancestors 'self'`. La page principale ne gagne que `frame-src 'self'`.
- **Pas de `unsafe-inline` dans la page principale.**
- **`sandbox="allow-scripts"` seul**, jamais `allow-same-origin` : le droit de réouverture est dans `localStorage`. L'origine opaque et `Cross-Origin-Resource-Policy: same-origin` interdisent tout sous-fichier, donc le cadre et son kit tiennent dans un seul fichier.
- **Injection et contrôle des messages.** Le fragment arrive par `postMessage`. Chaque côté vérifie `event.source` et les tailles, et les `emit` sont limités en débit.
- **Exfiltration.** Le widget peut naviguer sa propre iframe vers une URL, donc il pourrait faire sortir des données. Ce n'est pas un canal nouveau : l'agent a déjà `web.read` et `bash`. Les sujets n'exposent que ce que la page affiche déjà, masqué.

## Protocole (extension additive à la v1)

- **Trame du moteur.** `{type:"widget", op:"open"|"data"|"pin"|"close", ...}`, masquée et limitée à 256 Kio. Les mises à jour rapides fusionnent : seule la dernière part.
- **Commande de la page.** `{type:"widget_event", id, widget, name, value, gesture?}`, suivie d'un accusé. `gesture: true` dit que la page a vu l'événement suivre un clic ou une touche dans le cadre ; un ancien client ne l'envoie pas, et ses événements ne réveillent jamais l'agent.
- **Journal.** `widget_shown` : `widgetId`, `cellId`, extrait masqué du titre, `htmlChars`. Il ne contient jamais le HTML, la donnée ni les événements. Une session relue sans moteur affiche « contenu non conservé » à la bonne place. Un tour réveillé par un widget a `turn_started.data.origin: "widget"` et, à la place de `user_message`, un `widget_wake` : `widgets: [{widgetId, events}]`, des ids et des compteurs seulement.

## Consigne

Une ligne pour le principal, dans les moteurs de la GUI. D'abord coupée par défaut derrière `OCTAVE_WIDGETS=on`, elle y est active par défaut depuis le 17 décembre 2026, par le drapeau `--widgets on` que passe le lanceur ; `OCTAVE_WIDGETS=off` la retire. L'aide-mémoire est dans `print(ui)`, et `help(ui.show)` donne le kit JavaScript.

Sans widgets (hors des moteurs de la GUI, ou avec `OCTAVE_WIDGETS=off`), la façade `ui` n'existe pas : le bootstrap ne l'importe pas, le moteur refuse les requêtes `ui.*` et n'envoie aucune trame de widget. Une variable `ui` de l'agent passe alors dans une branche et dans la reprise comme toute autre variable.

## Mesures des essais réels

1. **Fumée.** Un appel guidé, avec la console du navigateur sans erreur de politique de contenu.
2. **Trois demandes sans mention des widgets :**
   - une explication d'architecture ;
   - un avancement sur des délégations ;
   - un choix entre options.

Pour chacune, on relève :
- si l'agent a utilisé un widget sans qu'on le lui demande ;
- si le widget a fonctionné du premier coup ;
- le HTML écrit ;
- les abonnements utilisés ;
- le coût.

## Résultats

### Fumée (16 déc. 2026, gpt-6.2-sol, effort élevé)

- **Affichage.** La cellule guidée s'exécute en 0 s. Le widget apparaît sous sa cellule, montre « Compteur : 2 » après `w.update`, et l'abonnement `agents` affiche « 1 agent(s) : session running ». La console ne montre aucune erreur de politique de contenu.
- **Retour.** Deux clics sur le bouton du widget arrivent dans `w.events()` dans l'ordre, avec leur horodatage. `ui.list()` rend `pending: 0` après la lecture.
- **Défaut trouvé et corrigé.** Au premier affichage le cadre restait blanc : l'iframe annonçait `ready` avant que la page ait branché son écouteur, et le message se perdait. L'écouteur est maintenant branché dans le même passage que l'insertion de l'iframe (`useLayoutEffect`). Le cas n'apparaît qu'avec un vrai navigateur et une page déjà chargée, d'où sa découverte à cet essai.
- **Avis non relevé.** L'avis d'événement en attente arrive bien au modèle (test hors réseau). Mais au tour suivant l'agent répond ne pas l'avoir vu : il a découvert les clics en lisant `w.events()`. Un test hors réseau rejoue ce cas : clic entre deux tours, avis joint au premier appel du tour suivant, une seule fois. L'agent avait donc l'avis sous les yeux et l'a ignoré.

### Essai 1 : explication d'architecture, sans primitive de schéma

- **Demande.** « Explique-moi comment un appel à task.spawn traverse le harnais, depuis la cellule Python jusqu'au démarrage de l'agent enfant. Reste court. »
- **Résultat.** Aucun widget. L'agent lit le code en 7 cellules `bash`, puis répond par une liste numérotée en trois temps, juste et bien sourcée. Contexte final : 14,6 k jetons.
- **Lecture.** La consigne générique (« préfère un widget quand une image explique mieux ») ne suffit pas quand le visuel demande d'écrire du SVG à la main. C'est ce qui a motivé `ui.flow`.
- **Contrôle guidé de `ui.flow`.** Une cellule fixe affiche ce même parcours en 5 étapes. Les points vérifiés :
  - les paquets circulent avec leur étiquette ;
  - `w.status('child', 'running')` met le bloc en ambre ;
  - `goto` pilote l'étape ;
  - le thème clair et le thème sombre sont lisibles ;
  - un graphe ramifié avec lien retour reste sans chevauchement.

### Essai 1 bis : même demande, avec `ui.flow` dans la consigne

- **Sans suggestion.** La demande est mot pour mot celle de l'essai 1. Il n'y a toujours aucun widget : 7 cellules de lecture, puis une liste numérotée. Contexte : 19,2 k jetons.
- **Avec « Montre-le-moi. »** L'outil n'est pas nommé. L'agent lance `help(ui.flow)`, puis écrit une spec valide du premier coup (2 cellules, environ 1,3 k jetons de plus) : 4 blocs, 3 liens, 3 étapes avec paquets. Il termine par une phrase qui renvoie au schéma.
- **Défaut révélé.** L'agent impose `direction: 'LR'` et des étiquettes longues. Le schéma fait environ 950 px pour 690 disponibles, et son texte descend vers 8 px. La direction devient donc une préférence : un flux en ligne qui ne tient pas sans réduire son texte de plus d'un cinquième passe de haut en bas. Le choix est refait quand la largeur change.
- **Lecture.** Les primitives suffisent à faire un bon schéma. Ce qui manque, c'est le réflexe de s'en servir sans qu'on le demande. La consigne, une ligne parmi d'autres, ne le crée pas. Pistes à mesurer :
  - un exemple dans la consigne ;
  - une règle « toute explication de flux à plus de trois acteurs passe par `ui.flow` » ;
  - un modèle moins sensible au « reste court ».
- **Contenu non conservé.** Un widget vit dans la mémoire du moteur. Une session relue ou reprise après un redémarrage affiche donc « contenu non conservé » à sa place : c'est le choix « éphémère » du POC. Pour qu'un widget survive, il faudrait garder son HTML et sa donnée dans le dossier privé de la session, hors du journal.

### Essai 2 : avancement sur des délégations

- **Demande.** « Délègue à trois agents en parallèle : chacun compte les lignes des fichiers .ts d'un dossier (src, gui/src, tests), puis donne-moi le total. Tiens-moi au courant pendant que ça tourne. »
- **Résultat.** Aucun widget. L'agent lance trois enfants et annonce chaque remise par une notification (« `src/` : 10 439 lignes comptées. Il reste 2 comptage(s). »). Il conclut par un tableau Markdown : 154 fichiers, 30 665 lignes.
- **Coût estimé.** 0,076 $ : 16 appels sur 4 agents.
- **Lecture.** La GUI montre déjà les enfants (cartes, état, durée). Les notifications suffisent donc ici, et un widget d'avancement aurait doublé l'existant. Les sujets `agents`, `workflows` et `lots` n'ont été exercés que par l'essai de fumée (`agents`) : `workflows` et `lots` n'ont tourné dans aucun essai réel.

### Essai 3 : choix entre options

- **Demande.** « Je dois choisir comment nommer les widgets de ce POC dans l'interface. Propose-moi trois noms avec leurs avantages, et laisse-moi choisir. »
- **Résultat.** C'est le premier widget créé **sans demande** : trois cartes `.o-card` côte à côte, chacune avec un bouton « Choisir « … » » qui appelle `octave.draft`. Le texte de la réponse reprend les trois options et précise que « les boutons ci-dessus préparent un brouillon sans l'envoyer ». Le clic remplit la zone de saisie (« Je choisis « Widget ». ») sans rien envoyer.
- **Coût estimé.** 0,028 $ : 4 appels.
- **Lecture.** Le widget gagne là où le texte ne sait pas faire : une action. Pour expliquer ou suivre, le modèle reste au texte, ou aux primitives natives comme `user.notify`.

### Coûts

Les coûts sont des estimations calculées par le harnais (`totalFromProvider: false`) sur gpt-6.2-sol, effort élevé :

| Essai | Coût estimé |
|---|---|
| Fumée | 0,017 $ |
| Essai 1 | 0,044 $ |
| Contrôle guidé `ui.flow` | 0,021 $ |
| Essai 1 bis | 0,069 $ |
| Essai 2 | 0,076 $ |
| Essai 3 | 0,028 $ |
| Vérifications après relecture (4 cellules dictées) | 0,059 $ |
| **Total** | **≈ 0,32 $** |

La session de test de la personne sur son instance n'est pas comptée ici. Elle a demandé une explication de `task.spawn`, puis « Montre le moi », et a obtenu un schéma `ui.flow`.

### Relecture indépendante

Un relecteur distinct a reçu le diff, le critère de validation et `AGENTS.md`. Il a relevé 9 défauts.

**Corrigés, chacun avec un test hors réseau qui échouait avant :**

- **Brouillon imposé.** Un script pouvait écrire en boucle dans la zone de saisie, devant le texte en cours de frappe. Désormais, un brouillon n'est accepté que si trois conditions sont réunies :
  - la page a une activation récente (`navigator.userActivation.isActive`) ;
  - le focus est dans le cadre de ce widget ;
  - le dernier brouillon accepté date d'au moins 2 s.
  - Un brouillon accepté retire le focus du cadre : un autre brouillon demande que le focus y revienne. L'activation du navigateur dure encore quelques secondes, donc un cadre qui reprend le focus par script pourrait en proposer un second sans nouveau clic. Le brouillon ne remplit qu'une zone vide ; sinon « Remplacer ma saisie » ou « Ignorer » s'affiche, et la saisie reste intacte.
  - **Vérification avec de vraies entrées.** Un widget appelle `octave.draft("intrus")` toutes les 400 ms.
    - La personne tape dans la zone de saisie : la page est active, mais tout est refusé, car le focus n'est pas dans le widget.
    - Un clic sur « Proposer » est accepté.
    - Avant la consommation du geste, « intrus » remplaçait la proposition 2 s plus tard. Après, plus rien n'arrive pendant 7 s.
  - Le contrôle de focus et la consommation du geste vivent dans la vue. Seule la règle de débit est testée hors navigateur.
- **Étape ramenée par une marque.** Une marque d'état ramenait la personne à l'étape de l'agent, et la dernière marque effacée restait affichée. Désormais :
  - chaque donnée de schéma porte `status`, même vide, et une révision `stepRev` ;
  - le cadre n'applique une étape qu'à une nouvelle révision.
  - Un essai réel l'a vérifié : à l'étape 3, l'agent marque puis efface un bloc ; le schéma reste à l'étape 3.
- **Erreur brute du contrôle.** `check_flow` levait un `TypeError` sur une liste imbriquée et laissait passer un id de lien non textuel. Il refuse désormais ces cas avec un message.
- **Reprise coupée.** Une page qui revenait pouvait être coupée en « Client trop lent » pendant la reprise. Les widgets ouverts sont désormais rejoués hors plafond, comme le journal.
- **Messages non bornés côté page.** La page borne désormais les messages qu'un cadre lui envoie :
  - 16 abonnements au plus par widget ;
  - la valeur d'un `emit` est contrôlée (JSON de 16 Kio au plus), même si le cadre contourne son kit ;
  - les erreurs affichées sont limitées à 5 par seconde.
- **Pas de moyen d'arrêter un widget.** Un bouton « Masquer » démonte le cadre, et son script s'arrête.
- **Poignée perdue.** `await ui.close(id)` ferme un widget sans sa poignée ; les ids viennent de `await ui.list()`.
- **Cadre ouvert seul.** La politique du cadre commence par `sandbox allow-scripts`. Il reste isolé même ouvert directement, sans l'attribut de l'iframe.
- **Événement perdu à l'expiration** (corrigé après la fusion). L'hôte retirait l'événement de la file dès l'attente : si `next_event(timeout=…)` expirait, ou si une autre source gagnait `wait_any`, il était perdu. Une attente (`ui.wait`) ne prend plus rien. Python prend l'événement (`ui.take`) juste avant de le rendre.

**Non corrigés (POC) :**

- **Épinglage local.** L'épinglage fait dans la page reste local : le moteur ne le connaît pas, et `ui.list()` l'ignore.
- **WebRTC non vérifié.** On n'a pas vérifié dans un navigateur si WebRTC (STUN) échappe à `connect-src 'none'`.
- **Écarts à `AGENTS.md`.**
  - Aucun scénario Gherkin : la branche était un POC, fusionnée ensuite derrière un drapeau coupé par défaut.
  - `0cacdc0b2` (`fix`) a reçu son test au commit suivant.
  - `09361c4b1` mêle plusieurs sujets.

### Relecture avant fusion (17 déc. 2026)

Un second relecteur a lu les commits que personne n'avait relus et le comportement sans drapeau. Il a bloqué la fusion sur deux constats, corrigés avec un test hors réseau qui échouait avant :

- **`ui` utilisable sans drapeau.** Le drapeau ne retirait que la consigne : sans lui, `ui.show` marchait dès qu'un moteur de GUI était branché, envoyait une trame et écrivait `widget_shown` au journal. La façade, le tableau des widgets et les requêtes `ui.*` n'existent plus qu'avec `widgets: true`.
- **Variable `ui` perdue.** Une variable de l'agent nommée `ui` n'était ni copiée dans une branche ni sauvegardée pour la reprise, sans le signaler. Seule la façade elle-même est désormais écartée, comme pour `reminder`.

**Non bloquants, laissés ouverts :**

- `1829dd41d` (`fix`) n'a de test que pour son texte d'aide. Le contrôle du focus, l'appel de `placeProposal`, la limite d'abonnements et le débit des erreurs vivent dans la vue et ne sont pas testés hors navigateur.
- La remise hors plafond d'une page qui revient repousse la coupure du client lent à la trame suivante. Sur un vrai socket, une page coupée qui revient reçoit de nouveau tous ses widgets. Ce n'est pas vérifié.
- L'invite n'est pas recalculée à la reprise. Une session lancée avec le drapeau puis reprise sans lui garde la consigne des widgets, alors que `ui` n'existe plus ; dans l'autre sens, la façade existe sans consigne.
- Avec le drapeau, une variable `ui` de l'agent est sauvegardée, mais la façade la remplace à la reprise, car le bootstrap passe après la restauration. `reminder` suit la même règle.

### Gestionnaires autonomes (18 déc. 2026)

**Constat.** Une personne a cliqué dans un widget après la fin du tour. L'agent avait écouté les clics par `await w.next_event()` dans une cellule, et cette cellule était finie. Le JS du widget annonçait l'analyse, mais les trois clics sont restés en file jusqu'au message suivant (« c'est normal ? »). Le widget paraissait figé, alors que son traitement, une classification par `decide`, n'avait pas besoin du modèle.

**Choix.** Le widget doit pouvoir tourner seul : un clic hors tour ne réveille pas l'agent. On ajoute une primitive, pas une règle. Un gestionnaire Python vit dans le kernel, hors de toute cellule :

- **Installation.** `w.on(nom, f)`, ou `@w.on(nom)`, prend les événements de ce nom ; `'*'` les prend tous. `f` reçoit `{'name', 'value', 'at'}` et peut être une coroutine. Les événements passent un par un, dans l'ordre des clics. `w.off(nom)` retire un gestionnaire ; `w.off()` les retire tous, y compris depuis un gestionnaire, qui finit alors son travail. Un gestionnaire doit rester court : son code synchrone tient le kernel, et un travail long passe par `await asyncio.to_thread(...)`.
- **Routage dans l'hôte.** Le tableau des widgets connaît les noms pris (`ui.listen`) et les remet au gestionnaire (`ui.next`), sans les annoncer au modèle ni les mettre dans `w.events()`. Les autres noms suivent l'ancien chemin. Quand le gestionnaire s'arrête, ou que son attente est abandonnée sans être reposée, ce qu'il n'a pas lu revient à l'agent : aucune file ne reste sans lecteur. `ui.list()` montre les noms pris (`handlers`).
- **Requêtes détachées.** Une requête hôte prend le signal de la cellule qui tourne à son arrivée. Un gestionnaire qui travaille pendant une cellule sans rapport perdrait donc ses requêtes (`ui.next`, `ui.fault`, `decide`, `ui.update`) avec l'interruption de cette cellule. L'écoute tourne dans un contexte détaché (`rlm.repl.detached_context()`) : pas de cellule, et chaque requête porte `detached: true`. L'hôte ne la lie qu'à la vie du kernel, ne la rattache à aucune cellule au journal (`decide`), et ne la compte pas comme une requête de cellule en vol : l'inventaire des noms pour la compaction reste possible pendant l'écoute. `shared` et `team.send`, qui refusent les clés inconnues, admettent `detached`. Les `print` de l'écoute ne s'affichent nulle part.
- **Échecs visibles.** Une exception du gestionnaire n'arrête pas l'écoute, `KeyboardInterrupt` et `SystemExit` compris (une interruption de cellule peut atterrir dans son code synchrone). `w.errors()` garde la trace dans le kernel (20 au plus). L'appel modèle suivant reçoit `[Gestionnaire de widget en échec · w2-… · analyser : ValueError (×2) · w.errors() donne la trace]`, avec des noms seulement : huit au plus par widget, sur une ligne sans crochet. Une file de gestionnaire pleine (256) perd ses plus anciens événements et l'annonce. Le journal n'en garde rien.
- **Façades.** Hors tour, `ui`, `decide` et `shared` répondent ; `user` et `team` restent réservés au tour.

**Relecture.** Un relecteur distinct a reçu le diff, le critère et `AGENTS.md`. Il a bloqué sur l'interruption d'une cellule sans rapport : le premier correctif ne protégeait que l'attente déjà posée, pas `ui.fault` ni l'attente reposée ensuite, et l'écoute pouvait mourir en laissant une file sans lecteur. Il a aussi relevé l'inventaire des noms bloqué par l'écoute, `w.off` dans un gestionnaire qui annulait son propre travail, et un avis d'échec non borné. Chaque point est corrigé avec un test qui échouait avant. Restent deux courses étroites, sans test : un clic déjà remis à l'écoute quand `w.off()` l'annule, et un clic dont le nom est retiré pendant son transit, sont perdus.

**Non retenu.** Réveiller l'agent à chaque clic coûterait un tour de modèle par clic, et un widget pourrait relancer l'agent sans message de la personne. Le réveil reste donc une option : l'agent la demande nom par nom, sur un widget, avec une origine de tour distincte d'un message de la personne et un garde-fou contre un `emit` sur minuterie. Voir « Réveil par un widget ».

### Réveil par un widget (18 déc. 2026)

**Constat.** Un gestionnaire `w.on` ne suffit pas quand un clic a besoin du modèle : approfondir un point, réécrire, choisir la suite. Hors tour, ce clic attendait le message suivant de la personne. Or le widget doit pouvoir tourner seul, et parfois il n'a pas besoin de l'agent : réveiller à chaque clic n'est pas un comportement par défaut. C'est une primitive que l'agent choisit.

**Choix.**

- **Opt-in par nom.** `ui.show(…, wake=['nom'])`, `w.wake_on('nom')` et `w.wake_off(nom)` (requête `ui.wake`). `'*'` vise tout événement sans gestionnaire. `ui.list()` montre `wake`. Sans nom choisi, rien ne change. Un nom retiré ne réveille plus, même pour un clic déjà reçu. `ui.flow` n'a pas l'option : son schéma n'émet aucun événement.
- **Quand.** Seul un événement de ce nom qui ne trouve ni gestionnaire `w.on`, ni cellule en attente (`next_event`), demande le réveil. Moteur au repos : il ouvre un tour (`EngineHub`). Pendant un tour : le clic est repris dans ce tour, comme une réponse tardive à une question (`lateAnswer` dans `repl-tool.ts`), sauf si une remise `task.finish` est prête : un clic ne corrige pas la demande, la remise part telle quelle. S'il arrive après la dernière décision du tour, ou pendant le lot d'une remise, le moteur ouvre un tour réveillé à sa fin. Un tour réveillé qui ne démarre pas (session fermée entre-temps, registre de reprise indisponible) rend ses widgets à l'avis du prochain appel du modèle, sans nouveau réveil. Session fermée ou accès au modèle absent (`unavailableReason`) : l'événement reste en file et s'annonce au prochain message. Une interruption de la personne éteint le réveil en attente ; l'événement, lui, reste annoncé au tour suivant.
- **Origine.** Le texte du tour vient de l'hôte : `[Réveil par widget · w1-… (3) · la personne a agi dans le widget hors de ton tour ; ce n'est pas un message de sa part · …]`, des ids et des compteurs, jamais le nom ni la valeur d'un événement. Le moteur marque le journal juste avant le tour (`SessionLog.markWake`) : le premier message du tour devient `widget_wake` au lieu de `user_message`, et `turn_started` porte `origin: "widget"`. Les lecteurs existants ignorent le type inconnu ; aucun ne prend le réveil pour un message de la personne, ni pour le titre de la session. La page en fait une note : « Tour lancé par le widget « Analyse » (3 événements), sans message de ta part ». La TUI rattachée l'annonce de même et verrouille sa saisie pendant le tour. Un message de la personne pendant ce tour reste une réorientation.
- **Garde-fous de coût.** Un réveil suit un geste réel : la page joint `gesture: true` à l'événement quand son activation utilisateur est récente et que le focus est dans le cadre, comme pour `octave.draft`. Le cadre ne peut pas l'affirmer lui-même. Une minuterie ne réveille donc jamais l'agent. Le moteur attend 250 ms après le premier clic avant d'ouvrir le tour, pour que la rafale y entre ; un clic plus tardif est repris dans ce tour. Il sépare deux tours réveillés de 10 s au moins. L'activation du navigateur dure environ 5 s : un `emit` sur minuterie qui tombe dans cette fenêtre, juste après un vrai clic, passe pour un geste. Il peut ajouter quelques appels au tour en cours, ou un tour réveillé de plus, jamais une suite sans fin. Un réveil repris pendant un tour respecte le plafond d'appels du tour.

**Relecture.** Un relecteur distinct a reçu le diff, le critère et `AGENTS.md`. Il a bloqué sur une remise perdue : un clic de réveil pendant le lot d'un `task.finish` effaçait la remise prête, comme une réponse de la personne, et le modèle, rappelé, répondait en texte. Il a aussi relevé un tour annoncé aux pages qui pouvait ne jamais démarrer ni rendre de résultat, une annonce perdue quand le tour réveillé échoue avant son premier message, un `wake` de `ui.flow` sans effet, un nom retiré qui réveillait encore et la TUI rattachée qui ne voyait pas le tour. Chaque point est corrigé avec un test qui échouait avant.

**Limites.** Hors du journal, la session traite le texte du réveil comme la demande du tour : un worker lancé pendant ce tour le reçoit comme « Demande utilisateur source », et la reprise le montre comme dernier message. Ce texte dit lui-même qu'il ne vient pas de la personne, et il ne cite que des ids et des compteurs. Un réveil en attente ne part pas tout seul quand l'accès au modèle revient : il s'annonce au prochain message. La page ne montre pas un réveil différé par l'intervalle, et ne peut pas l'annuler.

### Limites connues

- **Sauvegarde partielle.** Une session qui garde une poignée `Widget` affiche « Sauvegarde partielle ». La poignée refuse d'être copiée, comme une `Question` de `user.ask`, et n'est donc pas restaurée à la reprise. C'est cohérent, puisque le widget lui-même ne survit pas au moteur.
- **Contenu en mémoire.** Une session relue ou reprise montre « contenu non conservé » à la place de chaque widget.
- **Rendu non testé dans Node.** Le rendu SVG et le cadrage ne sont vérifiés qu'à l'œil, dans Chrome. Le placement, le choix de direction, la politique du cadre et le protocole, eux, sont testés hors réseau.
