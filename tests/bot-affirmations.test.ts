// Ce qu'un souvenir consolidé ne peut ni inventer ni perdre : nombres, dates, heures, versions, adresses.
import assert from "node:assert/strict";
import test from "node:test";
import { invented, lost } from "../src/bot/claims.ts";

const near = ["2026-12-01T09:00:00Z"];

test("une valeur recopiée telle quelle est toujours dite par sa source", () => {
  for (const text of ["Le taux de TVA est de 5,5 %", "The budget is $1,500 per month", "Le loyer est de 1 250,50 euros", "Python 3.14.2 et Node v24.12.0", "Serveur 192.168.1.10:8080", "Appelle le 06 12 34 56 78", "logs/2026-12-29.json",
    "1.234.567,89 €", "Version 3.10", "https://exemple.test/a?b=1.", "2026-12-29T10:30:00Z", "gpt-6.1-terra", "de 10 à 20 %", "disponible 24/7", "x86_64", "commit 3e29d02d3", "le 1er mars 2027", "ratio 16:9", "+33 6 12 34 56 78", "C++17", "-5 °C",
    "le 07.11.2026", "T1 2027", "à 9 h précises", "50k€", "né le 12/03/1985", "https://exemple.test/ports/8080"]) assert.equal(invented(text, [text], near), undefined, text);
});

