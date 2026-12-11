# Ville d'Octave (prototype V1)

Vue web d'une session Octave : chaque agent est un bâtiment, les délégations sont des routes, les espaces partagés des étals. Validée comme V1 de conception le 11 décembre 2026.

La ville lit `src/city-data.json`. Pour régénérer ce fichier à partir d'un dossier de session ou d'un journal `events.jsonl`, lancez depuis la racine du dépôt

```sh
npm run city -- /chemin/vers/la/session web/src/city-data.json
```

## Commandes (depuis `web/`)

- `npm install` puis `npm run dev` : serveur Vite local.
- `npm run build` : un seul fichier `dist/index.html` (vite-plugin-singlefile).
- `npm run typecheck` et `npm run lint` (une erreur connue : `Date.now()` au rendu dans `src/Quiz.tsx`, à reprendre au lot D7).
- `python3 outils/mkstress.py a|b|c` puis `npx tsx outils/probe_a.ts` : cas de charge et sonde des routes.

Les composants `src/components/ui/` viennent de shadcn/ui 4.24.1 (style radix-nova) ; les ajouter avec `npx shadcn@4.24.1 add <composant>`.
