# Relecture des traces

[transcript-index.json](transcript-index.json) référence chaque essai et chaque agent dans `transcripts/<cohorte>-<run>/index.json`. Les fichiers `main.md` et `child-1.md` montrent les messages, cellules et retours visibles ; les sorties bash retenues, y compris non imprimées par le modèle, sont dans `commands/*.txt`. Les pages sont réunies par command_id avant comptage. Le sidecar `local-trace.jsonl` reste la preuve source avec numéros seq, contextes et payloads expurgés. Le Markdown peut contenir plus de stdout que l’aperçu réellement injecté dans un payload : audit.json conserve ces frontières séparément.

Les patchs et sorties du grader indépendant sont dans les dossiers campagne, indexés avec SHA256. Un footer complet, zéro omission et des séquences continues sont requis. Les bornes de capture et données non observées sont décrites dans report.md. Les données de raisonnement sont des compteurs numériques ; aucune pensée privée n’est archivée ou inférée.

Après extraction de l’archive dans un dossier vide, lire `manifest-sha256.json` et vérifier ses hashes. L’archive contient des commandes historiques : leur présence n’autorise pas leur exécution. Les scripts analyze.py/audit.py/report.py/verify-delivery.py lisent des artefacts ; run-live.py invoque des fournisseurs et refuse un journal d’essais existant. Ne pas le relancer.

La baseline principale est HOME/bash du 8 décembre. Préflight et répétitions restent distincts. Aucune ancienne trace n’est modifiée.

Les six essais natifs Codex/OpenCode sont indexés séparément dans [external-transcript-index.json](external-transcript-index.json), par essai et session principale observée, avec hashes de tous les artefacts et lignes JSONL malformées conservées. Leur capture n’offre pas la garantie de footer/omissions de LocalTrace. [Comparaison exploratoire](external-comparison.md) et [coût public normalisé](costs.md).
