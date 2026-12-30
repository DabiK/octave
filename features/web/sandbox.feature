# language: fr
Fonctionnalité: Régler et essayer la sandbox des sous-agents
  Scénario: distinguer le profil imposé à la session du choix enregistré
    Étant donné une session dont la variable d'environnement impose la VM
    Et l'interface ouverte sur la session
    Quand j'ouvre les réglages de la sandbox
    Alors la sandbox de cette session est « Gondolin VM »
    Et les réglages indiquent la priorité de OCTAVE_CHILD_SANDBOX
    Et la sandbox par défaut est « None (local) »

  Scénario: retrouver mon choix en rouvrant la page sans changer la session
    Étant donné une session sans sandbox imposée, en local
    Et l'interface ouverte sur la session
    Quand j'ouvre les réglages de la sandbox
    Et je choisis « Gondolin VM » comme sandbox par défaut
    Et je rouvre la page et les réglages de la sandbox
    Alors la sandbox par défaut est « Gondolin VM »
    Et la sandbox de cette session est « None (local) »
    Et les réglages annoncent que la VM a accès au dossier du projet et au web public

  Scénario: comprendre ce que la VM imposée permet, même avec un défaut local
    Étant donné une session dont la variable d'environnement impose la VM
    Et l'interface ouverte sur la session
    Quand j'ouvre les réglages de la sandbox
    Alors la sandbox par défaut est « None (local) »
    Et les réglages annoncent que la VM a accès au dossier du projet et au web public

  Scénario: vérifier après la disparition de l'image, la préparer et suivre le téléchargement
    Étant donné une session dont la variable d'environnement impose la VM
    Et l'interface ouverte sur la session
    Quand j'ouvre les réglages de la sandbox
    Alors tous les prérequis de la sandbox sont prêts
    Quand l'image Alpine disparaît du cache
    Et je clique sur « Verify » dans les réglages de la sandbox
    Alors le prérequis « Alpine image » est signalé manquant
    Et la zone d'annonce de la préparation est prête, encore vide
    Quand je clique sur « Prepare » dans les réglages de la sandbox
    Alors la préparation indique « Alpine image… »
    Quand le téléchargement de l'image se termine
    Alors la préparation indique « Setup complete. »
    Et tous les prérequis de la sandbox sont prêts

  Scénario: mesurer le temps de démarrage de la VM
    Étant donné une session dont la variable d'environnement impose la VM
    Et l'interface ouverte sur la session
    Quand j'ouvre les réglages de la sandbox
    Et je clique sur « Test sandbox » dans les réglages de la sandbox
    Alors le test de la sandbox indique « VM ready in 2.1 s »

  Scénario: sans variable imposée, essayer la VM choisie par défaut
    Étant donné une session sans sandbox imposée, en local
    Et l'interface ouverte sur la session
    Quand j'ouvre les réglages de la sandbox
    Alors la sandbox de cette session est « None (local) »
    Et les réglages n'évoquent pas OCTAVE_CHILD_SANDBOX
    Et les réglages n'annoncent aucun accès de VM
    Quand je clique sur « Test sandbox » dans les réglages de la sandbox
    Alors le test de la sandbox indique « Local Python ready in 0.2 s »
    Quand je choisis « Gondolin VM » comme sandbox par défaut
    Alors les réglages annoncent que la VM a accès au dossier du projet et au web public
    Quand je clique sur « Test sandbox » dans les réglages de la sandbox
    Alors le test de la sandbox indique « VM ready in 2.1 s »
    Et la sandbox de cette session est « None (local) »

  Scénario: comprendre pourquoi la VM ne démarre pas
    Étant donné une session dont la variable d'environnement impose la VM
    Et que le démarrage de la VM échouera avec « Python: not ready after 30 s, including sandbox startup. »
    Et l'interface ouverte sur la session
    Quand j'ouvre les réglages de la sandbox
    Et je clique sur « Test sandbox » dans les réglages de la sandbox
    Alors le test de la sandbox indique « Python: not ready after 30 s, including sandbox startup. »

  Scénario: hors ligne les actions de la sandbox sont indisponibles
    Étant donné une session dont la variable d'environnement impose la VM
    Et que l'image Alpine manque
    Et une connexion entre la page et le moteur qui peut tomber
    Et l'interface ouverte sur la session
    Quand j'ouvre les réglages de la sandbox
    Et la connexion au moteur tombe
    Alors le choix et les actions de la sandbox sont désactivés

  Scénario: voir les droits des sous-agents en l’absence de micro-VM
    Étant donné une session sans sandbox imposée, en local
    Et une machine sans prise en charge de la VM
    Et l'interface ouverte sur la session
    Quand j'ouvre les réglages de la sandbox
    Alors la sandbox par défaut est « None (local) »
    Et le choix de la VM est indisponible et les droits locaux sont annoncés
