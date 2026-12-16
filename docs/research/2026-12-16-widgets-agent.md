# Widgets de l'agent : conception du POC

16 décembre 2026. Branche `claude/widgets-poc`, non fusionnée.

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
e = await w.next_event(timeout=None)       # {'name', 'value', 'at'} ; None à expiration
w.events()                                 # vide la file sans attendre
await w.pin(True); await w.close(); await ui.list()
```

- **Lien avec l'outil d'attente.** `wait_any` accepte une poignée de widget, car `w.wait()` équivaut à `next_event()`.
- **Événements en attente.** Un événement non lu s'annonce à l'appel modèle suivant (`notice()`, comme les réponses aux questions). L'agent n'a donc jamais à bloquer une cellule en attendant un clic.
- **Durée de vie.** Un widget survit au tour : seules les attentes en cours sont annulées en fin de tour. Le moteur garde le HTML et la dernière donnée en mémoire, et les renvoie à toute page qui se connecte, comme les questions ouvertes.
- **Sans interface.** `ui.show` refuse clairement quand aucune interface ne peut afficher de widget, par exemple en `npm start`.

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

## Isolation

- **Route dédiée.** Le serveur de la page sert `widget-frame.html` avec sa propre politique de contenu : scripts et styles en ligne permis, `connect-src 'none'`, `frame-ancestors 'self'`. La page principale ne gagne que `frame-src 'self'`.
- **Pas de `unsafe-inline` dans la page principale.**
- **`sandbox="allow-scripts"` seul**, jamais `allow-same-origin` : le droit de réouverture est dans `localStorage`. L'origine opaque et `Cross-Origin-Resource-Policy: same-origin` interdisent tout sous-fichier, donc le cadre et son kit tiennent dans un seul fichier.
- **Injection et contrôle des messages.** Le fragment arrive par `postMessage`. Chaque côté vérifie `event.source` et les tailles, et les `emit` sont limités en débit.
- **Exfiltration.** Le widget peut naviguer sa propre iframe vers une URL, donc il pourrait faire sortir des données. Ce n'est pas un canal nouveau : l'agent a déjà `web.read` et `bash`. Les sujets n'exposent que ce que la page affiche déjà, masqué.

## Protocole (extension additive à la v1)

- **Trame du moteur.** `{type:"widget", op:"open"|"data"|"pin"|"close", ...}`, masquée et limitée à 256 Kio. Les mises à jour rapides fusionnent : seule la dernière part.
- **Commande de la page.** `{type:"widget_event", id, widget, name, value}`, suivie d'un accusé.
- **Journal.** `widget_shown` : `widgetId`, `cellId`, extrait masqué du titre, `htmlChars`. Il ne contient jamais le HTML, la donnée ni les événements. Une session relue sans moteur affiche « contenu non conservé » à la bonne place.

## Consigne

Une ligne pour le principal, derrière `OCTAVE_WIDGETS=on`, désactivé par défaut. L'aide-mémoire est dans `print(ui)`, et `help(ui.show)` donne le kit JavaScript.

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
- **Avis non relevé.** L'avis d'événement en attente arrive bien au modèle (test hors réseau). Mais au tour suivant l'agent répond ne pas l'avoir vu : il a découvert les clics en lisant `w.events()`. L'avis était pourtant joint au premier appel de ce tour. Sa réponse ne dit pas s'il l'a ignoré ou s'il le nie à tort ; les essais suivants le diront.
