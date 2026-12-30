# language: fr
# Mémoire d'un bot : la carte des sujets, la recherche, l'histoire d'un souvenir et ce que la personne peut y changer.
Fonctionnalité: Mémoire d'un bot
  La mémoire est ce qui fait durer un bot. Je vois ce qu'il sait, d'où il le tient et ce qui a changé.
  Je peux chercher, ajouter, corriger, oublier et effacer. Rien n'entre dans l'essentiel sans mon accord.

  Contexte:
    Étant donné le bot « Nestor » qui travaille depuis deux semaines

  Scénario: chercher un souvenir par ses mots
    Étant donné la vue « Memory » du bot « Nestor » ouverte
    Quand je cherche « acompte » dans sa mémoire
    Alors sa mémoire liste ces souvenirs :
      | L’acompte est de 30 % pour tous les lieux. |
    Quand je cherche « girafe » dans sa mémoire
    Alors sa mémoire dit « No memory mentions “girafe”. »

  Scénario: suivre un sujet depuis la carte
    Étant donné la vue « Memory » du bot « Nestor » ouverte
    Quand je choisis le sujet « équipe » sur la carte
    Alors sa mémoire montre le sujet « Équipe » et ses 4 souvenirs
    Et sa mémoire garde « Le point d’équipe est le mardi à 10 h. »
    Quand je choisis « All memories » dans le panneau
    Alors le panneau du bot montre « 48 memories. »

  Scénario: lire d'où vient un souvenir et ce qu'il a remplacé
    Étant donné la vue « Memory » du bot « Nestor » ouverte
    Quand j'ouvre le souvenir « L’acompte est de 30 % pour tous les lieux. »
    Alors ce souvenir porte la mention « Noted by Nestor »
    Et sa fiche dit « Conversation, yesterday » à la ligne « From »
    Et sa fiche dit « L’acompte est de 20 %. » à la ligne « Before »

  Scénario: lire les souvenirs qu'une fusion a réunis
    Étant donné la vue « Memory » du bot « Nestor » ouverte
    Quand j'ouvre le souvenir « Lancer deux suites à la fois donne de faux échecs. »
    Alors sa fiche dit « L’échec du 22 ne se répète pas seul. » à la ligne « Joined from »

  Scénario: ajouter un souvenir
    Étant donné la vue « Memory » du bot « Nestor » ouverte
    Quand j'ajoute le souvenir « Le lundi, l’équipe commence à 10 h. » sur « équipe »
    Alors sa mémoire garde « Le lundi, l’équipe commence à 10 h. »
    Et le souvenir « Le lundi, l’équipe commence à 10 h. » porte la mention « From you »

  Scénario: corriger un souvenir garde l'ancienne valeur dans son histoire
    Étant donné la vue « Memory » du bot « Nestor » ouverte
    Quand j'ouvre le souvenir « L’acompte est de 30 % pour tous les lieux. »
    Et je le corrige en « L’acompte est de 35 % pour tous les lieux. »
    Alors ce souvenir porte la mention « From you »
    Et sa fiche dit « L’acompte est de 30 % pour tous les lieux. » à la ligne « Before »

  Scénario: une correction refusée garde le texte saisi
    Étant donné un service qui refuse d'enregistrer un souvenir : « This memory changed meanwhile. »
    Et la vue « Memory » du bot « Nestor » ouverte
    Quand j'ouvre le souvenir « L’acompte est de 30 % pour tous les lieux. »
    Et je le corrige en « L’acompte est de 35 % pour tous les lieux. »
    Alors le panneau refuse avec « This memory changed meanwhile. »
    Et la correction saisie reste « L’acompte est de 35 % pour tous les lieux. »

  Scénario: oublier un souvenir, puis changer d'avis
    Étant donné la vue « Memory » du bot « Nestor » ouverte
    Quand j'ouvre le souvenir « L’acompte est de 30 % pour tous les lieux. »
    Et je choisis « Forget » sur ce souvenir
    Alors le panneau du bot montre « 47 memories. »
    Quand je choisis « Undo » dans le panneau
    Alors le panneau du bot montre « 48 memories. »

  Scénario: retrouver un souvenir oublié et le ramener
    Étant donné la vue « Memory » du bot « Nestor » ouverte
    Quand j'ouvre le souvenir « L’acompte est de 30 % pour tous les lieux. »
    Et je choisis « Forget » sur ce souvenir
    Et je filtre sa mémoire sur l'état « Forgotten »
    Alors sa mémoire liste ces souvenirs :
      | L’acompte est de 30 % pour tous les lieux. |
    Quand j'ouvre le souvenir « L’acompte est de 30 % pour tous les lieux. »
    Et je choisis « Bring it back » sur ce souvenir
    Alors le panneau du bot montre « 48 memories. »

  Scénario: effacer un souvenir demande une confirmation
    Étant donné la vue « Memory » du bot « Nestor » ouverte
    Quand j'ouvre le souvenir « Le gîte de la Combe ferme en janvier. » de la veille ou d'avant
    Et je choisis « Erase permanently » sur ce souvenir
    Alors le panneau du bot montre « 48 memories. »
    Quand je confirme « Erase permanently »
    Alors le panneau du bot montre « 47 memories. »
    Et sa mémoire ne garde plus « Le gîte de la Combe ferme en janvier. »

  Scénario: accepter ce que le bot propose de toujours garder en tête
    Étant donné la vue « Memory » du bot « Nestor » ouverte
    Quand je réponds « Keep » à « Quand deux options se valent, tu veux une recommandation, pas un tableau. »
    Alors le panneau confirme « Always in mind from now on. »
    Et la ligne du bot « Nestor » porte « 3 decisions for you »
    Quand je ne montre que l'essentiel
    Alors sa mémoire garde « Quand deux options se valent, tu veux une recommandation, pas un tableau. »

  Scénario: refuser la proposition laisse un souvenir ordinaire
    Étant donné la vue « Memory » du bot « Nestor » ouverte
    Quand je réponds « No » à « Quand deux options se valent, tu veux une recommandation, pas un tableau. »
    Alors le panneau confirme « Left as an ordinary memory. »
    Et le panneau du bot montre « 48 memories. »
    Quand je ne montre que l'essentiel
    Alors sa mémoire ne garde plus « Quand deux options se valent, tu veux une recommandation, pas un tableau. »

  Scénario: la place de l'essentiel se remplit quand j'y mets un souvenir
    Étant donné la vue « Memory » du bot « Nestor » ouverte
    Alors l'essentiel occupe moins de place que sa limite
    Quand j'ouvre le souvenir « L’acompte est de 30 % pour tous les lieux. »
    Et je choisis « Keep always in mind » sur ce souvenir
    Alors l'essentiel occupe plus de place qu'avant

  Scénario: une lecture en panne se réessaie
    Étant donné un service qui refuse de lire la mémoire : « The memory is being repaired. »
    Et la vue « Memory » du bot « Nestor » ouverte
    Alors le panneau refuse avec « The memory is being repaired. »
    Quand le service sait de nouveau lire la mémoire
    Et je choisis « Try again » dans le panneau
    Alors le panneau du bot montre « 48 memories. »

  Scénario: l'adresse d'un souvenir ancien le montre ouvert
    Étant donné la vue « Memory » du bot « Nestor » ouverte
    Quand j'ouvre l'adresse du souvenir « Le gîte de la Combe ferme en janvier. » du bot « Nestor »
    Alors ce souvenir est ouvert sous mes yeux

  Scénario: un passage mène au souvenir qu'il a appris
    Étant donné la vue « Consolidation » du bot « Nestor » ouverte
    Quand je choisis le passage « Nightly pass, 18 December »
    Et j'ouvre « Quatre réservations sur dix viennent du mobile. » depuis ce passage
    Alors la vue « Memory » du bot est affichée
    Et ce souvenir est ouvert sous mes yeux

  Scénario: une correction en cours reste sous le curseur quand le bot apprend autre chose
    Étant donné la vue « Memory » du bot « Nestor » ouverte
    Quand j'ouvre le souvenir « L’acompte est de 30 % pour tous les lieux. »
    Et je commence à le corriger en « L’acompte est de 35 % »
    Et le bot « Nestor » note 12 faits d'un coup
    Alors la correction saisie reste « L’acompte est de 35 % »
    Et je peux continuer à écrire la correction

  Scénario: le premier souvenir qu'on écrit reste quand le bot note le sien
    Étant donné le bot « Iris » qui vient d'être créé
    Et la vue « Memory » du bot « Iris » ouverte
    Quand je commence à ajouter le souvenir « Le lundi, l’équipe commence à 10 h. »
    Et le bot « Iris » note « Le projet s’appelle Escale. »
    Alors le panneau du bot montre « 1 memory. »
    Et le souvenir en cours d'ajout reste « Le lundi, l’équipe commence à 10 h. »
    Et je peux continuer à écrire le souvenir

  Scénario: un souvenir en cours d'ajout attend le retour d'une autre vue
    Étant donné la vue « Memory » du bot « Nestor » ouverte
    Quand je commence à ajouter le souvenir « Le lundi, l’équipe commence à 10 h. »
    Et j'appuie sur Échap
    Et j'ouvre la vue « Goals » du bot
    Et j'ouvre la vue « Memory » du bot
    Alors le souvenir en cours d'ajout reste « Le lundi, l’équipe commence à 10 h. »

  Scénario: parcourir toute une grande mémoire
    Étant donné le bot « Iris » qui vient d'être créé
    Et la vue « Memory » du bot « Iris » ouverte
    Quand le bot « Iris » note 648 faits d'un coup
    Et je demande tous ses souvenirs, jusqu'au dernier
    Alors sa mémoire liste 648 souvenirs
