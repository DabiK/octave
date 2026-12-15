# language: fr
Fonctionnalité: Conversation de chaque sous-agent dans l'interface web
  Un clic sur un sous-agent montre sa conversation : la consigne qu'il a reçue, ses réponses, ses cellules
  et les agents qu'il a lui-même délégués, comme le fil du principal.

  Scénario: la page garde la conversation de chaque sous-agent à part du fil du principal
    Étant donné un principal qui délègue à un worker, lequel délègue à son tour
    Quand le journal rapporte la consigne, une cellule et la réponse du worker
    Alors la conversation du worker les montre dans l'ordre, avec sa propre délégation
    Et le fil du principal ne garde que sa délégation et la remise du worker
