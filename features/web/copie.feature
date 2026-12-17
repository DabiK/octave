# language: fr
# Bouton Copier sous les messages du fil : texte source au presse-papiers, confirmation, refus du navigateur.
Fonctionnalité: Copier un message du fil
  Sous chaque message envoyé et sous chaque réponse complète de l'agent, un bouton copie le texte dans le
  presse-papiers : le Markdown source d'une réponse, le texte tel quel d'un message. Le bouton confirme la copie,
  ou dit qu'elle est impossible. Le texte encore en cours d'écriture n'a pas de bouton. Un message réduit à l'extrait
  du journal se copie tel qu'il s'affiche, et son bouton le dit.

  Scénario: copier une réponse donne son Markdown source
    Étant donné un agent qui répond en Markdown :
      """
      ## Bilan

      Le test `parse()` passe **enfin** :

      ```python
      print("ok")
      ```
      """
    Et le presse-papiers autorisé pour la page
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Résume »
    Et je copie la réponse « Bilan »
    Alors la réponse « Bilan » confirme la copie
    Et le presse-papiers contient :
      """
      ## Bilan

      Le test `parse()` passe **enfin** :

      ```python
      print("ok")
      ```
      """

  Scénario: copier un message envoyé donne son texte tel quel
    Étant donné un agent qui répond en Markdown :
      """
      Reçu.
      """
    Et le presse-papiers autorisé pour la page
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Liste **tous** les fichiers de `src/` »
    Et je copie mon message « Liste **tous** les fichiers de `src/` »
    Alors mon message « Liste **tous** les fichiers de `src/` » confirme la copie
    Et le presse-papiers contient « Liste **tous** les fichiers de `src/` »

  Scénario: le texte en cours d'écriture n'a pas encore de bouton de copie
    Étant donné un agent qui écrit « Je relis » en direct puis répond longuement de « Analyse détaillée » à « Fin de l'analyse. »
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Et le premier ? »
    Alors le fil montre le texte en cours « Je relis »
    Et le fil propose 1 bouton « Copier le message » et 0 bouton « Copier la réponse »
    Quand l'agent finit le texte en cours
    Alors le fil ne montre plus de texte en cours
    Et le fil propose 1 bouton « Copier le message » et 1 bouton « Copier la réponse »

  Scénario: une copie refusée par le navigateur le dit
    Étant donné un agent qui répond en Markdown :
      """
      Réponse à copier.
      """
    Et un navigateur qui refuse l'écriture dans le presse-papiers
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Copie »
    Et je copie la réponse « Réponse à copier. »
    Alors la réponse « Réponse à copier. » dit que la copie est impossible

  Scénario: un message réduit à l'extrait du journal annonce que sa copie est partielle
    Étant donné un agent qui répond en Markdown :
      """
      Reçu.
      """
    Et le presse-papiers autorisé pour la page
    Et l'interface ouverte sur la session
    Quand j'envoie un message de 5000 caractères qui commence par « Journal à analyser : »
    Alors mon message « Journal à analyser : » propose de copier seulement l'extrait
    Quand je copie mon message « Journal à analyser : »
    Alors le presse-papiers contient le texte affiché de mon message « Journal à analyser : », plus court que le message envoyé
