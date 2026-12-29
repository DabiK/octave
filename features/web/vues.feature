# language: fr
# Vues en composants : l'agent assemble des chiffres, des points, une carte ou un tri depuis ses données, et Octave les dessine.
Fonctionnalité: Vues assemblées par l'agent
  L'agent peut montrer une vue faite de composants d'Octave au lieu d'écrire du HTML. C'est un widget comme un autre :
  il vit dans le fil, s'épingle et se ferme pareil. Un onglet filtre les données sans changer la couleur de personne.
  Un clic dans une carte ou un tri prévient l'agent, et une donnée qu'il renvoie change la vue sans défaire ce que la
  personne y a choisi. Une carte ou un élément de liste peut contenir n'importe quel autre composant.

  Scénario: un onglet filtre les points sans changer la couleur d'un outil
    Étant donné l'agent qui a montré la vue « Banc »
    Et l'interface ouverte sur la session
    Alors la vue « Banc » a pour titre « Octave coûte 21 % de moins »
    Et la vue « Banc » donne « 14,69 $ » pour « Octave »
    Et la vue « Banc » montre les points :
      | opa, Octave, 0,87 $       |
      | opa, Codex, 1,19 $        |
      | kea, Codex, 0,63 $, ratée |
    Quand je choisis l'onglet « Astra » dans la vue « Banc »
    Alors la vue « Banc » montre les points :
      | opa, Codex, 2,89 $ |
    Et le point « opa, Codex, 2,89 $ » a la couleur de « Codex » dans la vue « Banc »

  Scénario: une nouvelle donnée de l'agent garde l'onglet choisi
    Étant donné l'agent qui a montré la vue « Banc »
    Et l'interface ouverte sur la session
    Quand je choisis l'onglet « Astra » dans la vue « Banc »
    Et l'agent ajoute à la vue « Banc » un essai « Astra » de « Octave » sur « kea » à « 1,31 »
    Alors la vue « Banc » montre les points :
      | opa, Codex, 2,89 $  |
      | kea, Octave, 1,31 $ |

  Scénario: trier un constat prévient l'agent et ouvre le suivant
    Étant donné l'agent qui a montré la vue « Relecture » et note chaque avis dans ses données
    Et l'interface ouverte sur la session
    Alors la vue « Relecture » compte « 0 / 2 » constats triés
    Et le constat ouvert de la vue « Relecture » est « Une file vidée deux fois »
    Quand je réponds « Corriger » dans la vue « Relecture »
    Alors la vue « Relecture » compte « 1 / 2 » constats triés
    Et le constat ouvert de la vue « Relecture » est « Un cas sans test »
    Et l'agent a noté « Corriger » pour « Une file vidée deux fois »

  Scénario: un double-clic ne tranche qu'un constat
    Étant donné l'agent qui a montré la vue « Relecture » et note chaque avis dans ses données
    Et l'interface ouverte sur la session
    Alors les constats de la vue « Relecture » montrent qu'ils se déplient
    Quand je double-clique sur la réponse « Corriger » de la vue « Relecture »
    Alors la vue « Relecture » compte « 1 / 2 » constats triés
    Et l'agent a reçu pour seules réponses « Une file vidée deux fois : Corriger »

  Scénario: un bloc de la carte prévient l'agent du fichier choisi
    Étant donné l'agent qui a montré la vue « Relecture » et note chaque avis dans ses données
    Et l'interface ouverte sur la session
    Quand je clique sur le bloc « src/session.ts » de la vue « Relecture »
    Alors l'agent a reçu la priorité « src/session.ts »

  Scénario: le second clic d'un double-clic ne vaut que pour le même bloc
    Étant donné l'agent qui a montré la vue « Relecture » et note chaque avis dans ses données
    Et l'interface ouverte sur la session
    Quand je clique sur le bloc « src/session.ts » de la vue « Relecture »
    Et le second clic d'un double-clic tombe sur le bloc « src/cli.ts » de la vue « Relecture »
    Et je double-clique sur le bloc « src/session.ts » de la vue « Relecture »
    Alors l'agent a reçu pour seules priorités « src/session.ts, src/session.ts, src/session.ts »

  Scénario: répondre au clavier mène au constat suivant
    Étant donné l'agent qui a montré la vue « Relecture » et note chaque avis dans ses données
    Et l'interface ouverte sur la session
    Quand je réponds « Corriger » au clavier dans la vue « Relecture »
    Alors le constat ouvert de la vue « Relecture » est « Un cas sans test »
    Et le constat « Un cas sans test » de la vue « Relecture » a le focus

  Scénario: un constat ajouté au-dessus ne referme pas celui que je lis
    Étant donné l'agent qui a montré la vue « Relecture » et note chaque avis dans ses données
    Et l'interface ouverte sur la session
    Quand j'ouvre le constat « Un cas sans test » de la vue « Relecture »
    Et l'agent ajoute en tête le constat « Une erreur muette »
    Alors la vue « Relecture » compte « 0 / 3 » constats triés
    Et le constat ouvert de la vue « Relecture » est « Un cas sans test »
    Et le constat « Un cas sans test » de la vue « Relecture » a le focus

  Scénario: un constat ouvert de lui-même ne cède pas sa place à un nouveau
    Étant donné l'agent qui a montré la vue « Relecture » et note chaque avis dans ses données
    Et l'interface ouverte sur la session
    Quand je place le focus sur la réponse « Corriger » de la vue « Relecture »
    Et l'agent ajoute en tête le constat « Une erreur muette »
    Alors la vue « Relecture » compte « 0 / 3 » constats triés
    Et le constat ouvert de la vue « Relecture » est « Une file vidée deux fois »
    Quand j'appuie sur Entrée dans la vue « Relecture »
    Alors l'agent a noté « Corriger » pour « Une file vidée deux fois »

  Scénario: un bloc creux en erreur garde son rouge et montre le survol
    Étant donné l'agent qui a montré la vue « Relecture » et note chaque avis dans ses données
    Et l'interface ouverte sur la session
    Quand l'agent passe le fichier « src/cli.ts » en erreur et ignoré
    Alors le contour du bloc « src/cli.ts » de la vue « Relecture » est « --red »
    Quand l'agent passe le fichier « src/cli.ts » en cours
    Et je survole le bloc « src/cli.ts » de la vue « Relecture »
    Alors le contour du bloc « src/cli.ts » de la vue « Relecture » est « --text »

  Scénario: un bloc garde le focus quand les tailles changent
    Étant donné l'agent qui a montré la vue « Relecture » et note chaque avis dans ses données
    Et l'interface ouverte sur la session
    Quand je place le focus sur le bloc « src/cli.ts » de la vue « Relecture »
    Et l'agent passe le fichier « src/cli.ts » à 900 lignes
    Et j'appuie sur Entrée dans la vue « Relecture »
    Alors l'agent a reçu la priorité « src/cli.ts »

  Scénario: les repères en cours restent immobiles quand la personne demande moins d'animations
    Étant donné une personne qui demande moins d'animations
    Et l'agent qui a montré la vue « Relecture » et note chaque avis dans ses données
    Et l'interface ouverte sur la session
    Quand l'agent passe le fichier « src/cli.ts » en cours
    Alors le bloc « src/cli.ts » de la vue « Relecture » est en cours et immobile

  Scénario: une carte contient ses propres barres et ses boutons
    Étant donné l'agent qui a montré la vue « Variantes » et note chaque avis dans ses données
    Et l'interface ouverte sur la session
    Alors la carte « Journal » de la vue « Variantes » contient les barres « lecture, écriture »
    Quand je réponds « Garder » dans la carte « Journal » de la vue « Variantes »
    Alors l'agent a noté « Garder » pour « Journal »
    Et la réponse « Garder » est marquée dans la carte « Journal » de la vue « Variantes »

  Scénario: une carte retirée ne passe pas le clavier au bouton d'une autre
    Étant donné l'agent qui a montré la vue « Variantes » et note chaque avis dans ses données
    Et l'interface ouverte sur la session
    Quand je place le focus sur la réponse « Écarter » de la carte « Mémoire » dans la vue « Variantes »
    Et l'agent retire « Mémoire »
    Alors la vue « Variantes » ne montre plus la carte « Mémoire »
    Quand j'appuie sur Entrée dans la vue « Variantes »
    Et je réponds « Garder » dans la carte « Journal » de la vue « Variantes »
    Alors l'agent a reçu pour seules réponses « Journal : Garder »

  Scénario: un bouton reste sous le doigt pendant qu'un compteur avance
    Étant donné l'agent qui a montré la vue « Variantes » et note chaque avis dans ses données
    Et l'interface ouverte sur la session
    Quand je place le focus sur la réponse « Écarter » de la carte « Mémoire » dans la vue « Variantes »
    Et l'agent passe la mesure de « Mémoire » à 13
    Alors la vue « Variantes » donne « 13 ms » pour « Mémoire »
    Quand j'appuie sur Entrée dans la vue « Variantes »
    Alors l'agent a reçu pour seules réponses « Mémoire : Écarter »

  Scénario: une vue épinglée empile ses colonnes
    Étant donné l'agent qui a montré la vue « Relecture » et note chaque avis dans ses données
    Et l'interface ouverte sur la session
    Quand la fenêtre passe à 1600 pixels de large
    Alors les colonnes de la vue « Relecture » sont côte à côte
    Quand j'épingle le widget « Relecture » du fil
    Alors les colonnes de la vue épinglée « Relecture » sont l'une sous l'autre
