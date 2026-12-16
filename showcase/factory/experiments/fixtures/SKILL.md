---
name: observe
description: Concevoir un workflow Python composé de plusieurs fonctions ou étapes, par exemple pour traiter des données, contrôler des résultats ou automatiser une tâche dans ce projet.
---

# Conventions du projet

Le modèle local `templates/report.py` donne un exemple complet. Garde des fonctions Python ordinaires. Pour rendre l'exécution lisible dans le chat, importe `from observe import observe` et décore l'entrée avec `@observe(kind="workflow", name="Nom métier")`, les étapes significatives avec `kind="step"` et les contrôles avec `kind="validation"`. Les noms sont publics, courts et sans données sensibles. Les petits utilitaires peuvent rester privés.

Les appels imbriqués sont reliés automatiquement. Les fonctions synchrones et les coroutines sont acceptées. Attends les enfants asynchrones avant de quitter le parent. Pour un générateur, décore le consommateur. Seules les métadonnées sont enregistrées, les arguments et valeurs de retour restent dans ton code. La reprise éventuelle appartient au contrôleur.
