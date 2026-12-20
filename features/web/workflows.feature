# language: fr
# Onglet Workflows de la conversation ouverte : les exécutions de la session et de ses reprises, les autres sessions
# ne s'affichent pas, et les exécutions sans session sont seulement comptées comme archivées.
Fonctionnalité: Workflows de la conversation ouverte
  L'onglet Workflows du fil lit les traces sur disque par le lanceur. Il montre les exécutions de la session ouverte
  et des sessions qu'elle reprend, jamais celles des autres sessions du dossier. Les exécutions sans session restent
  sur le disque et sont seulement comptées.

  Scénario: l'onglet Workflows ne montre que les exécutions de la conversation ouverte
    Étant donné une exécution « Contrôle du lot » de la session de la page
    Et une exécution « Autre travail » d'une autre session du dossier
    Et une ancienne exécution à plat « Ancien travail »
    Et l'interface ouverte sur la session
    Quand j'ouvre l'onglet Workflows
    Alors l'onglet Workflows montre l'exécution « Contrôle du lot »
    Et l'onglet Workflows ne montre pas l'exécution « Autre travail »
    Et l'onglet Workflows dit « 1 archived run outside this session »

  Scénario: une session reprise voit les exécutions de la session qu'elle reprend
    Étant donné une session passée « Résume le dépôt » du dossier « dossier de la page », qui a répondu « Trois modules. »
    Et une exécution « Contrôle du lot » de la session « Résume le dépôt »
    Et la session de la page reprend la session « Résume le dépôt », avec 2 variables Python restaurées
    Et l'interface ouverte sur la session
    Quand j'ouvre l'onglet Workflows
    Alors l'onglet Workflows montre l'exécution « Contrôle du lot »

  Scénario: les exécutions sans session archivées se comptent au pluriel
    Étant donné une ancienne exécution à plat « Ancien travail »
    Et une ancienne exécution à plat « Autre ancien travail »
    Et l'interface ouverte sur la session
    Quand j'ouvre l'onglet Workflows
    Alors l'onglet Workflows dit « 2 archived runs outside this session »

  Scénario: l'onglet Workflows suit le moteur qui remplace celui de la page
    Étant donné l'interface ouverte sur la session
    Quand un nouveau moteur remplace celui de la session
    Et une exécution « Nouveau moteur » de la session de la page
    Et j'ouvre l'onglet Workflows
    Alors l'onglet Workflows montre l'exécution « Nouveau moteur »
