/** PD-20: restauração morta em cada operação, com banco anterior. Arquivo próprio: roda em paralelo com o outro caso. */

import { killEverywhere } from "./restoreKillPoints.ts";

killEverywhere(true);
