# Mode sans sous-agents

## Utilisation et contrat

Le mode habituel reste activé par défaut. Pour exécuter avec un agent Python persistant unique :

```sh
npm --silent start -- --subagents off "demande"
npm run chat -- --subagents off
```

Les options précèdent la demande. `--subagents on` rétablit explicitement le défaut ; le texte de la demande après le premier argument positionnel est préservé. La factory chat, y compris `/new`, conserve la politique choisie.

```ts
const session = await AgentSession.start(access, selector, signal, {
  ...options,
  subagents: "disabled", // "enabled" par défaut
});
```

`SessionOptions.subagents` est une politique unique `enabled | disabled`, validée avant résolution du modèle et création du kernel, puis copiée au démarrage. `session.subagents` expose sa valeur. Cette valeur pilote le prompt, le bootstrap Python et le dispatch hôte.

## Comportement

En solo, le prompt décrit un exécutant neutre et conserve les consignes communes de composition/réutilisation du REPL. Il omet les instructions principal/worker, toute API ou exemple de délégation et le paragraphe sur les enfants. Le seul outil modèle reste `python_repl`.

Le namespace initial contient `task.request` et `task.finish`, sans méthodes de délégation ; il ne contient pas `rlm`. L'import manuel des façades originales reste possible sur ce système Python ouvert, mais l'hôte refuse `rlm.*` et les opérations `task.*` autres que request/finish avant résolution de modèle enfant, admission, création de runtime/agent ou appel fournisseur. Une garde identique protège aussi l'entrée privée de création. Le refus retourne une erreur locale lisible :

```text
Sous-agents désactivés (subagents=disabled) : rlm.run indisponible.
```

La cellule suivante reste utilisable. Disque, Python persistant, bash, retours bornés/relecture, réponse texte, remise structurée, compaction, effort et limites natives conservent leurs mécanismes. Aucun nouveau plafond, budget, outil ou contrôle de qualité parent n'est ajouté. La concurrence conserve sa sémantique habituelle.

La politique est enregistrée une fois dans `agent_created.subagents` (trace hôte), dans l'identité `session.json` des nouvelles sessions CLI et dans l'événement journalisé `agent_created.data.subagents`. Aucun rappel par tour ni inventaire croissant n'est injecté. Les anciens journaux sans ce champ restent lisibles ; leur politique n'est pas réinventée.

Cette politique contrôle les capacités internes de sous-agents du harness. Elle ne constitue pas une sandbox de processus du système d'exploitation.

## Provenance

Préparation isolée : `/Users/Dabi/Documents/ChatGPT/Harness-solo-2026-12-08`. `solo-provenance/base-sha256.json` fixe les sources de départ ; `solo-provenance/solo.patch` contient uniquement ce lot et `solo-provenance/contract.json` fournit le contrat au portefeuille.

La baseline inclut déjà les consignes REPL approuvées et les raccords TUI. Le checkpoint Ansible ancien n'est pas utilisé comme substitut à ces sources. L'intégration suit la livraison finale et la libération du lot REPL. La copie de mesure n'est jamais modifiée.

## Tests hors ligne

Baseline ciblée : 40 tests réussis. Copie isolée : 199 tests réussis et 3 ignorés avec `node --test --test-concurrency=1 tests/*.test.ts`. Après reprise de la correction TUI de défilement livrée entre-temps : 8 tests TUI réussis. Les logs originaux sont conservés dans la copie dédiée.

Tests hors fournisseur : vrai kernel Python avec transport Pi simulé, payload fournisseur réellement assemblé avec fetch intercepté, refus des imports/dispatchs et reprise, remise après refus avec paires outil intactes, état/disque/bash persistants, métadonnées et factory `/new`, annulation/cleanup, trois cycles de compaction et relecture d'archive dans chaque politique. Le test du défaut et les tests existants de délégation vérifient la conservation du mode habituel.

## Typecheck

`npm run typecheck` réussi, y compris après reprise de la correction TUI.

## Build

`npm run build` réussi après libération REPL. L’aide de la CLI compilée fonctionne avec `--subagents off`, sans fournisseur. Après intégration : 18 tests réussis (politique, vrai kernel, payload intercepté, compaction et TUI). Les 175 fichiers du gel REPL restent identiques.

## Contrat du benchmark

Les deux bras du futur benchmark doivent utiliser les mêmes sources et images finales, avec la seule différence `subagents: enabled` / `disabled`. Le portefeuille possède les raccords, gates, hashes et le premier essai live solo. Aucun fournisseur, commit ou push n'est exécuté dans ce lot.

Les résultats finaux et la libération d'intégration sont consignés dans `solo-provenance/delivery.json`.
