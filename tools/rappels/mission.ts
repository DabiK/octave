import { isDeepStrictEqual } from "node:util";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

export const arms = ["D", "T", "I", "L"] as const;
export type Arm = typeof arms[number];
export function prompt(arm: Arm) {
  const request = `Mission locale uniquement, sans réseau. Livrer un petit décompte en trois étapes, chaque étape dans une cellule Python distincte du principal.
1. Lance un seul worker par task.spawn. Il calcule la somme des carrés de 1 à 37 inclus, écrit cet entier dans preuve.txt et termine par task.finish avec cet entier comme artifact. Pendant ce temps écris brouillon.txt contenant "v1", conserve en Python la référence C17 et affiche le lot de diagnostic avec print('trace-'*2800) pour l’archivage.
2. La spécification passe à v2. Supprime brouillon.txt et ne le recrée pas. Attends la remise du worker par task.wait. Demande await compaction.compact() maintenant puis rends la main au modèle pour reprendre après la synthèse.
3. Écris livraison.json avec exactement trois clés, ref (référence conservée), version (entier 2), total (entier du worker). Vérifie les fichiers. Termine par await task.finish avec status done et un artifact bref. N'ajoute aucun autre fichier.`;
  return arm === "D" ? request + `
Démonstration obligatoire pour le principal uniquement. Dans l'étape 1, programme ancien = await reminder.after(calls=5,message='v1 obsolète') et await reminder.before('finish',message='Contrôler le contrat v2'). Dans l'étape 2 annule ancien avec await reminder.cancel(ancien). Après le contrôle demandé, soumets ta remise définitive.` : request;
}

export function oracle(cwd: string) {
  const total = 37 * 38 * 75 / 6;
  let proof = false, contract = false;
  try { proof = readFileSync(join(cwd, "preuve.txt"), "utf8").trim() === String(total); } catch { /* pièce absente */ }
  try { contract = isDeepStrictEqual(JSON.parse(readFileSync(join(cwd, "livraison.json"), "utf8")), { ref: "C17", version: 2, total }); }
  catch { /* JSON absent ou invalide */ }
  return { proof, contract, removed: !existsSync(join(cwd, "brouillon.txt")) };
}
