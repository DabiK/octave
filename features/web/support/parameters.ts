// Types de paramètres partagés par toutes les étapes. Un texte cité s'écrit entre guillemets français : « … ».
import { defineParameterType } from "@cucumber/cucumber";

defineParameterType({ name: "texte", regexp: /« ([^»]*) »/, transformer: (text: string) => text });

// Un nombre de jetons écrit à la française, avec des espaces entre les milliers : « 117 900 ».
defineParameterType({ name: "jetons", regexp: /\d{1,3}(?: \d{3})+|\d+/, transformer: (text: string) => Number(text.replace(/ /g, "")) });
