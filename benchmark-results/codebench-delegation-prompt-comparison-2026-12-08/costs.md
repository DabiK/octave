# Coût API public normalisé — DeepSeek

Tarifs directs vérifiés le8décembre2026 : `deepseek-flash`, version annoncée DeepSeek-V4.1-Flash-1017. USD par1M : frais0,15/cachelu0,003/sortie0,60 en off-peak ; peak0,30/0,006/1,20. Peak : lun–ven01–04et06–10UTC hors jours fériés chinois. [Source primaire DeepSeek](https://api-docs.deepseek.com/quick_start/pricing/).

Ces tarifs sont appliqués aux compteurs observés via Go comme **scénarios équivalents API directe**, à cache/routage/tokenisation supposés fixes pour comparer les lots. Go utilise un abonnement et une allowance ; cela ne reconstitue pas sa facture. Aucun compte privé de facturation n’a été consulté. [Source primaire Go](https://opencode.ai/docs/console/go/). Les coûts natifs catalogue restent dans les originaux et dans costs.json.

`C=(frais×tarif_frais+cache_lu×tarif_cache+sortie_raisonnement_inclus×tarif_sortie)/1e6`. Codex : frais=input−cacheRead, car input inclut déjà le cache. OpenCode : sortie facturable=output+reasoning, car compteurs séparés. Pi/Codex : reasoning est déjà inclus dans output. Aucun double comptage.

## Par essai et rôle : coûts off-peak détaillés, scénario peak séparé

| Cohorte / essai / rôle | Tokens frais / cache / sortie incl.raisonnement | Frais USD | Cache USD | Sortie USD | Total off-peak USD | Total peak USD |
|---|---|---:|---:|---:|---:|---:|
| baseline-preflight/1/main | 24586/165504/10808 | 0.003687900 | 0.000496512 | 0.006484800 | 0.010669212 | 0.021338424 |
| baseline-preflight/1/child:1 | 41167/545664/22253 | 0.006175050 | 0.001636992 | 0.013351800 | 0.021163842 | 0.042327684 |
| baseline-repeats/1/main | 16994/85120/5926 | 0.002549100 | 0.000255360 | 0.003555600 | 0.006360060 | 0.012720120 |
| baseline-repeats/1/child:1 | 66070/1480064/38758 | 0.009910500 | 0.004440192 | 0.023254800 | 0.037605492 | 0.075210984 |
| baseline-repeats/2/main | 24184/222080/12218 | 0.003627600 | 0.000666240 | 0.007330800 | 0.011624640 | 0.023249280 |
| baseline-repeats/2/child:1 | 34001/323712/16640 | 0.005100150 | 0.000971136 | 0.009984000 | 0.016055286 | 0.032110572 |
| baseline-repeats/3/main | 14537/56704/5205 | 0.002180550 | 0.000170112 | 0.003123000 | 0.005473662 | 0.010947324 |
| baseline-repeats/3/child:1 | 34834/519168/16973 | 0.005225100 | 0.001557504 | 0.010183800 | 0.016966404 | 0.033932808 |
| new-preflight/1/main | 19785/85632/9279 | 0.002967750 | 0.000256896 | 0.005567400 | 0.008792046 | 0.017584092 |
| new-preflight/1/child:1 | 49576/950144/25816 | 0.007436400 | 0.002850432 | 0.015489600 | 0.025776432 | 0.051552864 |
| new-repeats/1/main | 46675/706432/24911 | 0.007001250 | 0.002119296 | 0.014946600 | 0.024067146 | 0.048134292 |
| new-repeats/2/main | 51337/679680/28433 | 0.007700550 | 0.002039040 | 0.017059800 | 0.026799390 | 0.053598780 |
| new-repeats/3/main | 26423/294016/12213 | 0.003963450 | 0.000882048 | 0.007327800 | 0.012173298 | 0.024346596 |
| new-repeats/3/child:1 | 39741/780032/19314 | 0.005961150 | 0.002340096 | 0.011588400 | 0.019889646 | 0.039779292 |
| codex-archived-repeats/1/main-observed | 37384/405248/9959 | 0.005607600 | 0.001215744 | 0.005975400 | 0.012798744 | 0.025597488 |
| codex-archived-repeats/2/main-observed | 30732/182656/9633 | 0.004609800 | 0.000547968 | 0.005779800 | 0.010937568 | 0.021875136 |
| codex-archived-repeats/3/main-observed | 27682/198016/10022 | 0.004152300 | 0.000594048 | 0.006013200 | 0.010759548 | 0.021519096 |
| opencode-archived-repeats/1/main-observed | 26881/289408/6499 | 0.004032150 | 0.000868224 | 0.003899400 | 0.008799774 | 0.017599548 |
| opencode-archived-repeats/2/main-observed | 64285/630400/34024 | 0.009642750 | 0.001891200 | 0.020414400 | 0.031948350 | 0.063896700 |
| opencode-archived-repeats/3/main-observed | 37229/323456/11019 | 0.005584350 | 0.000970368 | 0.006611400 | 0.013166118 | 0.026332236 |

Tous les composants peak sont doublés, et sont détaillés aussi dans le JSON. Les chiffres externes portent sur le principal observé ; leur couverture ne possède pas la garantie LocalTrace.

## Total par tâche et qualité

| Cohorte / essai | Qualité | Total off-peak USD | Total peak USD | Catalogue natif USD (original) | Régime horaire étayé |
|---|---|---:|---:|---:|---|
| baseline-preflight/1 | resolved (16/16) | 0.031833054 | 0.063666108 | 0.03183305399999999 | offPeak |
| baseline-repeats/1 | resolved (16/16) | 0.043965552 | 0.087931104 | 0.043965552 | offPeak |
| baseline-repeats/2 | resolved (16/16) | 0.027679926 | 0.055359852 | 0.027679926 | offPeak |
| baseline-repeats/3 | resolved (16/16) | 0.022440066 | 0.044880132 | 0.022440065999999995 | offPeak |
| new-preflight/1 | resolved (16/16) | 0.034568478 | 0.069136956 | 0.034568478 | offPeak |
| new-repeats/1 | resolved (16/16) | 0.024067146 | 0.048134292 | 0.024067146 | offPeak |
| new-repeats/2 | resolved (16/16) | 0.026799390 | 0.053598780 | 0.02679939 | offPeak |
| new-repeats/3 | resolved (16/16) | 0.032062944 | 0.064125888 | 0.032062943999999996 | offPeak |
| codex-archived-repeats/1 | resolved (16/16) | 0.012798744 | 0.025597488 | None | inconnu |
| codex-archived-repeats/2 | resolved (16/16) | 0.010937568 | 0.021875136 | None | inconnu |
| codex-archived-repeats/3 | resolved (16/16) | 0.010759548 | 0.021519096 | None | inconnu |
| opencode-archived-repeats/1 | resolved (16/16) | 0.008799774 | 0.017599548 | 0.008799774000000002 | offPeak |
| opencode-archived-repeats/2 | resolved (16/16) | 0.031948350 | 0.063896700 | 0.03194835 | offPeak |
| opencode-archived-repeats/3 | resolved (16/16) | 0.013166118 | 0.026332236 | 0.013166118 | offPeak |

## Médiane des coûts par essai et sommes observées

| Cohorte | Résolus / essais | Off-peak : médiane [min–max], n | Somme off-peak USD | Peak : médiane [min–max], n | Somme peak USD | Off-peak USD / tâche résolue |
|---|---:|---|---:|---|---:|---:|
| baseline-preflight | 1/1 | 0.031833054 [0.031833054–0.031833054], n=1 | 0.031833054 (n=1; borne connue=0.031833054) | 0.063666108 [0.063666108–0.063666108], n=1 | 0.063666108 (n=1) | 0.031833054 |
| baseline-repeats | 3/3 | 0.027679926 [0.022440066–0.043965552], n=3 | 0.094085544 (n=3; borne connue=0.094085544) | 0.055359852 [0.044880132–0.087931104], n=3 | 0.188171088 (n=3) | 0.031361848 |
| new-preflight | 1/1 | 0.034568478 [0.034568478–0.034568478], n=1 | 0.034568478 (n=1; borne connue=0.034568478) | 0.069136956 [0.069136956–0.069136956], n=1 | 0.069136956 (n=1) | 0.034568478 |
| new-repeats | 3/3 | 0.026799390 [0.024067146–0.032062944], n=3 | 0.082929480 (n=3; borne connue=0.082929480) | 0.053598780 [0.048134292–0.064125888], n=3 | 0.165858960 (n=3) | 0.027643160 |
| codex-archived-repeats | 3/3 | 0.010937568 [0.010759548–0.012798744], n=3 | 0.034495860 (n=3; borne connue=0.034495860) | 0.021875136 [0.021519096–0.025597488], n=3 | 0.068991720 (n=3) | 0.011498620 |
| opencode-archived-repeats | 3/3 | 0.013166118 [0.008799774–0.031948350], n=3 | 0.053914242 (n=3; borne connue=0.053914242) | 0.026332236 [0.017599548–0.063896700], n=3 | 0.107828484 (n=3) | 0.017971414 |

Les médianes proviennent des coûts individuels calculés, jamais de la somme des médianes de tokens. Le coût par tâche résolue est la somme des essais observés divisée par le nombre de tâches résolues ; les échecs restent dans la dépense. Les sommes de lots incomplets n’ont pas de pourcentage de variation3contre3.

Comparaison HOME/bash → nouveau, offPeak : n=3 contre n=3, delta de somme3contre3=-0.011156064USD, variation=-11.85736248705752288576872128%.

Comparaison HOME/bash → nouveau, peak : n=3 contre n=3, delta de somme3contre3=-0.022312128USD, variation=-11.85736248705752288576872128%.

## Horaires et limites

Les timestamps des messages assistant locaux sont conservés par appel dans costs.json. Un régime n’est attribué que si tous ces horodatages permettent de trancher ; ils ne prouvent pas le moment de facturation fournisseur. OpenCode possède des fenêtres d’événements clients hors peak, conservées avec les lignes malformées ; le scénario off-peak est compatible avec ces timestamps valides. Codex ne dispose pas de timestamp exploitable et reste sans attribution horaire. Les scénarios off-peak et peak restent disponibles indépendamment de cette attribution. Facture réelle : **inconnue**. Les compteurs incomplets restent des bornes basses ou inconnus, jamais des zéros imputés. Une borne connue inclut les appels mesurés ; le total complet reste inconnu et ne participe pas aux médianes de coûts complets.

[Manifestes et sources datées](../../.harness-state/codebench-delegation-prompt-2026-12-08/public-pricing-sources.json) · [Calculs et vérification](costs.json).