test("la même valeur écrite autrement est reconnue", () => {
  for (const [source, text] of [["$1,500 per month", "1500 par mois"], ["Set 3 replicas for the API", "L'API a 3 réplicas"], ["à 14h30", "à 14:30"], ["à 9h", "à 9h00"], ["at 2:30 pm", "à 14:30"], ["né le 12/03/1985", "né le 1985-03-12"], ["en mars 2029", "2029-03"],
    ["trois serveurs", "3 serveurs"], ["Node 24", "Node v24"], ["3ème étage", "3e étage"], ["10 km", "10km"], ["ports 80 443", "80 et 443"], ["ports 80,443", "80 et 443"], ["sortie le 7 novembre", "sortie le 2026-11-07"], ["November 7, 2026", "2026-11-07"],
    ["le 4 mai", "2027-05-04"], ["le 4 mai 2027", "en mai 2027"], ["0612345678", "06 12 34 56 78"], ["localhost:5433", "le port 5433"], ["port 5433 sur localhost", "localhost:5433"], ["entre 10-20 %", "entre 10 et 20 %"],
    ["quatre-vingt-dix personnes", "90 personnes"], ["dix-sept serveurs", "17 serveurs"], ["soixante et onze", "71"], ["two dozen servers", "24 servers"], ["one hundred and five", "105"], ["5 M€", "5 000 000 €"], ["500 k€", "500 000 euros"], ["$1.5M", "1,5 million de dollars"],
    ["17 serveurs", "dix-sept serveurs"], ["le 12/03", "le 12 mars"], ["12/03", "2027-03-12"], ["le douze mars", "le 12 mars"], ["Python 3.14.2", "Python 3.14"], ["Node v24.12.0", "Node 24"], ["à 18 heures", "à 18h00"], ["à midi", "à 12h"], ["25 pour cent", "25 %"],
    ["in two months", "2027-02-01"], ["dans trois semaines", "le 2026-12-22"], ["il y a un mois", "2026-11-01"], ["l'année prochaine", "en 2027"], ["il y a deux ans", "en 2024"], ["le mois prochain", "en janvier 2027"], ["fin du mois", "le 2026-12-31"],
    ["On livre le 20", "Livraison le 2026-12-20"], ["fin janvier", "2027-01-31"], ["-10 % en promo", "remise de 10 %"], ["marge de -10 %", "marge de −10 %"], ["entre 5-10 %", "10 %"], ["une vingtaine de clients", "environ 20 clients"], ["3 mois", "trois mois"], ["trois mois", "3 mois"], ["un serveur récent", "un serveur neuf"], ["web-1 et web-2 tournent", "les deux serveurs tournent"], ["une API tierce", "a third-party API"], ["entre 3 to 5 Go", "de 3 à 5 Go"], ["porte 12A", "porte 12A"],
    ["deux ans et demi", "2,5 ans"], ["à 8 heures et demie", "à 8h30"], ["à 8h du soir", "à 20h"], ["100M users", "100 million users"], ["une demi-heure", "30 minutes"], ["fin d'année", "le 2026-12-31"], ["EUR 500", "500 €"], ["3 To", "3 TB"], ["12 500 personnes", "12500 personnes"], ["Vacances du 14 au 28 février", "Vacances du 2027-02-14 au 2027-02-28"], ["les 3, 4 et 5 mars", "les 2027-03-03, 2027-03-04 et 2027-03-05"], ["off February 14 to 28, 2028", "off 2028-02-14 to 2028-02-28"], ["14-28 février 2028", "2028-02-14"], ["à Noël", "le 2026-12-25"], ["the third floor", "the 3rd floor"], ["2026/12/29", "2026-12-29"], ["set a timer for 30 minutes", "30 min"],
    ["Hier on a livré", "livré le 2026-11-30"], ["lundi prochain", "2026-12-07"], ["on vient de livrer", "livré le 2026-12-01"]] as const) assert.equal(invented(text, [source], near), undefined, `${source} → ${text}`);
  for (const [source, text] of [["Le timeout est de 5m", "Le timeout est de 5 minutes"], ["Préavis de 14j", "Le préavis est de 2 semaines"], ["Sprint de 2w", "Le sprint dure 14 jours"], ["Rétention de 7d", "Rétention de 7 jours"], ["Limite mémoire 512M", "Limite mémoire de 512 Mo"], ["heap of 4g", "heap of 4 GB"], ["tous les 15 jours", "toutes les deux semaines"], ["une semaine", "7 jours"],
    ["remise de 10 % en moins", "remise de 10 %"], ["il fait moins 5 degrés", "il fait -5 °C"], ["12'500 CHF", "12 500 CHF"], ["Nestor et Iris", "les deux bots"], ["un serveur web et un serveur de fichiers", "deux serveurs"], ["180 lbs", "180 lb"], ["Le train de 100 km/h", "100 kmh"], ["un serveur neuf", "le serveur est neuf"],
    ["Écris à jean.dupont@acme.fr", "Son adresse est jean.dupont@acme.fr."],
    ["Mon fils et ma fille vont à l'école", "deux enfants, un fils et une fille"], ["We support postgres and mysql", "two databases: postgres and mysql"], ["Le bureau est à Lyon, l'usine à Lille", "deux sites, Lyon et Lille"], ["Recette :\n-500 g de farine\n-250 ml de lait", "500 g de farine et 250 ml de lait"],
    ["Réessaie sur les codes 502,503,504", "Les codes 502, 503 et 504"], ["Voir les tickets 120 125", "tickets 120 et 125"], ["lodash 4.17.21", "lodash@4.17.21"], ["Le CA évolue de -10 %", "Le CA a diminué de 10 %"], ["Traffic changed by -20%", "Traffic declined by 20%"], ["3 heures sur trois cartes GPU", "3 GPU pendant 3 heures"], ["J'ai un chat. J'ai un autre chat.", "deux chats"], ["-500 g de farine\n-10 g de sel", "500 g de farine et 10 g de sel"]] as const) assert.equal(invented(text, [source], near), undefined, `${source} → ${text}`);
});

