# language: fr
# Popup du choix du modèle, dans la zone de saisie et à l'accueil : recherche, modèles par fournisseur et favoris.
Fonctionnalité: Choisir un modèle parmi ceux de plusieurs fournisseurs
  Trois fournisseurs connectés donnent près de cent modèles. La recherche réduit la liste et les favoris restent en tête,
  d'une session et d'un lancement à l'autre.

  Contexte:
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT et OpenCode Go connectés

  Scénario: la recherche réduit la liste et Entrée choisit le premier modèle trouvé
    Étant donné l'interface ouverte sur la session
    Quand j'ouvre le choix du modèle de la session
    Alors le choix du modèle propose :
      | ChatGPT     | gpt-essai, gpt-essai-pro |
      | OpenCode Go | deepseek-v4.1-flash      |
    Et le choix du modèle marque « gpt-essai » comme modèle actuel
    # Ni l'ordre des mots, ni les séparateurs ne comptent, et le nom du fournisseur se cherche aussi.
    Quand je cherche le modèle « flash V41 »
    Alors le choix du modèle propose :
      | OpenCode Go | deepseek-v4.1-flash |
    Quand je cherche le modèle « openai »
    Alors le choix du modèle propose :
      | ChatGPT | gpt-essai, gpt-essai-pro |
    Quand je cherche le modèle « introuvable »
    Alors le choix du modèle ne trouve aucun modèle
    Quand je cherche le modèle « opencode »
    Et je valide la recherche du modèle avec Entrée
    Alors le choix du modèle est fermé
    Et la zone de saisie montre le modèle « deepseek-v4.1-flash » et l'effort « Max »

  Scénario: un favori passe en tête de la liste et y reste après un rechargement
    Étant donné l'interface ouverte sur la session
    Quand j'ouvre le choix du modèle de la session
    Et j'ajoute « deepseek-v4.1-flash » aux modèles favoris
    Alors le choix du modèle propose :
      | Favorites | deepseek-v4.1-flash      |
      | ChatGPT   | gpt-essai, gpt-essai-pro |
    Et le focus reste sur le favori « deepseek-v4.1-flash »
    Et la zone de saisie montre le modèle « gpt-essai » et l'effort « Max »
    Quand je recharge l'onglet de la page
    Et j'ouvre le choix du modèle de la session
    Alors le choix du modèle propose :
      | Favorites | deepseek-v4.1-flash      |
      | ChatGPT   | gpt-essai, gpt-essai-pro |
    Quand je retire « deepseek-v4.1-flash » des modèles favoris
    Alors le choix du modèle propose :
      | ChatGPT     | gpt-essai, gpt-essai-pro |
      | OpenCode Go | deepseek-v4.1-flash      |

  Scénario: un favori que le moteur ne peut pas enregistrer n'est pas gardé
    Étant donné un moteur qui ne peut pas enregistrer les modèles favoris
    Et l'interface ouverte sur la session
    Quand j'ouvre le choix du modèle de la session
    Et j'ajoute « gpt-essai-pro » aux modèles favoris
    Alors le choix du modèle affiche le refus « Could not save settings. Check that preferences.json in the settings directory is valid and writable. »
    Et le choix du modèle propose :
      | ChatGPT     | gpt-essai, gpt-essai-pro |
      | OpenCode Go | deepseek-v4.1-flash      |
    Quand j'appuie sur ces touches dans le choix du modèle : « Escape »
    Alors le choix du modèle est fermé
    Quand j'ouvre le choix du modèle de la session
    Alors le choix du modèle n'affiche plus de refus

  Scénario: au clavier, les flèches parcourent la liste, Entrée choisit et Échap ferme sans rien changer
    Étant donné l'interface ouverte sur la session
    Quand j'ouvre le choix du modèle de la session
    Et j'appuie sur ces touches dans le choix du modèle : « ArrowDown, ArrowDown, Escape »
    Alors le choix du modèle est fermé
    Et le bouton du modèle a le focus
    Et la zone de saisie montre le modèle « gpt-essai » et l'effort « Max »
    Quand j'ouvre le choix du modèle de la session
    Et j'appuie sur ces touches dans le choix du modèle : « ArrowDown, ArrowDown, Enter »
    Alors la zone de saisie montre le modèle « gpt-essai-pro » et l'effort « Max »

  Scénario: un clic sur le titre d'un groupe laisse le clavier dans la popup
    Étant donné l'interface ouverte sur la session
    Quand j'ouvre le choix du modèle de la session
    Et je clique sur le titre du groupe « ChatGPT » dans le choix du modèle
    Et j'appuie sur ces touches dans le choix du modèle : « ArrowDown, ArrowDown, Enter »
    Alors la zone de saisie montre le modèle « gpt-essai-pro » et l'effort « Max »

  Scénario: Échap vide d'abord la recherche, et Entrée ne choisit rien sans mot à chercher
    Étant donné l'interface ouverte sur la session
    Quand j'ouvre le choix du modèle de la session
    Et je cherche le modèle « deepseek »
    Et j'appuie sur ces touches dans le choix du modèle : « Escape »
    Alors le choix du modèle propose :
      | ChatGPT     | gpt-essai, gpt-essai-pro |
      | OpenCode Go | deepseek-v4.1-flash      |
    Quand j'appuie sur ces touches dans le choix du modèle : « Escape »
    Alors le choix du modèle est fermé
    Quand je choisis le modèle « gpt-essai-pro » dans la zone de saisie
    Et j'ouvre le choix du modèle de la session
    Et je cherche le modèle « - »
    Et je valide la recherche du modèle avec Entrée
    Alors le choix du modèle marque « gpt-essai-pro » comme modèle actuel

  Scénario: la popup se ferme quand le modèle ne peut plus changer
    Étant donné une connexion entre la page et le moteur qui peut tomber
    Et l'interface ouverte sur la session
    Quand j'ouvre le choix du modèle de la session
    Et la connexion au moteur tombe
    Alors le choix du modèle est fermé
    Et la zone de saisie ne permet plus de changer le modèle ni l'effort

  Scénario: l'accueil propose les mêmes favoris, après le modèle par défaut
    Étant donné un lanceur qui annonce pour une nouvelle session le modèle « gpt-essai-pro » et l'effort « High »
    Et l'interface ouverte sur la session
    Quand j'ouvre le choix du modèle de la session
    Et j'ajoute « deepseek-v4.1-flash » aux modèles favoris
    Et j'ouvre l'accueil
    Et j'ouvre le choix du modèle de l'accueil
    Alors le choix du modèle propose « Default · gpt-essai-pro », puis :
      | Favorites | deepseek-v4.1-flash      |
      | ChatGPT   | gpt-essai, gpt-essai-pro |
    Quand je cherche le modèle « deepseek »
    Et je valide la recherche du modèle avec Entrée
    Alors l'accueil annonce le modèle « deepseek-v4.1-flash » et l'effort « Default · High »
