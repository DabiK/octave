# language: fr
# Consolidation : ce que chaque passage a changé dans la mémoire, ce que les vérifications ont écarté, et comment le défaire.
Fonctionnalité: Consolidation de la mémoire d'un bot
  La nuit, la semaine et le mois, le bot relit et range sa mémoire. Je vois chaque changement, je peux lancer un passage
  et annuler d'un coup celui qui s'est trompé.

  Contexte:
    Étant donné le bot « Nestor » qui travaille depuis deux semaines

  Scénario: lire ce que la dernière nuit a changé
    Étant donné la vue « Consolidation » du bot « Nestor » ouverte
    Alors le panneau du bot montre « 6 changes today. »
    Et le panneau du bot montre « 1 set aside. »
    Et le passage a gardé ces changements :
      | Les paiements refusés le dimanche soir viennent surtout du plafond hebdomadaire des cartes. | Learned     |
      | Lancer deux suites à la fois donne de faux échecs.                                          | Joined      |
      | L’acompte est de 30 % pour tous les lieux.                                                  | Replaced    |
      | L’atelier photo est prévu le 18 décembre.                                                   | The date has passed |
      | Only you can change it.                                                                     | refused     |

  Scénario: ouvrir un passage plus ancien qui a échoué
    Étant donné la vue « Consolidation » du bot « Nestor » ouverte
    Quand je choisis le passage « Nightly pass, 19 December »
    Alors le panneau du bot montre « This pass failed. »
    Et le panneau dit « The model did not answer. »

  Scénario: lancer un passage et voir son résultat
    Étant donné un service qui fait durer les passages
    Et la vue « Consolidation » du bot « Nestor » ouverte
    Quand je choisis « Run a pass now » dans le panneau
    Alors le panneau du bot montre « Rereading… »
    Quand le passage du bot « Nestor » se termine
    Alors le panneau du bot montre « 1 change today. »
    Et le passage a gardé ces changements :
      | Les hôtes répondent surtout le soir. | Learned |

  Scénario: annuler un passage remet la mémoire comme avant
    Étant donné la vue « Consolidation » du bot « Nestor » ouverte
    Quand je choisis « Undo this pass » dans le panneau
    Et je confirme « Undo the pass »
    Alors le panneau du bot montre « Undone. »
    Quand j'ouvre la vue « Memory » du bot
    Et je cherche « acompte » dans sa mémoire
    Alors sa mémoire liste ces souvenirs :
      | L’acompte est de 20 %. |

  Scénario: un bot neuf n'a encore rien consolidé
    Étant donné le bot « Iris » qui vient d'être créé
    Et la vue « Consolidation » du bot « Iris » ouverte
    Alors le panneau du bot montre « No pass yet. »
