# language: fr
Fonctionnalité: Vérifier une interface web depuis Bash

  Scénario: Le guide Playwright CLI est disponible à la demande dans un projet externe
    Quand Octave découvre les ressources du projet en solo ou en équipe
    Alors le catalogue décrit la validation web via Bash et laisse la priorité au guide du projet

  Scénario: Deux Python utilisent la CLI Playwright locale avec des sessions distinctes
    Quand deux agents interrogent Playwright CLI depuis le même dossier externe
    Alors Bash trouve la version installée par Octave et chaque agent dispose de sa propre session
