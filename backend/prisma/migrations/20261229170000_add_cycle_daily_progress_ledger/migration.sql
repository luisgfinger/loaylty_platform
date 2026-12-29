-- Mantém o progresso já concedido; o backend inicializa os dias legados sem creditar novamente.
-- Amplia a precisão pois um ciclo de 30 dias pode passar de 99,99 pontos.
ALTER TABLE `CustomerCycle`
  ADD COLUMN `dailyProgressLedger` JSON NULL,
  MODIFY COLUMN `progressEarned` DECIMAL(10, 2) NULL;
