# WhatsApp — expérimental

**Baileys est un client non officiel. WhatsApp peut suspendre le compte ou casser la compatibilité à tout moment.** Ne pas utiliser son compte personnel comme appareil du bot. Aucun compte Meta Business requis. Pas de diffusion, de démarchage ni de groupes.

## Associer le bot

1. Préparer un numéro WhatsApp dédié à ce bot et un téléphone connecté à ce compte. Utiliser un **autre compte** pour le titulaire. Dans **Settings → Open channels**, choisir WhatsApp et l’appairage par QR pour ce bot. Aucun jeton ni chemin à saisir.
2. Sur le téléphone dédié, ouvrir **Appareils connectés → Connecter un appareil** et scanner le QR affiché localement. Ne jamais partager cette image ni le code qui suit. Si le QR expire, utiliser le nouveau ; recommencer après annulation ou expiration de l’appairage.
3. Depuis le compte personnel du titulaire, envoyer le code privé Octave au numéro dédié, en message direct. Le QR lie un appareil ; seul ce second code associe la personne autorisée. Essayer ensuite `/status`. Une réponse proposée se choisit en recopiant la commande `/choice …` correspondante, sans son libellé.

Seule la capacité **Messaging** est prévue. Octave lit le texte des nouveaux messages privés, pas les pièces jointes, l’historique, les citations, les groupes, les diffusions, les transferts signalés par WhatsApp ou les messages du compte dédié lui-même. Le nom de profil ne fait jamais foi. Si WhatsApp change l’identifiant de conversation (numéro ou LID), renouveler l’association du titulaire plutôt que deviner son identité. Pas de garantie de rattrapage après une coupure : les lots d’historique ne sont pas rejoués. Le service relance l’écoute après une panne et déduplique les arrivées récentes ; une livraison incertaine ne doit pas être renvoyée automatiquement.

Pour les [documents sortants](bots.md#envoyer-des-documents-au-titulaire), le bot envoie une pièce par message privé ; seule la première porte la légende.

Octave désactive le cache de réémission de Baileys : une demande de retransmission d’un appareil ne peut pas contourner une révocation. Si le titulaire change pendant un envoi, Octave ferme la socket puis se reconnecte avec le même appareil et le curseur sauvegardé. Un message déjà transmis ne peut pas être rappelé. En cas de doute, vérifier la livraison avant toute nouvelle demande.

## Gestion et diagnostic

- Le service crée un dossier privé distinct par appairage, hors dépôt. Il contient les clés de l’appareil : ne pas le copier, le publier, l’envoyer au modèle ou le partager entre bots. Le client Baileys et l’encodeur de QR sont importés à la demande, sans service de génération de QR distant.
- Désactiver arrête l’écoute sans révoquer l’appareil. Pour retirer l’accès, déconnecter dans Octave puis **vérifier sur le téléphone dédié** dans **Appareils connectés**. Si l’appareil y figure encore, le déconnecter aussi sur le téléphone : la révocation distante par Octave est limitée à cinq secondes et peut échouer hors ligne. Si l’appareil a été révoqué, recommencer l’appairage. En cas de conflit, vérifier qu’aucun autre service n’utilise cette session.
- Le manifeste ne demande aucun identifiant. Le service, et non un formulaire, fournit le dossier au connecteur. Le QR et la session ne sont pas des outils ni des données pour le modèle.

## Validation

`node --test tests/native-whatsapp.test.ts` substitue des clients simulés à Baileys et à `qrcode` (ni réseau, ni compte). Le scénario couvre le chargement différé, le QR, le redémarrage d’appairage, l’annulation et la révocation, le filtrage des messages, la reprise, les choix, les erreurs et deux sessions distinctes. Ce n’est pas un essai sur WhatsApp. Restent à vérifier séparément, après autorisation et avec des comptes de test dédiés, la lecture effective du QR sur téléphone, les formats de JID et de messages, les coupures réseau, la livraison et la révocation côté téléphone.
