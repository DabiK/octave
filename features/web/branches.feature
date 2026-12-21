# language: fr
# Vue Branches de la page : les branches isolées des workers, leurs fichiers et leur diff, puis leur intégration ou abandon.
Fonctionnalité: Branches isolées des workers
  Pendant un tour, l'onglet Branches montre les branches isolées des workers, leurs fichiers modifiés et le diff
  de chacun avec le point de départ. Une branche terminée s'intègre au projet ou s'abandonne, après confirmation.

  Scénario: l'interface intègre une branche et en abandonne une autre pendant le tour
    Étant donné ces branches isolées, ouvertes pendant le tour :
      | branche | état     | fichiers modifiés   |
      | index   | terminée | ajout.txt, base.txt |
      | tests   | terminée | base.txt            |
      | veille  | en cours | notes.txt           |
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Lance les branches »
    Alors l'onglet actif du panneau est « Agents »
    Quand j'ouvre la vue des branches
    Alors le panneau des branches liste les branches « index », « tests » et « veille »
    Et le panneau des branches montre la branche « index » avec ces fichiers :
      | fichier   | changement |
      | ajout.txt | +1 −0      |
      | base.txt  | +1 −0      |
    Quand je choisis la branche « veille »
    Alors le panneau des branches dit que « veille » travaille encore, sans bouton pour l'intégrer
    Quand je choisis la branche « index »
    Et je demande d'intégrer la branche au projet
    Alors le panneau des branches demande « Apply these changes to the project? »
    Quand je confirme l'intégration de la branche
    Alors le panneau des branches liste les branches « tests » et « veille »
    Quand je choisis la branche « tests »
    Et je demande d'intégrer la branche au projet
    Et je confirme l'intégration de la branche
    Alors le panneau des branches signale « Merge conflict. Check the parent files. The branch remains available. »
    Et le panneau des branches liste les branches « tests » et « veille »
    Quand je demande d'abandonner la branche
    Alors le panneau des branches demande « Discard the copy and its changes? »
    Quand je confirme l'abandon de la branche
    Alors le panneau des branches montre la seule branche « veille »

  Scénario: la page découpe le diff d'une branche en fichiers
    Étant donné la branche isolée terminée « revue », ouverte pendant le tour, dont le diff est :
      """
      diff --git a/src/a.py b/src/a.py
      index 1..2 100644
      --- a/src/a.py
      +++ b/src/a.py
      @@ -1,3 +1,3 @@
       def f():
      -    return 1
      +    return 2
      +# fin
      diff --git a/neuf.txt b/neuf.txt
      new file mode 100644
      --- /dev/null
      +++ b/neuf.txt
      @@ -0,0 +1 @@
      +bonjour
      diff --git a/logo.png b/logo.png
      new file mode 100644
      GIT binary patch
      literal 3
      Kc${N

      diff --git "a/r\303\251sum\303\251.md" "b/r\303\251sum\303\251.md"
      index 1..2 100644
      --- "a/r\303\251sum\303\251.md"
      +++ "b/r\303\251sum\303\251.md"
      @@ -1 +1 @@
      -avant
      \ No newline at end of file
      +après
      """
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Montre la branche »
    Et j'ouvre la vue des branches
    Alors le panneau des branches montre la branche « revue » avec ces fichiers :
      | fichier   | changement |
      | src/a.py  | +2 −1      |
      | neuf.txt  | +1 −0      |
      | logo.png  | binary     |
      | résumé.md | +1 −1      |
    Et le panneau des branches compte « +4 −2 » sur toute la branche
    Quand j'ouvre le fichier « résumé.md » de la branche
    Alors le diff de « résumé.md » retire « avant » et ajoute « après »
    Quand j'ouvre le fichier « logo.png » de la branche
    Alors le panneau des branches dit que « logo.png » est binaire, sans aperçu
