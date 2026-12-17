# language: fr
# Mise en forme des réponses de l'agent dans le fil : Markdown rendu, HTML laissé en texte, réponse coupée lisible.
Fonctionnalité: Réponses en Markdown dans le fil
  Le fil met en forme les réponses de l'agent écrites en Markdown : titres, listes, gras, italique, code, tableaux,
  citations et liens. Le HTML d'une réponse reste du texte, et seuls les liens http, https et mailto sont cliquables.
  Le code d'un bloc dont le langage est connu est coloré, lisible en sombre comme en clair.
  Une réponse encore en cours d'écriture reste lisible.

  Scénario: le fil met en forme le Markdown d'une réponse sans exécuter de HTML
    Étant donné un agent qui répond en Markdown :
      """
      ## Résultat **final**

      Le test `parse()` passe *enfin*.

      - un
      - deux
        - imbriqué **gras**
      - trois

      3. trois
      4. quatre

      > une citation
      > sur deux lignes

      | Fichier | Lignes |
      | :-- | --: |
      | a.ts | 12 |
      | b\|c | 3 |

      ```python
      print('<b>')
      ```

      <b>pas du gras</b> <img src=x onerror=alert(1)> [doc](https://octave.test/doc) [piège](javascript:alert(1)) <mailto:a@b.test> https://octave.test/x.
      """
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Résume »
    Alors la réponse montre le titre « Résultat final »
    Et la réponse montre « final » en gras
    Et la réponse montre le code « parse() »
    Et la réponse montre « enfin » en italique
    Et la réponse montre la liste « un », « deux » et « trois »
    Et la réponse montre « imbriqué gras » sous l'élément « deux »
    Et la réponse montre « gras » en gras
    Et la réponse montre la liste numérotée « trois » et « quatre », à partir de 3
    Et la réponse montre la citation « une citation sur deux lignes »
    Et la réponse montre le tableau :
      | Fichier | Lignes |
      | a.ts    | 12     |
      | b\|c    | 3      |
    Et la colonne « Lignes » du tableau est alignée à droite
    Et la réponse montre le bloc de code python « print('<b>') »
    Et la réponse montre tel quel le texte « <b>pas du gras</b> <img src=x onerror=alert(1)> »
    Et aucune balise HTML de la réponse n'est devenue un élément de la page
    Et les seuls liens de la réponse sont :
      | doc                   | https://octave.test/doc |
      | a@b.test              | mailto:a@b.test         |
      | https://octave.test/x | https://octave.test/x   |
    Et « piège » reste du texte dans la réponse

  Scénario: le fil garde lisible une réponse coupée en plein flux
    Étant donné un agent qui écrit en direct ce début de réponse, puis la finit par « Fin du flux. » :
      """
      Voici **le début, un `code non fermé et \*pas d'italique\*

      ```ts
      const x = 1;
      """
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Montre »
    Alors le texte en cours montre tel quel « Voici **le début, un `code non fermé et *pas d'italique* »
    Et le texte en cours montre le bloc de code ts « const x = 1; »
    Quand l'agent finit le texte en cours
    Alors le fil ne montre plus de texte en cours
    Et le fil montre la réponse « Fin du flux. »
    Et la réponse montre tel quel le texte « Voici **le début, un `code non fermé et *pas d'italique* »
    Et la réponse montre le bloc de code ts « const x = 1; »

  Scénario: le fil rend les tournures courantes des modèles
    Étant donné un agent qui répond en Markdown :
      """
      # C#

      ## Étape 1 : C# et F# ##

      ***gras italique*** puis def f(*args, **kwargs):

      - [ ] à faire
      - [x] fait

      Voir https://fr.wikipedia.org/wiki/Paris_(France). et [clic](JaVaScRiPt:alert(1))
      """
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Montre »
    Alors la réponse montre le titre « C# »
    Et la réponse montre le titre « Étape 1 : C# et F# »
    Et la réponse montre « gras italique » en gras et en italique
    Et la réponse montre tel quel le texte « def f(*args, **kwargs): »
    Et la réponse montre la liste de tâches « ☐ à faire » et « ☑ fait »
    Et les seuls liens de la réponse sont :
      | https://fr.wikipedia.org/wiki/Paris_(France) | https://fr.wikipedia.org/wiki/Paris_(France) |
    Et « clic » reste du texte dans la réponse

  Scénario: le fil reste utilisable devant une réponse faite de délimiteurs non fermés
    Étant donné un agent qui répond par « *a » répété 40000 fois
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Encore »
    Alors la réponse montre les 40000 « *a » tels quels, sans gras ni italique
    Et la page reste réactive après cette réponse

  Plan du scénario: le fil colore le code d'une réponse selon son langage, en <thème>
    Étant donné un système réglé en <thème>
    Et un agent qui répond en Markdown :
      """
      ```python
      def total(prix):  # somme
          return sum(prix) + 1 if prix else "vide"
      ```

      ```
      def sans_langage(): pass
      ```
      """
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Code »
    Alors le bloc de code python de la réponse montre « def », « # somme », « "vide" » et « 1 » chacun dans sa couleur, lisible sur son fond
    Et le bloc de code sans langage de la réponse reste d'une seule couleur

    Exemples:
      | thème  |
      | sombre |
      | clair  |

  Plan du scénario: le fil reste utilisable devant un bloc de code piégé pour la coloration, en <langage>
    Étant donné un agent qui répond par un bloc de code <langage> fait de « <motif> » répété <fois> fois
    Et un navigateur qui mesure les gels de la page
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Encore »
    Alors la réponse montre le bloc de code <langage> fait des <fois> « <motif> »
    Et la page reste réactive après cette réponse
    Et la page n'a jamais gelé plus de 2 secondes

    Exemples:
      | langage | motif    | fois  |
      | bash    | ${       | 12000 |
      | xml     | <script> | 3700  |
