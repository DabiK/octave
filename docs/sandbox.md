# Isoler les enfants dans une micro-VM

[Présentation](../README.fr.md) · [Guide](guide.md) · [Exemple complet](exemples.md#une-usine-logicielle--du-ticket-à-la-mr-fusionnée)

Cette isolation est **expérimentale**. Sous [Windows natif](installation.md#version-téléchargée), seule l’exécution locale sans isolation est disponible. Les sous-agents restent actifs par défaut. Une demande explicite de VM ou de `authorize=` n’est jamais convertie en exécution locale.

L’agent principal reste local. Sur un Mac compatible, [l’installation standard](installation.md) choisit Gondolin pour les sous-agents d’un nouveau profil après un test réussi. Sinon, sans choix explicite, les sous-agents restent locaux. Pour isoler les enfants de `task.spawn`, `task.run` et `task.fork` avec [Gondolin](https://github.com/earendil-works/gondolin), ouvrez **Settings → Subagent sandbox** dans la page web. `scripts/install.sh` et `octave update` ont déjà préparé Gondolin (moteur de VM, Python Linux invité et image Alpine), sauf avec `--skip-gondolin`.

1. Cliquez sur **Verify** pour contrôler les prérequis locaux. Si le Python Linux ou l’image Alpine manque, **Prepare** lance le téléchargement. Vous pouvez suivre les étapes et annuler.
2. Choisissez **Gondolin VM** comme sandbox par défaut pour les prochaines sessions. Le choix reste dans `preferences.json` et s’applique à tous les projets.
3. Cliquez sur **Test sandbox**. Octave lance un enfant dans un dossier temporaire vide, exécute une cellule et affiche le temps de démarrage ou la cause de l’échec. Le test utilise le profil par défaut, ou celui de la session si le défaut est local.
4. Ouvrez une nouvelle session. Un moteur déjà lancé garde son profil, même si vous rechargez la page.

Vous pouvez aussi préparer Gondolin depuis le terminal après `npm run setup:python`, avec `npm run setup:gondolin`. La variable `OCTAVE_CHILD_SANDBOX` a priorité sur le choix enregistré au démarrage du moteur ; vide, elle compte comme absente. Comme les autres préférences, le choix enregistré vaut pour le chat et la page web : une demande ponctuelle (`npm start`) ne suit que la variable.

```bash
npm run setup:gondolin
OCTAVE_CHILD_SANDBOX=gondolin npm run chat
```

La préparation télécharge l’image Alpine et un CPython Linux 3.14.2 compatible avec les copies Python du parent. `npm run setup:python` garde ce CPython, et `octave doctor` dit si un élément manque. Sur Mac Apple Silicon, Octave utilise krun. Sur les autres plateformes compatibles avec le SDK 0.14, prévoyez QEMU : le bilan donne la commande à lancer.

- `gondolin` : l’enfant tourne dans une micro-VM avec un **accès complet** à son dossier, monté dans `/tmp/workspace`. Ses écritures touchent immédiatement l’hôte, et il peut envoyer des requêtes HTTP(S) vers des adresses publiques. Il ne voit rien d’autre de la machine. Seul un filtre `authorize=` du principal le restreint. L’ancien nom `gondolin-rw` désigne ce même profil.
- `local` ou absence de tout réglage : comportement habituel. Un échec de la sandbox ne relance pas l’enfant en local.

La VM n’ouvre que HTTP(S), sans TCP arbitraire ni WebSocket. Elle refuse les adresses internes (boucle locale, réseau privé, métadonnées du cloud), donc le moteur local d’Octave, et garde les fichiers temporaires dans la VM. `web.read` et `web.search` y fonctionnent. Le runtime Python d’Octave y est monté à part, en lecture seule. Les enfants ne peuvent pas utiliser `repl.image` pour lire l’hôte. Le `cwd` d’un worker doit rester sous le dossier de départ. Préférez les chemins relatifs : ni les chemins absolus hérités ni les exécutables de l’hôte ne sont transposés. Les outils disponibles dépendent de l’image Linux.

Par défaut, un worker Gondolin lancé par le principal peut déléguer une fois avec `task.spawn` ou `task.run`. Octave lance alors une nouvelle VM avec le même dossier de projet, donc les mêmes fichiers de travail, et des fichiers temporaires séparés. Depuis la VM, omettez `cwd`. Les forks, les workers avec `authorize=` et les agents du deuxième niveau ne peuvent pas déléguer. Utilisez `--max-depth 1` pour réserver la délégation au principal.

**Le principal reste local et de confiance.** Sans filtre, un enfant peut lire les secrets présents dans le dossier, la conversation ou la copie Python, et les envoyer sur le web. Il peut aussi modifier tout ce que contient le dossier, y compris ce que l’hôte exécute ou relit ensuite : scripts, tests, configuration, état de reprise dans `.harness-state`, et, sur le dépôt d’Octave lui-même, son runtime et l’évaluateur de `authorize=`. Pour garder ces fichiers intacts, refusez `write` avec `authorize=`. Ne montez pas de répertoire sensible. Les hooks ne couvrent que les opérations transmises par le système de fichiers virtuel, pas chaque appel système du noyau invité.

## Restreindre un enfant depuis le REPL

Avec le profil `gondolin`, le principal peut ajouter un filtre par enfant, sans changer les permissions des autres. Exemple : autoriser la lecture, les métadonnées et le parcours des dossiers, refuser les noms commençant par `.env`, les modifications et HTTP(S) :

```python
def authorize(action):
    if action.type == "http":
        return False

    if action.type == "filesystem":
        if action.path.name.startswith(".env"):
            return False

        return action.operation in {
            "read",
            "stat",
            "list",
        }

    return False

h = await task.spawn("Analyse le projet", authorize=authorize)
r = await task.wait(h)
```

- Même option pour `task.run` et `task.fork`, y compris `workspace="isolated"`. Sans `authorize`, rien ne change. Si le lanceur ne sait pas appliquer un filtre (notamment `local`), la demande est refusée **avant** de lancer l’enfant. `access=` ne concerne que les espaces Python partagés.
- L’hôte garde le dernier mot : le filtre peut seulement restreindre. Il ne rend inscriptibles ni les montages en lecture seule de la VM ni la copie du parent. Seul `True` permet une opération. Exception, réponse invalide ou arrêt de l’évaluateur : refus. Chaque filtre (`def` ou `async def`) est copié au lancement avec `dill` et exécuté dans un Python dédié, même pendant `task.wait`. Passé 2 secondes pour une décision, attente comprise, l’évaluateur est arrêté et les demandes suivantes sont refusées. Écrivez une fonction de confiance, autonome, rapide et sans effet de bord. Elle s’exécute **sur l’hôte**, pas dans la VM. Ne capturez pas de secrets.
- `action.operation` vaut exactement `"read"`, `"stat"`, `"list"` ou `"write"`. Toute modification (écrire, tronquer, créer, supprimer, renommer, lier, créer ou retirer un dossier, changer les droits), comme toute opération inconnue, arrive sous `"write"` : `action.operation != "write"` suffit à garder le projet intact. La règle de l’hôte, en TypeScript, reçoit toujours le nom brut de l’opération.
- `action.path` est un `PurePosixPath` dans le montage invité, écrit avec les noms enregistrés sur le disque : sur macOS, dont le volume ignore la casse, un accès à `.ENV` arrive sous le nom `.env`. Sur Linux, un dossier insensible à la casse (casefold, vfat, CIFS) n’est pas couvert. Un lien symbolique est contrôlé sous son propre nom ; la source d’un lien physique, que l’hôte peut suivre, sous le nom de sa cible. Le filtre vérifie les deux noms d’un renommage ou d’un lien physique. Pour une requête HTTP(S), le filtre reçoit `action.type == "http"`, `method`, `origin` et `pathname`, pas le corps ni les en-têtes. Voir `help(task.spawn)`.
- Ce filtre ne masque pas les noms dans les listes de dossiers et ne retire rien de la conversation ou de la copie Python d’un fork. Pour protéger un secret, ne l’exposez pas dans le montage ni dans les données transmises.

## Intégration côté hôte

Pour intégrer une autre infrastructure, injectez le [port `KernelLauncher`](../src/ports/kernel.ts) dans `AgentSession.start` via `childKernel`. L’adaptateur gère le processus et sa fermeture ; le moteur conserve son protocole JSONL. Exemple de politique TypeScript côté hôte, sans outil supplémentaire pour l’agent :

```ts
import { gondolinKernel } from "./src/infra/gondolin-kernel.ts";

const childKernel = gondolinKernel({
  readonly: true,
  async authorize(agent, action) {
    if (action.type === "http") {
      return agent.kind === "spawn" && action.method === "GET" && action.origin === "https://example.org";
    }
    return true; // la lecture seule est imposée par le montage, indépendamment du hook
  },
});
```

Le [contrat `Authorize`](../src/ports/authorize.ts) reçoit les métadonnées de l’opération avant son exécution. Seul `true` autorise ; une exception refuse. Le contrôle par chemin ne remplace pas un montage séparé : liens, alias et caches peuvent modifier ce qu’un fichier désigne.
