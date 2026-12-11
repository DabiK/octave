# language: fr
Fonctionnalité: La ville branchée sur une vraie session d'équipe (lot D6)
  La ville rejoue par défaut la session e9a22442 (lot D5). Chaque élément qui vient du journal perd son violet ;
  seuls restent en exemple ceux que le journal de la session chargée ne fournit pas. L'ancienne session d98a684f
  reste consultable et se dessine comme avant.

  Scénario: l'adaptateur garde l'usage de chaque appel, les messages, les dépôts et les variables des workers
    Étant donné le journal de la session e9a22442
    Quand l'adaptateur le transforme
    Alors chaque appel porte les jetons d'entrée, de sortie, lus et écrits en cache, et son coût avec son origine
    Et le message de sender à reader figure avec son extrait, son heure d'envoi et son heure de livraison
    Et chaque dépôt porte sa cellule et la taille en octets de chaque espace publié
    Et chaque worker porte sa consigne d'équipe et les noms de ses variables à sa fin
    Et la fenêtre du modèle est de 272 000 jetons, avec sa provenance

  Scénario: la fenêtre du modèle est journalisée avec sa configuration
    Étant donné une session hors réseau
    Quand l'agent principal est configuré
    Alors agent_configured porte la fenêtre de contexte du modèle
    Et l'adaptateur la reprend avec la provenance journal

  Scénario: les données embarquées dans la ville correspondent aux journaux de référence
    Étant donné les journaux d98a684f et e9a22442 de tests/fixtures
    Quand l'adaptateur les transforme
    Alors chacun est identique, champ par champ, au fichier que la ville embarque pour cette session

  Scénario: les étages et le niveau de cache viennent du dernier appel de l'agent
    Étant donné un agent dont le journal donne l'usage de chaque appel
    Alors son contexte à l'instant t est l'entrée plus les jetons lus et écrits en cache de son dernier appel commencé
    Et il a un étage par 3 000 jetons de ce contexte, 6 au plus
    Et son niveau de cache est la part de ce contexte lue en cache
    Et sans usage journalisé, le contexte reste l'estimation en caractères divisés par 4

  Scénario: le coût d'un agent est une estimation tant que le fournisseur ne le facture pas
    Étant donné un agent dont les appels portent un coût calculé par Pi
    Alors son coût à l'instant t est la somme des coûts de ses appels terminés
    Et il est présenté comme une estimation, et comme facturé seulement si le fournisseur l'a donné

  Scénario: un fork du journal devient une annexe reliée au repère d'où il part
    Étant donné la session e9a22442 et son fork verif né du repère apres-equipe
    Alors verif est une annexe du principal et non une maison au bout d'une route
    Et le pont part du principal à la hauteur de son contexte à l'instant du repère

  Scénario: la halle se construit à partir des droits et des dépôts du journal
    Étant donné la session e9a22442
    Alors la halle a un étal pour l'espace suivi
    Et ses droits sont ceux accordés aux workers à leur lancement, retirés à leur fin
    Et sa taille à l'instant t est celle du dernier dépôt avant t

  Scénario: le jardin d'un worker garde les noms que ses cellules ont définis et qui existaient à sa fin
    Étant donné un worker qui laisse la liste de ses variables
    Alors son jardin récolté ne garde que les noms définis par ses cellules réussies et présents dans cette liste
    Et les autres noms de la liste sont seulement comptés
    Et sans cette liste, le jardin reste celui des cellules réussies

  Scénario: un élément reste violet tant que le journal de la session ne le fournit pas
    Étant donné la session chargée
    Alors chaque catégorie de la couche d'exemple n'apparaît que si les données de la session n'ont pas ce champ
    Et pour e9a22442 seuls les fichiers modifiés par agent restent en exemple
    Et pour d98a684f la couche d'exemple est inchangée
