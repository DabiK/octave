# language: fr
Fonctionnalité: Résilience face aux erreurs du fournisseur
  Un appel au modèle revenu en erreur passagère est relancé par les briques de Pi avant d'abandonner, pour le principal,
  les workers et la compaction. Une erreur qui ne passera pas échoue tout de suite. Le journal et le parent reçoivent
  la catégorie de l'échec et son statut HTTP, jamais le message du fournisseur.

  Scénario: une erreur passagère est réessayée puis l'agent continue
    Étant donné un fournisseur qui répond 503 puis réussit
    Quand le principal traite une demande avec un plafond d'un appel modèle
    Alors la demande aboutit sans consommer le plafond
    Et le journal porte un nouvel essai avec son rang, sa catégorie, son statut et son attente

  Scénario: un flux coupé en cours de réponse est repris sans doublon
    Étant donné un fournisseur dont la réponse se coupe après un début de texte puis réussit
    Quand le principal traite une demande
    Alors l'historique garde une seule réponse de l'assistant, celle du nouvel essai

  Scénario: des erreurs passagères répétées finissent en échec avec leur catégorie
    Étant donné un fournisseur qui répond toujours 429
    Quand le principal traite une demande
    Alors l'appel est relancé le nombre de fois réglé puis échoue
    Et le message dit le nombre de nouveaux essais et « limite de débit (429) »

  Scénario: une erreur définitive n'est pas réessayée
    Étant donné un fournisseur qui refuse la clé, annonce un quota épuisé ou un contexte trop long
    Quand le principal traite une demande
    Alors un seul appel part et le message dit la catégorie
    Et un statut définitif n'est pas relancé même si son texte ressemble à une panne passagère

  Scénario: l'interruption coupe l'attente d'un nouvel essai
    Étant donné un nouvel essai prévu dans une minute
    Quand le tour est interrompu
    Alors la demande s'arrête aussitôt comme une interruption

  Scénario: un sous-agent est sauvé par un nouvel essai
    Étant donné un worker dont le premier appel au modèle échoue en 503
    Quand le parent attend sa remise
    Alors le worker termine son travail et son journal porte le nouvel essai

  Scénario: un sous-agent en échec rend la catégorie au parent
    Étant donné un worker dont tous les appels au modèle échouent en 429
    Quand le parent lit sa remise
    Alors l'erreur dit la catégorie, le nombre d'essais et que le Python du worker est fermé
    Et le journal du worker porte la catégorie et le statut

  Scénario: la compaction profite des mêmes nouveaux essais
    Étant donné un appel de compaction qui échoue une fois en 503
    Quand le service demande sa synthèse
    Alors l'appel est relancé et rend la synthèse

  Scénario: le délai demandé par le fournisseur est respecté et borné
    Étant donné un fournisseur qui répond 429 avec un délai de nouvel essai
    Quand les essais du transport de Pi sont activés
    Alors la requête repart après le délai demandé, pas avant
    Et un délai supérieur à l'attente maximale n'est pas attendu
    Et sans réglage le transport ne relance pas

  Scénario: le journal et les trames ne portent ni message brut ni secret
    Étant donné un fournisseur dont le message d'erreur contient un marqueur
    Quand l'appel est réessayé puis échoue
    Alors ni le journal ni les trames du moteur ne contiennent le marqueur

  Scénario: les nouveaux essais se règlent par option, variable d'environnement et préférence
    Étant donné une option, une variable d'environnement et une préférence
    Alors l'option l'emporte sur la variable, qui l'emporte sur la préférence
    Et sans réglage les valeurs sont celles de Pi
    Et zéro désactive les nouveaux essais

  Scénario: un statut transitoire et une exception réseau partagent le même budget
    Quand une requête reçoit un statut 408 puis une coupure de connexion
    Alors les deux échecs consomment les essais du même appel

  Scénario: le délai serveur trop long suspend aussi les appels suivants
    Quand le fournisseur demande une attente supérieure au budget
    Alors la date possible est indiquée et les appels précoces restent suspendus

  Scénario: le délai fournisseur est partagé dès la réception des en-têtes
    Quand une réponse 429 annonce un délai et garde son flux ouvert
    Alors les autres agents respectent immédiatement cette attente

  Scénario: un fournisseur silencieux libère le tour sans attendre sa réponse tardive
    Quand le flux reste silencieux au-delà du délai configuré
    Alors le tour suivant peut commencer

  Scénario: les appels simultanés partagent les essais supplémentaires du fournisseur
    Quand cinq appels simultanés échouent avec trois nouveaux essais autorisés
    Alors le fournisseur reçoit huit tentatives au total

  Scénario: une limite de quota structurée arrête les essais au premier refus
    Quand le code signale un quota épuisé malgré un texte ambigu
    Alors le fournisseur reçoit une seule tentative

  Scénario: après des pannes répétées un seul appel vérifie le retour du fournisseur
    Quand le budget est épuisé puis plusieurs demandes arrivent ensemble
    Alors un seul appel de récupération part et son succès rétablit les appels normaux
