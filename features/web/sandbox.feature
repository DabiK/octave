# language: fr
Fonctionnalité: Régler et essayer la sandbox des sous-agents
  Scénario: distinguer le profil imposé à la session du choix enregistré
    Étant donné une session dont la variable d'environnement impose une VM en lecture seule
    Et l'interface ouverte sur la session
    Quand j'ouvre les réglages de la sandbox
    Alors la sandbox de cette session est « VM Gondolin, dossier en lecture seule »
    Et les réglages indiquent la priorité de OCTAVE_CHILD_SANDBOX
    Et la sandbox par défaut est « Aucune (local) »

  Scénario: retrouver mon choix en rouvrant la page sans changer la session
    Étant donné une session dont la variable d'environnement impose une VM en lecture seule
    Et l'interface ouverte sur la session
    Quand j'ouvre les réglages de la sandbox
    Et je choisis « VM Gondolin, dossier en écriture » comme sandbox par défaut
    Et je rouvre la page et les réglages de la sandbox
    Alors la sandbox par défaut est « VM Gondolin, dossier en écriture »
    Et la sandbox de cette session est « VM Gondolin, dossier en lecture seule »

  Scénario: vérifier après la disparition de l'image, la préparer et suivre le téléchargement
    Étant donné une session dont la variable d'environnement impose une VM en lecture seule
    Et l'interface ouverte sur la session
    Quand j'ouvre les réglages de la sandbox
    Alors tous les prérequis de la sandbox sont prêts
    Quand l'image Alpine disparaît du cache
    Et je clique sur « Vérifier » dans les réglages de la sandbox
    Alors le prérequis « Image Alpine » est signalé manquant
    Et la zone d'annonce de la préparation est prête, encore vide
    Quand je clique sur « Préparer » dans les réglages de la sandbox
    Alors la préparation indique « Image Alpine… »
    Quand le téléchargement de l'image se termine
    Alors la préparation indique « Préparation terminée. »
    Et tous les prérequis de la sandbox sont prêts

  Scénario: mesurer le temps de démarrage de la VM
    Étant donné une session dont la variable d'environnement impose une VM en lecture seule
    Et l'interface ouverte sur la session
    Quand j'ouvre les réglages de la sandbox
    Et je clique sur « Tester la sandbox » dans les réglages de la sandbox
    Alors le test de la sandbox indique « VM prête en 2,1 s »

  Scénario: sans variable imposée, essayer la VM choisie par défaut
    Étant donné une session sans sandbox imposée, en local
    Et l'interface ouverte sur la session
    Quand j'ouvre les réglages de la sandbox
    Alors la sandbox de cette session est « Aucune (local) »
    Et les réglages n'évoquent pas OCTAVE_CHILD_SANDBOX
    Quand je clique sur « Tester la sandbox » dans les réglages de la sandbox
    Alors le test de la sandbox indique « Python local prêt en 0,2 s »
    Quand je choisis « VM Gondolin, dossier en lecture seule » comme sandbox par défaut
    Et je clique sur « Tester la sandbox » dans les réglages de la sandbox
    Alors le test de la sandbox indique « VM prête en 2,1 s »
    Et la sandbox de cette session est « Aucune (local) »

  Scénario: comprendre pourquoi la VM ne démarre pas
    Étant donné une session dont la variable d'environnement impose une VM en lecture seule
    Et que le démarrage de la VM échouera avec « Python : pas prêt après 30 s, démarrage de la sandbox compris. »
    Et l'interface ouverte sur la session
    Quand j'ouvre les réglages de la sandbox
    Et je clique sur « Tester la sandbox » dans les réglages de la sandbox
    Alors le test de la sandbox indique « Python : pas prêt après 30 s, démarrage de la sandbox compris. »

  Scénario: hors ligne les actions de la sandbox sont indisponibles
    Étant donné une session dont la variable d'environnement impose une VM en lecture seule
    Et que l'image Alpine manque
    Et une connexion entre la page et le moteur qui peut tomber
    Et l'interface ouverte sur la session
    Quand j'ouvre les réglages de la sandbox
    Et la connexion au moteur tombe
    Alors le choix et les actions de la sandbox sont désactivés
