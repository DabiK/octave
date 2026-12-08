# Runtime REPL et solo utilisé par le portefeuille

Ce commit fixe les 49 fichiers produit de la livraison solo, vérifiés identiques
aux fichiers de la copie gelée utilisée pour les images de la campagne. Il garde
les consignes de composition REPL, les modes enabled/disabled et les raccords TUI
déjà présents dans cette version testée. Les tests produit correspondants sont
repris depuis la même copie.

La validation déjà livrée rapporte 199 tests réussis, 3 ignorés, 18 tests
d'intégration et 8 contrôles TUI réussis ; types, build et provenance verts.
Aucun de ces tests n'est relancé pendant les mesures pour éviter la concurrence
sur le CPU. Ce commit n'ajoute pas une nouvelle validation de performance.

Les outils et cas du nouveau portefeuille restent dans leur copie de campagne ;
ce commit versionne le runtime agent, pas l'intégralité du nouveau comparateur.
Leurs identités et le plan de 30 essais sont référencés dans benchmark-freeze.json.
Les résultats en cours et les quatre cas réservés ne sont ni déplacés ni modifiés.

Les fichiers de la copie gelée, les images, les liens de dépendances et les
processus du benchmark ne sont pas modifiés par cette sauvegarde Git.
