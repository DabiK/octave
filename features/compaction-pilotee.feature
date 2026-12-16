# language: fr
Fonctionnalité: Compaction du contexte du principal
  Le principal voit l'occupation réelle de son contexte et compacte lui-même, avec une consigne, avant que le
  filet automatique ne le fasse. La compaction est active par défaut dans le chat et le moteur, et reste
  compatible avec les forks, les checkpoints et la reprise.

  Scénario: la jauge suit l'usage réel du dernier appel
    Étant donné un appel du principal dont le fournisseur rapporte son usage
    Quand le principal reçoit ensuite un résultat de cellule
    Alors l'occupation vaut l'usage réel de cet appel plus l'estimation des seuls messages ajoutés depuis
    Et après une compaction publiée, l'usage d'un appel antérieur n'est plus pris en compte

  Scénario: la carte d'occupation apparaît au-delà du seuil d'invitation
    Étant donné une occupation inférieure au seuil d'invitation
    Alors aucun appel du principal ne porte de carte
    Quand l'occupation dépasse le seuil d'invitation
    Alors l'appel suivant porte une seule carte avec le pourcentage, les jetons, le seuil du filet et la façon de compacter
    Et la carte n'est jamais enregistrée dans le transcript

  Scénario: l'agent compacte avec une consigne
    Étant donné un principal qui appelle compaction.compact avec une consigne
    Quand la synthèse est produite à la requête suivante
    Alors l'entrée de la synthèse contient la consigne masquée et bornée
    Et le journal enregistre une compaction déclenchée par l'agent avec l'occupation avant et après

  Scénario: le filet compacte automatiquement
    Étant donné un principal qui ne compacte pas
    Quand l'occupation atteint le seuil du filet
    Alors une synthèse est publiée avant l'appel suivant
    Et le journal enregistre une compaction déclenchée par le filet

  Scénario: le chat et le moteur activent la compaction par défaut
    Étant donné une session lancée par le chat ou le moteur
    Alors la compaction est active et son archive est dans le dossier de session, en accès privé
    Et l'option --compaction off la désactive, et le mode one-shot reste inchangé

  Scénario: un fork part de l'historique compacté
    Étant donné un principal dont une synthèse est publiée
    Quand il crée un fork ou un checkpoint
    Alors la branche part de la synthèse et des échanges récents, sans erreur
    Et elle est avertie que l'archive des sources n'est lisible que par le principal

  Scénario: la reprise retrouve l'archive des synthèses
    Étant donné une session compactée, fermée puis reprise avec --resume
    Quand le principal relit une source citée par la synthèse reprise
    Alors la lecture réussit depuis l'archive de la session d'origine
    Et une archive d'origine invalide est signalée à la reprise sans empêcher la reprise

  Scénario: la TUI montre l'occupation du principal
    Étant donné une session de chat ou une TUI attachée
    Quand le principal termine un appel
    Alors la barre d'état affiche son occupation et une compaction publiée y est signalée

  Scénario: une deuxième synthèse expirée laisse le tour et la vue précédente utilisables
    Étant donné une synthèse déjà publiée et une nouvelle demande explicite
    Quand la nouvelle synthèse expire puis répond trop tard
    Alors le principal conserve sa vue précédente et poursuit sans relance automatique immédiate
    Et une nouvelle demande explicite reste possible

  Scénario: l’arrêt global interrompt aussi une synthèse qui ne répond plus
    Étant donné une synthèse en attente
    Quand la session s’arrête
    Alors l'appel de synthèse est annulé et aucun remplacement n'est publié

  Scénario: l'usage mesuré évite une synthèse prématurée et une seule invitation suffit par dépassement
    Étant donné une estimation de taille supérieure au filet et une mesure réelle inférieure
    Quand l'occupation se maintient au-dessus du seuil d'invitation
    Alors le principal reçoit une seule invitation et aucune synthèse n'est lancée

  Scénario: un dépassement après une cellule compacte avec Pi et reprend sans rejouer la cellule
    Étant donné une cellule qui a incrémenté un compteur
    Quand le fournisseur refuse la taille du contexte avant de produire un fragment
    Alors Pi synthétise le lot clos et la requête réduite retrouve le compteur
    Et le compteur vaut toujours un

  Scénario: un dépassement persistant ne relance le modèle qu’une fois après réduction
    Quand la nouvelle requête est de nouveau refusée pour sa taille
    Alors le tour s'arrête avec une erreur de contexte et Python reste disponible

  Scénario: la reprise actualise les noms Python et réutilise la synthèse Pi sans ancien inventaire
    Étant donné des variables renommées après la dernière compaction
    Quand la session redémarre
    Alors le modèle voit les noms restaurés et le prochain résumé réutilise la synthèse précédente

  Scénario: le seuil interactif réduit un premier lot qui dépasse le filet avec le système
    Quand la première cellule produit une sortie qui fait dépasser le seuil
    Alors le principal poursuit avec la synthèse et la sortie reste archivée

  Scénario: Pi sépare l’historique du tour en cours et compte les deux synthèses
    Quand la coupe de Pi sépare un tour en cours et des échanges antérieurs
    Alors les deux synthèses sont comptées et publiées ensemble

  Scénario: une synthèse de secours refusée ne renvoie pas le contexte trop long
    Quand la synthèse après un dépassement revient tronquée
    Alors la vue reste intacte et aucun nouvel appel du principal n'est lancé

  Scénario: une demande seule trop grande est préservée sans synthèse ni réessai inutile
    Quand la demande initiale dépasse à elle seule la fenêtre du modèle
    Alors le tour échoue une fois et la demande entière reste dans la sauvegarde