test("une valeur changée est refusée", () => {
  for (const [source, text] of [["le 12 avril 2027", "le 2027-03-12"], ["le 12 mars", "le 12 avril"], ["port 8080", "port 2027"], ["port 8080", "port 80"], ["10.0.0.4", "10.0.0.5"], ["Python 3.10", "Python 3.1"], ["5,5 %", "5,6 %"], ["1 500 euros", "15 000 euros"],
    ["v24.12.0", "v24.12.1"], ["à 14h30", "à 15h30"], ["deux serveurs", "4 serveurs"], ["gpt-6.1-terra", "gpt-6.3-terra"], ["sortie en mars 2027", "sortie le 2027-03-12"], ["rien", "le 2024-01-01"], ["12 serveurs", "le 12 mars 2027"], ["$1,500", "$1,600"],
    ["Mets la doc dans le dossier projet", "livraison le 2027-08-19"], ["I moved the file since you asked", "release on 2027-10-02"], ["J'y pense depuis longtemps", "décidé le 2026-05-17"], ["On se voit demain", "le 2027-03-19"], ["mardi prochain", "le 2026-12-09"],
    ["dans deux jours", "le 2027-06-01"], ["l'année prochaine", "le 2027-08-19"], ["semaine prochaine", "le 2027-01-20"], ["5 M€", "5 €"], ["500 k€", "500 €"], ["5 M€", "5 k€"], ["quatre-vingt-dix personnes", "20 personnes"], ["dix-sept serveurs", "10 serveurs"],
    ["dix serveurs", "vingt serveurs"], ["250 000 €", "250 €"], ["1 500 euros", "500 euros"], ["$12,500", "$500"], ["3 To", "3 Go"], ["80 kg", "80 g"], ["100 Mbps", "100 Gbps"], ["3 000 CHF", "3 000 €"], ["EUR 500", "USD 500"],
    ["marge de -10 %", "marge de 10 %"], ["il fait 5 °C", "il fait -5 °C"], ["une vingtaine de clients", "30 clients"], ["trois mois", "trois ans"], ["two weeks", "two years"], ["cinq minutes", "neuf minutes"], ["Il a des enfants", "Il a trois enfants"], ["Il a de l'expérience", "Il a deux ans d'expérience"], ["porte 12A", "porte 12B"], ["100M users", "100 thousand users"], ["du 14 au 28 février", "le 2027-02-15"], ["du 14 au 28 février", "le 2027-03-14"], ["14 personnes, puis 28 en février", "le 2027-02-14"], ["trois mille euros", "1000 euros"], ["30 min", "30 h"], ["80 %", "80 €"], ["2 Go", "2 Mo"], ["des millions d'euros", "1000000 €"]] as const)
    assert.ok(invented(text, [source], near), `${source} → ${text}`);
  for (const [source, text] of [["5 millions d'euros", "5 millions de dollars"], ["La marge est de -10 %, au moins c'est clair", "La marge est de 10 %"], ["Le solde est de -500 euros", "Le solde est de 500 euros"], ["The balance is -$500", "The balance is $500"], ["Il fait -5 °C sous l'abri", "Il fait 5 °C"],
    ["L'équipe compte cinq personnes", "L'équipe compte neuf personnes"], ["Il a des enfants", "Il a deux enfants"], ["J'ai un chat", "Il a deux chats"], ["Il fait 200 °C", "Il fait 200 °F"], ["Il pèse 180 lbs", "Il pèse 180 kg"], ["Dose de 5 ml", "Dose de 5 l"], ["Dose de 5 µg", "Dose de 5 mg"], ["60 mph", "60 km/h"],
    ["Le loyer est de 800 SEK", "Le loyer est de 800 €"], ["900 dirhams", "900 euros"], ["Sales numbers: 250,000 this year", "Sales reached 250 this year"], ["Code 150 000", "Code 150"], ["jean.dupont@acme.fr", "jean.durand@acme.fr"], ["user@example.com", "admin@example.com"], ["une vingtaine d'euros", "20 $"], ["un délai de 14 jours", "un délai de 15 jours"], ["un délai de 15 jours", "un délai de 14 jours"],
    ["Le solde est de -500 €", "Le solde est de 500 €"], ["100 SEK", "100 NOK"], ["Le CA évolue de +10 %", "-10 % de CA"], ["-5 °C ce matin au jardin", "Il fait 5 °C au jardin"]] as const)
    assert.ok(invented(text, [source], near), `${source} → ${text}`);
  assert.ok(invented("un délai de 15 jours", ["un délai de 14 jours", "un appel avec Lucie"], near), "une source n'en change pas une autre");
});

test("une réunion de souvenirs garde chaque valeur, une seule fois", () => {
  for (const [a, b, text] of [["La TVA est de 5,5 %", "TVA : 5,5 %", "La TVA vaut 5,5 %"], ["Sortie le 12 mars", "Sortie le 2027-03-12", "Sortie le 2027-03-12"], ["Sortie le 12/03/2027", "Sortie le 2027-03-12", "Sortie le 12 mars 2027"], ["Node v24", "Node 24", "Node 24"],
    ["Set 3 replicas", "3 replicas", "3 replicas"], ["Réunion à 14h30", "Réunion à 14:30", "Réunion à 14:30"]] as const) assert.equal(lost(text, [a, b]), undefined, text);
  for (const [source, text] of [["le 2027-03-12", "le 12 mars"], ["port 8080", "le port"], ["à 14h30", "à 14h"], ["Le 12 mars", "en mars"], ["$1,500", "$1.5"], ["8080 et 80", "8080"]] as const) assert.ok(lost(text, [source]), `${source} → ${text}`);
});
