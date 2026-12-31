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

  Scénario: sur téléphone, étendre le contexte de la session puis dépasser le seuil automatique
    Étant donné une fenêtre étroite comme un téléphone
    Et un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT et OpenCode Go connectés
    Et un budget de contexte réglable avec compactage actif
    Et l'interface ouverte sur la session
    Quand j'ouvre le panneau du contexte
    Alors le budget de contexte précise « cost, quota usage and latency »
    Et le budget de contexte précise « Threshold: 340,000 tokens »
    Quand je choisis « 500,000 tokens » pour « Context window » dans le budget de contexte
    Alors l'indicateur de contexte affiche « 120 k / 500 k · 24% »
    Quand je choisis « 90% » pour « Auto-compact at » dans le budget de contexte
    Alors le budget de contexte précise « Threshold: 450,000 tokens · Automatic: 425,000 tokens · Safe limit: 475,000 tokens »
    Quand je choisis « Custom percentage… » pour « Auto-compact at » dans le budget de contexte
    Et je saisis « 101 » dans le budget de contexte
    Alors le budget de contexte refuse la saisie
    Quand je saisis « 98 » dans le budget de contexte
    Et je valide la valeur du budget de contexte
    Alors le budget de contexte précise « Threshold: 475,000 tokens »
    Et le budget de contexte précise « Limited by response reserve. »

  Scénario: les choix des prochaines sessions ne changent pas la fenêtre de la session en cours
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT et OpenCode Go connectés
    Et un budget de contexte réglable avec compactage actif
    Et l'interface ouverte sur la session
    Quand j'ouvre les réglages du modèle
    Alors le budget de contexte précise « In use: 400,000 tokens »
    Quand je choisis « Maximum » pour « Context window » dans le budget de contexte
    Alors le budget de contexte précise « In use: 800,000 tokens »
    Quand je choisis « Custom tokens… » pour « Auto-compact at » dans le budget de contexte
    Et je saisis « 701234 » dans le budget de contexte
    Et je valide la valeur du budget de contexte
    Alors le budget de contexte précise « Threshold: 701,234 tokens »
    Quand je reviens à la session de la page
    Et j'ouvre le panneau du contexte
    Alors le budget de contexte précise « In use: 400,000 tokens »
    Et le budget de contexte précise « Threshold: 340,000 tokens »

  Scénario: même sans compactage, la fenêtre peut changer et suit les limites du modèle
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT et OpenCode Go connectés
    Et un budget de contexte réglable avec compactage inactif
    Et l'interface ouverte sur la session
    Quand j'ouvre le panneau du contexte
    Alors le budget de contexte précise « Compaction is off. »
    Et le budget de contexte ne propose pas de seuil
    Quand je choisis « Custom tokens… » pour « Context window » dans le budget de contexte
    Et je saisis « 600000 » dans le budget de contexte
    Et je valide la valeur du budget de contexte
    Alors le budget de contexte précise « In use: 600,000 tokens »
    Quand je choisis le modèle « gpt-essai-pro » dans la zone de saisie
    Et j'ouvre le panneau du contexte
    Alors le budget de contexte précise « Extended capacity is unknown. »
    Et le budget de contexte précise « In use: 400,000 tokens »
