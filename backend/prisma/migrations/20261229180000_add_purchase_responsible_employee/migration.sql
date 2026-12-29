-- O responsável pelas vendas anteriores era o próprio funcionário que as registrou.
ALTER TABLE `Purchase`
  ADD COLUMN `ResponsibleEmployee_idCompanyEmployee` INTEGER UNSIGNED NULL;

UPDATE `Purchase`
SET `ResponsibleEmployee_idCompanyEmployee` = `RegisteredByEmployee_idCompanyEmployee`;

CREATE INDEX `Purchase_ResponsibleEmployee_idCompanyEmployee_idx`
  ON `Purchase`(`ResponsibleEmployee_idCompanyEmployee`);

ALTER TABLE `Purchase`
  ADD CONSTRAINT `Purchase_ResponsibleEmployee_idCompanyEmployee_fkey`
  FOREIGN KEY (`ResponsibleEmployee_idCompanyEmployee`) REFERENCES `CompanyEmployee`(`idCompanyEmployee`)
  ON DELETE SET NULL ON UPDATE CASCADE;
