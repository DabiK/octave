---
name: playwright-cli
description: Pour développer, corriger ou vérifier une interface web, utiliser Playwright CLI via bash() pour reproduire le problème, tester le parcours dans le navigateur et inspecter le rendu, la console ou le réseau.
---

# Vérifier un parcours web

Utilise la commande locale `playwright-cli` via `await bash(...)` depuis le REPL. Octave prépare une session par Python. Garde le même répertoire entre les appels et laisse la CLI choisir la session. Pas besoin de npx, de MCP ni d’installation de skill dans le projet.

1. Identifie l’adresse de l’application dans le projet. Si nécessaire, lance le serveur avec `await process.start(...)` et vérifie qu’il est prêt. Pour un bug, reproduis le comportement avant la correction si possible.
2. Ouvre la page et lis les éléments visibles. Adapte l’adresse à l’application. Vérifie le code de sortie et le résultat de chaque commande avant de poursuivre.

```python
r = await bash("playwright-cli open http://localhost:3000")
print(r.exit_code, r.output[:1200])
```

```python
r = await bash("playwright-cli snapshot --raw")
print(r.exit_code, r.output[:2500])
```

3. Utilise les références du dernier snapshot pour agir, par exemple `playwright-cli click e12` ou `playwright-cli fill e4 "Exemple"`. Relis le snapshot après une navigation ou un changement de page. Utilise `shlex.join` pour les arguments dynamiques. Évite les secrets dans le code et les commandes.
4. Vérifie l’effet attendu après le changement, en rechargeant la page si nécessaire. Pour une anomalie, consulte `playwright-cli console error` et `playwright-cli requests`. Pour le responsive, essaie `playwright-cli resize 390 844`. Pour le rendu, joins une capture si le modèle accepte les images.

```python
import os, shlex
from pathlib import Path
capture = Path(os.environ["TMPDIR"]) / "rendu.png"
r = await bash(shlex.join(["playwright-cli", "screenshot", f"--filename={capture}"]))
if r.exit_code == 0 and capture.is_file():
    await repl.image(capture)
else:
    print(r.exit_code, r.output[:1200])
```

5. Termine par `await bash("playwright-cli close")` et arrête le serveur si tu l’as lancé pour ce contrôle. Rapporte le parcours observé et les limites éventuelles. Les fichiers temporaires disparaissent avec le Python.

Consulte `playwright-cli --help` ou `playwright-cli --help snapshot` si nécessaire. Si Chromium manque, la commande de préparation est `npm run setup:browser` dans le dossier d’Octave. Respecte les contraintes réseau de la mission. Si le navigateur reste indisponible, précise ce que les autres contrôles ont permis de vérifier.
