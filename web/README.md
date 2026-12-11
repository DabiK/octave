# Ville d'Octave (prototype V1)

Vue web d'une session Octave : chaque agent est un bâtiment, les délégations sont des routes, les espaces partagés des étals. Validée comme V1 de conception le 11 décembre 2026.

Aujourd'hui la ville lit `src/city-data.json`, produit par `outils/extract_city.py` à partir d'un `events.jsonl` (ancien format). Le lot D3 de la feuille de route remplace cet extracteur par un adaptateur côté moteur.

## Commandes (depuis `web/`)

- `npm install` puis `npm run dev` : serveur Vite local.
- `npm run build` : un seul fichier `dist/index.html` (vite-plugin-singlefile).
- `npm run typecheck` et `npm run lint` (une erreur connue : `Date.now()` au rendu dans `src/Quiz.tsx`, à reprendre au lot D7).
- `python3 outils/extract_city.py <events.jsonl> src/city-data.json` : régénère les données.
- `python3 outils/mkstress.py a|b|c` puis `npx tsx outils/probe_a.ts` : cas de charge et sonde des routes.

Les composants `src/components/ui/` viennent de shadcn/ui 4.24.1 (style radix-nova) ; les ajouter avec `npx shadcn@4.24.1 add <composant>`.
