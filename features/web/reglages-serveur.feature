# language: fr
Fonctionnalité: Installer un serveur dans les réglages
  Scénario: consentir séparément à l’installation et aux connexions automatiques
    Étant donné le serveur « vps » sans Octave
    Et l'interface ouverte sur la session
    Quand je choisis « Continue on a server… » dans le menu « Local »
    Et je vérifie le serveur « vps »
    Et je demande l’action serveur « Install Octave »
    Alors le serveur « vps » n'est pas prêt
    Quand je confirme l’action serveur « Install Octave »
    Alors le serveur « vps » est prêt
    Et le serveur « vps » est en connexion manuelle
    Quand je demande l’action serveur « Enable automatic connections »
    Alors le serveur « vps » est en connexion manuelle
    Quand je confirme l’action serveur « Enable automatic connections »
    Et je vérifie le serveur « vps »
    Alors les connexions automatiques au serveur « vps » sont activées
    Quand je désactive les connexions automatiques au serveur « vps »
    Alors le serveur « vps » est en connexion manuelle
