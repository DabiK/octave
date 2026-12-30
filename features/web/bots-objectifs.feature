# language: fr
# Objectifs d'un bot : ce que la personne décide, et les preuves que le bot apporte.
Fonctionnalité: Objectifs d'un bot
  Je dis ce qui doit être vrai à la fin. Le bot avance entre mes visites, montre ses preuves et ne clôt rien sans moi.

  Contexte:
    Étant donné le bot « Nestor » qui travaille depuis deux semaines

  Scénario: accepter un objectif que le bot propose
    Étant donné la vue « Goals » du bot « Nestor » ouverte
    Quand je choisis « Accept » sur « Répondre aux hôtes avant midi »
    Alors « Répondre aux hôtes avant midi » propose maintenant « Pause »
    Et la ligne du bot « Nestor » porte « 3 decisions for you »

  Scénario: confirmer la fin d'un objectif, preuve à l'appui
    Étant donné la vue « Goals » du bot « Nestor » ouverte
    Alors « Passer l’acompte à 30 % partout » montre « 64 lieux sur 64 affichent 30 %. Paiement de test accepté. »
    Quand je choisis « Confirm it’s done » sur « Passer l’acompte à 30 % partout »
    Et je choisis « Show 1 » dans le panneau
    Alors « Passer l’acompte à 30 % partout » montre « Done »

  Scénario: créer un objectif avec son critère de fin
    Étant donné la vue « Goals » du bot « Nestor » ouverte
    Quand je crée l'objectif « Réduire les annulations » fini quand « Moins de 5 % sur un mois. »
    Alors « Réduire les annulations » montre « Done when: Moins de 5 % sur un mois. »
    Et le panneau du bot montre « 3 goals under way. »

  Scénario: changer le critère de fin d'un objectif
    Étant donné la vue « Goals » du bot « Nestor » ouverte
    Quand j'ouvre « Accélérer la fiche d’un lieu » dans le panneau
    Et je change son critère de fin en « Moins d’une seconde. »
    Alors « Accélérer la fiche d’un lieu » montre « Done when: Moins d’une seconde. »

  Scénario: mettre un objectif en pause puis le reprendre
    Étant donné la vue « Goals » du bot « Nestor » ouverte
    Quand je choisis « Pause » sur « Quitter l’API v2 du prestataire de paiement »
    Alors « Quitter l’API v2 du prestataire de paiement » propose maintenant « Resume »
    Quand je choisis « Resume » sur « Quitter l’API v2 du prestataire de paiement »
    Alors « Quitter l’API v2 du prestataire de paiement » propose maintenant « Pause »

  Scénario: lire l'histoire et les limites d'un objectif
    Étant donné la vue « Goals » du bot « Nestor » ouverte
    Quand j'ouvre « Quitter l’API v2 du prestataire de paiement » dans le panneau
    Alors « Quitter l’API v2 du prestataire de paiement » montre « Deux flux migrés sur cinq. »
    Et « Quitter l’API v2 du prestataire de paiement » montre « Ne jamais couper un paiement en cours. »

  Scénario: abandonner un objectif demande une confirmation
    Étant donné la vue « Goals » du bot « Nestor » ouverte
    Quand j'ouvre « Accélérer la fiche d’un lieu » dans le panneau
    Et je choisis « Drop this goal » sur « Accélérer la fiche d’un lieu »
    Et je confirme « Drop the goal »
    Alors le panneau du bot montre « 1 goal under way. »

  Scénario: un objectif en cours de saisie survit à Échap et au changement de vue
    Étant donné la vue « Goals » du bot « Nestor » ouverte
    Quand je commence l'objectif « Réduire les annulations »
    Et j'appuie sur Échap
    Alors la vue « Goals » du bot est affichée
    Et l'objectif en cours de saisie reste « Réduire les annulations »
    Quand j'ouvre la vue « Memory » du bot
    Et j'ouvre la vue « Goals » du bot
    Alors l'objectif en cours de saisie reste « Réduire les annulations »

  Scénario: un objectif et un réveil nés d'un message extérieur le disent
    Étant donné le bot « Nestor » a lu un message extérieur, puis proposé l'objectif « Ouvrir un compte chez le prestataire » et créé l'automatisation « Rappel du compte »
    Et la vue « Goals » du bot « Nestor » ouverte
    Alors « Ouvrir un compte chez le prestataire » montre « Proposed after the bot read an outside message. Check it before you accept. »
    Quand j'ouvre la vue « Memory » du bot
    Alors le panneau dit « Proposed after the bot read an outside message. Check it before you accept. »
    Quand j'ouvre la vue « Automations » du bot
    Alors « Rappel du compte » montre « Created by Nestor after an outside message »

  Scénario: ce qui attend mon accord dit s'il vient d'un message extérieur
    Étant donné le bot « Nestor » a tout écrit après un message extérieur
    Et la vue « Memory » du bot « Nestor » ouverte
    Alors la décision « Quand deux options se valent, tu veux une recommandation, pas un tableau. » prévient « Proposed after the bot read an outside message. Check it before you accept. »
    Et la décision « Passer l’acompte à 30 % partout » prévient « Written after the bot read an outside message. Check it before you agree. »
    Et le message à envoyer prévient « Written after the bot read an outside message. Check it before you agree. »

  Scénario: une étape prévue après un message extérieur le dit
    Étant donné le bot « Nestor » a tout écrit après un message extérieur
    Et la vue « Goals » du bot « Nestor » ouverte
    Quand j'ouvre « Quitter l’API v2 du prestataire de paiement » dans le panneau
    Alors le panneau dit « Planned after Nestor read an outside message. Check it, then edit the goal to make it yours. »
    Et le panneau dit « After an outside message »
