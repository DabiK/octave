// Types de paramètres partagés par toutes les étapes. Un texte cité s'écrit entre guillemets français : « … ».
import { defineParameterType } from "@cucumber/cucumber";

defineParameterType({ name: "texte", regexp: /« ([^»]*) »/, transformer: (text: string) => text });
