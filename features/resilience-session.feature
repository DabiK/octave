# language: fr
Fonctionnalité: Continuer une session après une panne
  Le principal reprend un ensemble cohérent et signale les opérations à vérifier.

  Scénario: une copie Python corrompue revient à une génération cohérente
    Étant donné deux générations complètes
    Quand la dernière copie Python est endommagée
    Alors le principal retrouve la conversation et les variables de la génération précédente

  Scénario: une copie Python unique endommagée laisse la conversation vérifiée accessible
    Quand la seule copie Python ne correspond plus à son empreinte
    Alors la conversation et l'historique restent utilisables si leurs empreintes sont valides

  Scénario: deux publications partielles préservent la dernière copie complète
    Quand deux publications successives ignorent une variable
    Alors la dernière génération complète reste accessible avec le suffixe @complete

  Scénario: deux interruptions après admission conservent la génération choisie et les demandes
    Quand deux reprises s'interrompent après l'accusé de réception
    Alors les demandes et la référence exacte de la génération de départ sont conservées

  Scénario: une même demande durable ne réexécute pas la cellule après reprise
    Quand le même identifiant et le même texte sont présentés après reprise sans fournisseur
    Alors le moteur restitue le résultat enregistré
    Et il refuse un autre texte pour le même identifiant

  Scénario: une écriture interrompue en pleine cellule reste incertaine sans rejeu
    Quand le moteur disparaît après une écriture et avant le retour de la cellule
    Alors la reprise signale l'opération inconnue et cent renvois ne répètent pas l'écriture

  Scénario: une demande acceptée reste consultable si la publication du tour échoue
    Quand le dossier de sauvegarde est indisponible
    Alors le reçu indépendant conserve le résultat

  Scénario: une demande entre deux sauvegardes manquées reste récupérable
    Quand la sauvegarde échoue et que le tour suivant est interrompu dès son admission
    Alors les deux demandes restent accessibles

  Scénario: une admission refusée sur disque peut être retentée avec le même identifiant
    Quand le moteur ne parvient pas à enregistrer une admission
    Alors le même identifiant peut être accepté une fois après rétablissement du disque

  Scénario: une lignée refuse deux moteurs même après une pause du premier
    Quand un second moteur essaie de reprendre une session déjà reprise par un moteur vivant
    Alors il doit attendre la fermeture de celui-ci

  Scénario: le dernier tour sauvegardé reste visible en cas de panne du disque
    Quand la sauvegarde échoue après un point intermédiaire
    Alors la page indique le dernier tour enregistré

  Scénario: le renvoi explicite du brouillon incertain conserve son identifiant
    Quand le navigateur perd un accusé de réception
    Alors un renvoi volontaire du même texte garde la clé de la demande incertaine

  Scénario: le reçu retrouve la seule génération publiée si son pointeur est illisible
    Quand le pointeur courant est tronqué ou supprimé
    Alors le reçu indique la génération à vérifier

  Scénario: une erreur de lecture du curseur des demandes préserve le point vérifié
    Quand le curseur du dernier reçu est illisible
    Alors la reprise signale l'incertitude et conserve la sauvegarde vérifiée

  Scénario: la TUI garde la clé du message non confirmé après déconnexion
    Quand la connexion est coupée avant confirmation
    Alors le renvoi explicite du même message réutilise la clé initiale

  Scénario: les compteurs locaux de deux clients restent indépendants
    Quand deux anciens clients utilisent le même compteur local
    Alors les deux demandes distinctes sont exécutées

  Scénario: deux reprises web et un autre envoi préservent la clé incertaine
    Quand une demande sans accusé est suivie d'un autre envoi et de deux reprises
    Alors le navigateur retrouve la clé du premier envoi dans la même lignée

  Scénario: un échec de synchronisation après renommage ne confirme pas une admission refusée
    Quand la synchronisation du dossier échoue après renommage du reçu
    Alors le moteur permet de retenter l'admission avant le démarrage du tour
