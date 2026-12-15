# language: fr
Fonctionnalité: Réponses en Markdown dans l'interface web
  Le fil met en forme les réponses du modèle écrites en Markdown, sans jamais interpréter de HTML.

  Scénario: le fil met en forme le Markdown d'une réponse sans exécuter de HTML
    Étant donné une réponse avec titres, listes imbriquées, gras, code, tableau, citation et liens
    Quand la page l'analyse
    Alors chaque élément devient le bloc attendu
    Et le HTML reste du texte, et seuls les liens http, https et mailto sont cliquables

  Scénario: le fil garde lisible une réponse coupée en plein flux
    Étant donné une réponse en cours avec un bloc de code ou un gras non fermé
    Quand la page l'analyse
    Alors le code ouvert s'affiche comme du code et le délimiteur non fermé reste du texte

  Scénario: le fil rend les tournures courantes des modèles et reste rapide sur une entrée hostile
    Étant donné des titres avec « C# », du gras italique, « *args, **kwargs », des listes de tâches et des URL avec parenthèses
    Quand la page les analyse
    Alors chacune garde son texte et sa mise en forme
    Et une réponse de dizaines de milliers de délimiteurs non fermés s'analyse en moins d'une seconde
