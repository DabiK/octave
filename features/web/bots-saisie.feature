# language: fr
# Saisies d'un bot : une réponse lente, une panne ou un autre écran ne déplacent ni ne perdent ce que j'écris.
Fonctionnalité: Saisies et réponses lentes d'un bot
  Un enregistrement peut durer. Pendant ce temps je vais ailleurs ou je continue d'écrire, et la réponse ne me dérange pas.

  Contexte:
    Étant donné le bot « Nestor » qui travaille depuis deux semaines

  Scénario: une réponse tardive ne me ramène pas au bot que j'ai quitté
    Étant donné le bot « Iris » qui vient d'être créé
    Et le bot « Iris » est arrêté
    Et la vue « Automations » du bot « Nestor » ouverte
    Quand je prépare une automatisation « Relance » qui dit « Relance les hôtes. »
    Et j'enregistre, et le service tarde à répondre à « automation »
    Et j'ouvre le bot « Iris »
    Alors la conversation est remplacée par « Iris is stopped. »
    Quand le service répond enfin à « automation »
    Alors la conversation reste remplacée par « Iris is stopped. »

  Scénario: une réponse tardive ne change pas la vue que j'ai ouverte depuis
    Étant donné la vue « Goals » du bot « Nestor » ouverte
    Quand je crée l'objectif « Refaire les photos » fini quand « Les 64 lieux ont une photo. », et le service tarde à répondre à « goal »
    Et j'ouvre la vue « Settings » du bot
    Et le service répond enfin à « goal »
    Alors la vue « Settings » du bot reste affichée
    Quand j'ouvre la vue « Goals » du bot
    Alors « Refaire les photos » montre « Les 64 lieux ont une photo. »

  Scénario: une réponse tardive ne referme pas ce que j'ai ouvert entre-temps
    Étant donné la vue « Automations » du bot « Nestor » ouverte
    Quand je prépare une automatisation « Relance » qui dit « Relance les hôtes. »
    Et j'enregistre, et le service tarde à répondre à « automation »
    Et j'ouvre « Friday review » dans le panneau
    Et le service répond enfin à « automation »
    Alors « Friday review » reste ouvert dans le panneau

  Scénario: un ajout lent ne me ramène pas au sujet que j'ai quitté
    Étant donné la vue « Memory » du bot « Nestor » ouverte
    Quand je commence à ajouter le souvenir « Le parking ferme à 22 h. »
    Et j'enregistre le souvenir, et le service tarde à répondre
    Et je choisis le sujet « équipe » sur la carte
    Et le service répond enfin à « remember »
    Alors sa mémoire montre le sujet « Équipe » et ses 4 souvenirs

  Scénario: un ajout lent ne remplace pas la recherche commencée entre-temps
    Étant donné la vue « Memory » du bot « Nestor » ouverte
    Quand je commence à ajouter le souvenir « Le parking ferme à 22 h. »
    Et j'enregistre le souvenir, et le service tarde à répondre
    Et je cherche « acompte » dans sa mémoire
    Et le service répond enfin à « remember »
    Alors le souvenir « Le parking ferme à 22 h. » ne s'ouvre pas par-dessus ma recherche

  Scénario: revenir pendant un enregistrement ne crée pas deux fois la même chose
    Étant donné la vue « Goals » du bot « Nestor » ouverte
    Quand je crée l'objectif « Refaire les photos » fini quand « Les 64 lieux ont une photo. », et le service tarde à répondre à « goal »
    Et j'ouvre la vue « Settings » du bot
    Et j'ouvre la vue « Goals » du bot
    Alors l'objectif en cours d'envoi ne se modifie plus
    Quand le service répond enfin à « goal »
    Alors la saisie d'un objectif est refermée
    Et « Refaire les photos » montre « Les 64 lieux ont une photo. »

  Scénario: ce que j'écris pendant un enregistrement reste dans le champ
    Étant donné la vue « Settings » du bot « Nestor » ouverte
    Quand j'écris « Première phrase. » dans « Identity »
    Et j'enregistre, et le service tarde à répondre à « update »
    Et j'ajoute « Seconde phrase. » dans « Identity »
    Et le service répond enfin à « update »
    Alors « Identity » contient encore « Première phrase. Seconde phrase. »

  Scénario: un nombre tapé dès l'ouverture des réglages est enregistré
    Étant donné la vue « Goals » du bot « Nestor » ouverte
    Quand j'ouvre les réglages et je règle aussitôt « Sessions at once » sur « 0 »
    Alors le panneau dit « Off. It does the work itself. »
    Et le réglage « Sessions at once » vaut « 0 »

  Scénario: une heure tapée dès l'ouverture des réglages est enregistrée
    Étant donné la vue « Goals » du bot « Nestor » ouverte
    Quand j'ouvre les réglages et je règle aussitôt « Consolidation time » sur « 04:15 »
    Et je recharge la page du bot
    Alors le réglage « Consolidation time » vaut « 04:15 »

  Plan du scénario: un réglage retapé pendant son enregistrement reste dans le champ
    Étant donné la vue « Settings » du bot « Nestor » ouverte
    Quand je règle « <réglage> » sur « <premier> », et le service tarde à répondre
    Et je tape « <second> » dans le réglage « <réglage> » sans l'enregistrer
    Et le service répond enfin à « update »
    Alors le réglage « <réglage> » vaut « <second> »

    Exemples:
      | réglage            | premier | second |
      | Sessions at once   | 5       | 2      |
      | Consolidation time | 04:15   | 05:30  |

  Scénario: une heure refusée laisse la place à celle choisie ailleurs
    Étant donné la vue « Settings » du bot « Nestor » ouverte
    Et un service qui refuse de changer un réglage : « This time cannot be used. »
    Quand je règle « Consolidation time » sur « 04:15 »
    Alors le panneau refuse avec « This time cannot be used. »
    Et le réglage « Consolidation time » vaut « 04:15 »
    Quand la consolidation du bot « Nestor » passe à « 06:00 » depuis une autre fenêtre
    Alors le réglage « Consolidation time » vaut « 06:00 »

  Scénario: une heure enregistrée en quittant la fenêtre suit celle choisie ailleurs
    Étant donné la vue « Settings » du bot « Nestor » ouverte
    Quand je tape « 04:15 » dans « Consolidation time », puis je quitte la fenêtre
    Et la consolidation du bot « Nestor » passe à « 06:00 » depuis une autre fenêtre
    Alors le réglage « Consolidation time » vaut « 06:00 »

  Scénario: un formulaire de création ne se modifie plus une fois envoyé
    Étant donné la vue « Goals » du bot « Nestor » ouverte
    Quand je crée l'objectif « Refaire les photos » fini quand « Les 64 lieux ont une photo. », et le service tarde à répondre à « goal »
    Alors l'objectif en cours d'envoi ne se modifie plus

  Scénario: deux adresses créées de suite montrent chacune leur secret
    Étant donné la vue « Automations » du bot « Nestor » ouverte
    Quand je crée une adresse à appeler « Premier »
    Et je crée une adresse à appeler « Second »
    Alors les secrets de « Premier, Second » sont montrés
    Quand je dis avoir gardé le secret de « Premier »
    Alors les secrets de « Second » sont montrés

  Scénario: le clavier garde sa place dans les automatisations
    Étant donné la vue « Automations » du bot « Nestor » ouverte
    Quand je choisis « New automation » au clavier
    Alors le focus est sur « Repeats »
    Quand je choisis « Cancel » au clavier
    Alors le focus est sur « New automation »
    Quand je crée une adresse à appeler « Premier »
    Alors le focus est dans l'encart du secret
    Quand je choisis « I’ve saved the secret » au clavier
    Alors le focus est sur « Premier »

  Scénario: un message envoyé puis une panne ne répètent pas mon brouillon
    Étant donné l'interface ouverte sur la session
    Quand j'ouvre le bot « Nestor »
    Alors la conversation du bot « Nestor » est ouverte
    Quand le moteur du bot « Nestor » tombe entre mon message « Premier message » et le brouillon « Second texte »
    Alors la conversation du bot « Nestor » se rouvre sur une nouvelle session
    Et la zone de saisie contient exactement « Premier message » puis « Second texte »

  Scénario: un vieux texte d'une autre session ne remplace pas mon brouillon
    Étant donné l'interface ouverte sur la session
    Et un vieux texte « Texte d'ailleurs » gardé sans session dans le navigateur
    Quand je garde le brouillon « Brouillon de cette session » dans la session
    Et je recharge la page du bot
    Alors la zone de saisie contient « Brouillon de cette session »
