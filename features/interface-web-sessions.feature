# language: fr
Fonctionnalité: Sessions dans la barre latérale de l'interface web
  La barre latérale liste les sessions. Un clic sur une session passée ouvre sa conversation, lue dans son journal,
  sans lancer de moteur ; « Reprendre » la relance. Une session ouverte par le lanceur s'ouvre dans sa page.

  Scénario: la page relit une session passée depuis son journal sans lancer de moteur
    Étant donné une session terminée dans un dossier connu, avec un message et une réponse
    Quand la page demande son journal au lanceur avec son secret
    Alors elle reçoit les événements de cette session et en refait le fil, fermé
    Et un identifiant inconnu, mal formé ou une page sans secret est refusé

  Scénario: une session arrêtée en plein travail se relit sans cellule ni worker en cours
    Étant donné le journal d'une session dont le moteur s'est arrêté pendant une cellule et un worker
    Quand la page relit ce journal
    Alors la cellule est marquée interrompue et le worker annulé
    Et aucun chronomètre ne tourne

  Scénario: la barre latérale range chaque session avec ses sous-agents
    Étant donné la session de la page, une session servie par un autre moteur et deux sessions passées
    Quand la barre latérale les liste
    Alors dans un dossier, la session de la page vient d'abord, puis les autres de la plus récente à la plus ancienne
    Et chaque session déroule directement ses sous-agents avec leur profondeur, sans ligne « principal »

  Scénario: la recherche de la barre latérale filtre les sessions par titre et par dossier
    Étant donné la session de la page et des sessions passées dans plusieurs dossiers
    Quand l'utilisateur tape des mots dans la recherche des sessions
    Alors seules restent les sessions dont le titre ou le nom du dossier contient chacun de ces mots, sans tenir compte des majuscules ni des accents
    Et la recherche parcourt aussi les sessions trop anciennes pour la liste

  Scénario: la barre latérale range les sessions par dossier, le dossier de la page en tête
    Étant donné des sessions dans trois dossiers, dont celui de la page, et un dossier ouvert sans session
    Quand la barre latérale les range
    Alors chaque dossier regroupe ses sessions, le dossier de la page d'abord, puis les autres du plus récemment actif au plus ancien
    Et la session relue reste dans son dossier, même au-delà de la limite
    Et au départ seuls le dossier de la page et celui de la session relue sont dépliés ; pendant une recherche, tous le sont
    Et la recherche ne garde que les dossiers qui ont une session trouvée ou dont le nom correspond
