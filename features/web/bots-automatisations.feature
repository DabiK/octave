# language: fr
# Automatisations : ce qui réveille le bot à une heure, à une date ou quand un autre programme l'appelle.
Fonctionnalité: Automatisations d'un bot
  Je règle un réveil sans connaître la syntaxe cron. Une adresse à appeler montre son secret une seule fois.

  Contexte:
    Étant donné le bot « Nestor » qui travaille depuis deux semaines
    Et la vue « Automations » du bot « Nestor » ouverte

  Scénario: créer un réveil régulier par des choix simples
    Quand je prépare une automatisation « Relance » qui dit « Relance les hôtes sans réponse. »
    Et je la règle chaque « weekday » à « 08:30 »
    Et j'enregistre l'automatisation
    Alors « Relance » montre « Every weekday at 08:30 »
    Et « Relance » montre « Next tomorrow, 08:30 »

  Scénario: écrire une expression cron, et voir si elle est fausse
    Quand je prépare une automatisation « Relance » qui dit « Relance les hôtes sans réponse. »
    Et j'écris l'expression cron « 0 25 * * * »
    Alors l'automatisation ne peut pas être enregistrée
    Quand je change l'expression cron en « 15 7 * * 1 »
    Et j'enregistre l'automatisation
    Alors « Relance » montre « Every Monday at 07:15 »

  Scénario: programmer une seule fois, à une date à venir
    Quand je prépare une automatisation « Vœux » qui dit « Prépare les vœux. »
    Et je la règle une seule fois, le « 2026-12-01 » à « 09:00 »
    Alors l'automatisation ne peut pas être enregistrée
    Quand je change sa date pour le « 2027-01-04 »
    Et j'enregistre l'automatisation
    Alors « Vœux » montre « Once, 4 January 2027, 09:00 »

  Scénario: une adresse à appeler montre son secret une seule fois
    Quand je prépare une automatisation « Demande » qui dit « Classe la demande. »
    Et je la règle pour quand un autre programme l'appelle
    Et j'enregistre l'automatisation
    Alors le secret de « Demande » est montré avec un exemple à copier
    Quand je choisis « I’ve saved the secret » dans le panneau
    Et j'ouvre « Demande » dans le panneau
    Alors le secret n'est plus nulle part dans la page
    Quand je demande un nouveau secret pour « Demande »
    Alors un autre secret est montré

  Scénario: couper, lancer et supprimer une automatisation
    Quand je coupe « Morning report »
    Alors le panneau du bot montre « 3 automations on, 2 off. »
    Quand je choisis « Run Refused payments now » dans le panneau
    Alors « Refused payments » montre « Started »
    Quand j'ouvre « Friday review » dans le panneau
    Et je choisis « Delete » sur « Friday review »
    Et je confirme « Delete it »
    Alors « Friday review » a disparu du panneau

  Scénario: changer l'heure d'une automatisation
    Quand j'ouvre « Morning report » dans le panneau
    Et je choisis « Edit » sur « Morning report »
    Et je la règle chaque « weekday » à « 07:45 »
    Et j'enregistre l'automatisation
    Alors « Morning report » montre « Every weekday at 07:45 »

  Scénario: le fil dit ce qui a réveillé le bot
    Quand l'automatisation « Morning report » du bot « Nestor » se déclenche, et il répond « Tout va bien. »
    Alors le fil dit que « Morning report » a lancé ce tour
    Et le fil montre la réponse « Tout va bien. »

  Scénario: un secret montré une fois reste jusqu'à ce que je dise l'avoir gardé
    Quand je prépare une automatisation « Demande » qui dit « Classe la demande. »
    Et je la règle pour quand un autre programme l'appelle
    Et j'enregistre l'automatisation
    Alors le secret de « Demande » est montré avec un exemple à copier
    Quand j'ouvre « Demande » dans le panneau
    Et j'appuie sur Échap
    Alors le même secret est encore montré
    Quand j'ouvre la vue « Goals » du bot
    Et j'ouvre la vue « Automations » du bot
    Alors le même secret est encore montré
    Quand je choisis « I’ve saved the secret » dans le panneau
    Alors le secret n'est plus nulle part dans la page

  Scénario: une automatisation en cours de saisie survit à Échap et au changement de vue
    Quand je prépare une automatisation « Relance » qui dit « Relance les hôtes sans réponse. »
    Et j'appuie sur Échap
    Et j'ouvre la vue « Goals » du bot
    Et j'ouvre la vue « Automations » du bot
    Alors l'automatisation en cours de saisie dit « Relance les hôtes sans réponse. »
