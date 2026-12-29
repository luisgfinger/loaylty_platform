import type {
  FastifyBaseLogger,
} from "fastify";

import {
  processDailyProgress,
  processExpiredCycles,
} from "./cycle.service.js";

import {
  processExpiredCustomerRewards,
} from "../rewards/customer-reward.service.js";


const ONE_HOUR =
  60 * 60 * 1000;


export function startCycleScheduler(
  logger: FastifyBaseLogger
) {
  async function run() {
    try {
      // Primeiro processa o progresso dos dias
      // que já terminaram.
      await processDailyProgress();

      // Depois fecha ciclos vencidos.
      await processExpiredCycles();

      // Por fim expira recompensas e devolve
      // ao fundo os valores que estavam reservados.
      await processExpiredCustomerRewards();

      logger.info(
        "Processamento de fidelidade concluído"
      );
    } catch (error) {
      logger.error(
        error,
        "Erro ao processar fidelidade"
      );
    }
  }


  // Executa imediatamente
  // quando o backend inicia.
  void run();


  // Depois verifica de hora em hora.
  // O controle diário é idempotente: rodar várias vezes
  // não soma novamente o progresso já creditado.
  const timer =
    setInterval(
      () => {
        void run();
      },

      ONE_HOUR
    );


  timer.unref();
}
