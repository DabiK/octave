# La documentation publiée d'Octave

Ce dossier **est** la documentation du site, en anglais. Chaque fichier Markdown devient une page de <https://octave.iamdabi.com/docs/>. Ce fichier-ci et [menu.md](menu.md) ne sont pas publiés. Une commande, une option ou un écran qui change dans Octave change ici, dans la même PR.

Le dépôt `octave-site` garde le reste : le générateur, le design, les tests de la doc et l'outil qui prend les captures. Les commandes `npm` de cette page se lancent dans `octave-site`, et `OCTAVE` leur donne la copie d'Octave à lire.

## Changer une page

1. Modifie le fichier `.md`.
2. `OCTAVE=/chemin/vers/octave npm run dev` sert le site à l'adresse qu'il affiche, la doc sous `/docs/`, et la reconstruit à chaque enregistrement. Recharge l'onglet. La première fois, `npm ci` avant.
3. Une fois la PR fusionnée, `npm run deploy` récupère `main` sur GitHub, reconstruit la doc et la met en ligne. Ce qui n'est pas dans `main` n'est pas publié.

Pour relire une branche poussée avant de la fusionner : `npm run deploy -- ma-branche` la met à une adresse à part, sans toucher au site.

## Ajouter, déplacer ou retirer une page

1. Crée le fichier, avec son en-tête :

   ```md
   ---
   title: Connect a model
   description: Une phrase, affichée sous le titre et dans les moteurs de recherche.
   ---
   ```

   `status: experimental` ajoute la pastille et l'avertissement.
2. Ajoute sa ligne dans [menu.md](menu.md). L'ordre du menu est l'ordre des lignes, un titre `##` est une section.

Un fichier oublié dans le menu, un lien mort, une ancre ou une image introuvable, du HTML ou du code sans ses ` ``` ` arrêtent la construction, avec le nom du fichier. Un nom qui commence par `_` reste un brouillon.

## Écrire

- Des liens relatifs avec l'extension : `[Install](../start-here/install.md#windows)`. Ils marchent ici, sur GitHub et sur le site.
- Des encadrés GitHub : `> [!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]`, `[!CAUTION]`.
- Pas de HTML, et pas de titre `#` : il vient de l'en-tête.

La langue d'un bloc de code dit qui l'exécute :

| Langue | Étiquette affichée |
| --- | --- |
| `prompt` | You ask : un message à envoyer tel quel |
| `python` | The agent runs : du code que l'agent écrit, jamais le lecteur |
| `sh`, `powershell` | Terminal, PowerShell |
| `output` | Output |
| `text`, `json`, `yaml`… | aucune, ou le nom du langage |

`title="mcp.json"` après la langue remplace l'étiquette.

## Images

Elles vivent dans [images/](images/), en WebP : `![Ce que l'image montre.](../images/app-dark.webp "Légende facultative.")`. Si `app-light.webp` existe, le thème clair l'affiche tout seul.

Ce sont des photos de la vraie app, avec un moteur simulé : aucun modèle n'est appelé, aucune vraie session n'est ouverte. Pour les refaire, il faut `cwebp` (`brew install webp`) et un Octave installé, avec son Chromium et sa page (`npm run setup:browser`, puis `npm run gui:build` dans son dossier). Les captures sont écrites ici, dans la copie donnée par `OCTAVE` :

```sh
OCTAVE=/chemin/vers/octave npm run docs:shots            # toutes
OCTAVE=/chemin/vers/octave npm run docs:shots -- app bot # quelques-unes
OCTAVE=/chemin/vers/octave npm run docs:shots:terminal   # celles du terminal
```

## Rester vrai

`OCTAVE=/chemin/vers/octave npm test` compare la doc au code de la même copie d'Octave, installée avec `npm ci` et `npm run setup:python` : commandes, options, commandes `/`, variables d'environnement, fonctions Python, fournisseurs, rubriques des réglages. Les cellules des cas d'usage tournent sur le vrai moteur, avec un modèle simulé. Quand Octave change, le test dit quelle ligne corriger. `npm run deploy` ne lance pas ce test : il ne s'arrête que sur une page qui ne se construit pas.

`OCTAVE=/chemin/vers/octave npm run docs:sync` réécrit les tableaux de [reference/python-api.md](reference/python-api.md) depuis le code.

Les règles du site valent ici : aucun gain chiffré non mesuré, et seuls ChatGPT et GitHub Copilot se connectent par abonnement.
