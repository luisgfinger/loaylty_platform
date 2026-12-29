-- Separar a data da venda da data real do registro.
-- Para vendas anteriores, as duas datas eram a mesma informação.
ALTER TABLE `Purchase` ADD COLUMN `registeredAt` DATETIME(3) NULL;

UPDATE `Purchase` SET `registeredAt` = `purchaseDate`;

ALTER TABLE `Purchase`
  MODIFY COLUMN `registeredAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3);
