# language: fr
Fonctionnalité: Filtrer les sessions par environnement sans changer de conversation

  Scénario: sans serveur enregistré, la liste ordinaire ne propose pas de filtre
    Étant donné la session de la page « Projet local »
    Et l'interface ouverte sur la session
    Alors la liste des sessions ne montre que « Projet local »
    Et le filtre des environnements est absent

  Scénario: changer le filtre ne déplace rien et annule une suppression non confirmée
    Étant donné le serveur « vps » prêt
    Et la session de la page « Projet local »
    Et l'interface ouverte sur la session
    Alors le filtre des environnements propose « All, Local, vps »
    Quand je choisis « Delete » sur la session « Projet local » par un clic droit
    Alors la barre latérale attend la confirmation de suppression
    Quand je filtre les sessions sur « vps »
    Alors la liste des sessions ne montre plus aucune session
    Et le fil actif montre toujours mon message « Projet local »
    Quand je filtre les sessions sur « Local »
    Alors la liste des sessions ne montre que « Projet local »
    Et la barre latérale ne demande plus de confirmation de suppression
    Quand je filtre les sessions sur « All »
    Alors la liste des sessions ne montre que « Projet local »
    Et le fil actif montre toujours mon message « Projet local »
