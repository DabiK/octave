# language: fr
Fonctionnalité: Sessions dans la barre latérale de l'interface web
  La barre latérale liste les sessions. Un clic sur une session passée ouvre sa conversation, lue dans son journal,
  sans lancer de moteur ; « Reprendre » la relance. Une session ouverte par le lanceur s'ouvre dans sa page.

  Scénario: la page relit une session passée depuis son journal sans lancer de moteur
    Étant donné une session terminée dans un dossier connu, avec un message et une réponse
    Quand la page demande son journal au lanceur avec son secret
    Alors elle reçoit les événements de cette session et en refait le fil, fermé
    Et un identifiant inconnu, mal formé ou une page sans secret est refusé
