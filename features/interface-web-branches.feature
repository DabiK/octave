# language: fr
Fonctionnalité: Branches isolées depuis l'interface web (lot G5)
  Pendant un tour, la page montre les branches isolées des workers et leur diff avec le point de départ.
  L'utilisateur peut intégrer une branche terminée au projet ou l'abandonner ; l'agent l'apprend à sa prochaine demande.

  Scénario: l'interface intègre une branche et en abandonne une autre pendant le tour
    Étant donné un principal qui a lancé deux branches isolées terminées
    Quand un client lit les branches et le diff de la première
    Alors il voit les deux branches et les fichiers changés par la première
    Quand il intègre la première et abandonne la seconde
    Alors le projet reçoit les changements de la première seulement
    Et l'agent apprend que ses branches ont été réglées depuis l'interface
    Et le journal garde l'action sans le contenu du diff

  Scénario: la page découpe le diff d'une branche en fichiers
    Étant donné un diff Git avec un fichier modifié, un fichier ajouté et un fichier binaire
    Alors la page compte les lignes ajoutées et retirées de chacun
    Et elle oublie le diff d'une branche qui n'est plus ouverte
