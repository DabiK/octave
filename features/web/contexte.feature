# language: fr
# Contexte du principal tel que la page le montre : indicateur de la zone de saisie et panneau de sa répartition.
Fonctionnalité: Contexte du principal dans la page
  À droite de la zone de saisie, un indicateur dit combien de jetons le principal envoie au modèle, sur quelle fenêtre
  et pour quelle part. Un clic ouvre la répartition de ce contexte par portion, avec l'espace libre et l'origine du
  total : mesuré par le fournisseur ou estimé. La répartition elle-même est toujours une estimation.

  Scénario: la zone de saisie dit les jetons utilisés et la fenêtre du modèle
    Étant donné un principal dont le fournisseur a mesuré le contexte à 117 900 jetons sur 400 000
    Et un worker dont le contexte est estimé à 9 000 jetons sur 128 000
    Et l'interface ouverte sur la session
    Alors l'indicateur de contexte affiche « 117.9 k / 400 k · 29% »
    Quand j'ouvre le panneau du contexte
    Alors le panneau du contexte donne le total « 117.9 k / 400 k tokens · 29% », « measured by provider »
    Quand une compaction du principal ramène son contexte à 21 400 jetons estimés
    Alors l'indicateur de contexte affiche « 21.4 k / 400 k · 5% »
    Et le panneau du contexte donne le total « 21.4 k / 400 k tokens · 5% », « estimated »

  Scénario: la page range la répartition et la ramène au total mesuré
    Étant donné un principal dont le fournisseur a mesuré le contexte à 120 000 jetons sur 400 000
    # Le raisonnement a un nombre d'éléments négatif et la dernière portion n'existe pas : la page écarte les deux.
    Et une répartition estimée de ce contexte :
      | portion                   | jetons | éléments |
      | invite système            | 5000   | 1        |
      | définitions d'outils      | 1000   | 1        |
      | messages de l'utilisateur | 2000   | 4        |
      | réponses de l'assistant   | 8000   | 9        |
      | raisonnement              | 3000   | -2       |
      | appels d'outil            | 4000   | 20       |
      | résultats d'outil         | 78000  | 20       |
      | résumé de compaction      | 2000   | 1        |
      | portion inconnue          | 10     | 1        |
    Et l'interface ouverte sur la session
    Quand j'ouvre le panneau du contexte
    Alors le panneau du contexte donne le total « 120 k / 400 k tokens · 30% », « measured by provider »
    Et le panneau du contexte répartit ainsi :
      | portion                      | éléments     | jetons   | part  |
      | System prompt                |              | ≈ 6 k    | 1.5%  |
      | Tool definitions             | 1 tool       | ≈ 1.2 k  | 0.3%  |
      | User messages                | 4 messages   | ≈ 2.4 k  | 0.6%  |
      | Assistant responses          | 9 responses  | ≈ 9.6 k  | 2.4%  |
      | Tool calls                   | 20 calls     | ≈ 4.8 k  | 1.2%  |
      | Tool results (cells)         | 20 results   | ≈ 93.6 k | 23%   |
      | Compaction summary           | 1 message    | ≈ 2.4 k  | 0.6%  |
      | Free space                   |              | 280 k    | 70%   |
    Et le panneau du contexte précise « The breakdown is estimated (characters ÷ 4) and scaled to that total. »
