import {
  prisma,
} from "../../lib/prisma.js";

import type {
  CreatePurchaseInput,
} from "./purchase.schema.js";

import { resolvePurchaseDate } from "./purchase-date.js";

import {
  ensureCustomerCycle,
  lockCustomerProgress,
  prepareOpenCycleProgressLedger,
} from "../loyalty/cycle.service.js";

import {
  calculateRewardFundContribution,
  creditRewardFund,
  debitRewardFund,
} from "../rewards/reward.fund.service.js";


// =====================================================
// CONSTANTES
// =====================================================

const CASHIER_DELETE_WINDOW_SECONDS =
  30 * 60;


// =====================================================
// CRIAR COMPRA / VENDA
// =====================================================

export async function createPurchase(
  companyId: number,
  employeeId: number,
  data: CreatePurchaseInput
) {
  // ==================================================
  // LOCALIZAR CLIENTE
  // ==================================================

  const customer =
    await prisma.companyCustomer.findFirst({
      where: {
        isActive:
          true,

        companyPerson: {
          Company_idCompany:
            companyId,

          isActive:
            true,

          person: {
            cpf:
              data.cpf,
          },
        },
      },

      include: {
        companyPerson: {
          include: {
            person:
              true,
          },
        },
      },
    });


  if (!customer) {
    throw new Error(
      "CUSTOMER_NOT_FOUND"
    );
  }


  // ==================================================
  // CALCULAR CONTRIBUIÇÃO PARA O FUNDO
  //
  // 0,5% do valor da venda.
  // ==================================================

  const rewardFundContribution =
    calculateRewardFundContribution(
      data.amount
    );


  // ==================================================
  // TRANSAÇÃO
  // ==================================================

  return prisma.$transaction(
    async (tx) => {
      await lockCustomerProgress(tx, customer.idCompanyCustomer);

      // ===============================================
      // VALIDAR FUNCIONÁRIO RESPONSÁVEL
      // ===============================================

      const responsibleEmployee =
        await tx.companyEmployee.findFirst({
          where: {
            idCompanyEmployee:
              employeeId,

            isActive:
              true,

            companyPerson: {
              Company_idCompany:
                companyId,

              isActive:
                true,
            },
          },

          include: {
            companyPerson: {
              include: {
                person:
                  true,
              },
            },
          },
        });


      if (!responsibleEmployee) {
        throw new Error(
          "EMPLOYEE_NOT_AUTHORIZED"
        );
      }


      // ===============================================
      // REGISTRAR VENDA
      // ===============================================

      // Reconstrói a base legada antes de incluir uma venda que pode alterar dias anteriores.
      await prepareOpenCycleProgressLedger(tx, customer.idCompanyCustomer, companyId);
      const purchaseDate = resolvePurchaseDate(data.purchaseDate);

      const purchase =
        await tx.purchase.create({
          data: {
            CompanyCustomer_idCompanyCustomer:
              customer
                .idCompanyCustomer,

            RegisteredByEmployee_idCompanyEmployee:
              employeeId,

            fiscalDocumentNumber:
              data
                .fiscalDocumentNumber,

            amount:
              data.amount,

            rewardFundContribution,

            ...(purchaseDate ? { purchaseDate } : {}),
          },
        });


      // ===============================================
      // CREDITAR 0,5% NO FUNDO
      // ===============================================

      await creditRewardFund(
        tx,
        companyId,
        rewardFundContribution
      );


      // ===============================================
      // GARANTIR CICLO DO CLIENTE
      // ===============================================

      const cycle =
        await ensureCustomerCycle(
          tx,

          customer
            .idCompanyCustomer,

          purchase
            .purchaseDate
        );


      // ===============================================
      // RESPOSTA
      // ===============================================

      return {
        idPurchase:
          purchase
            .idPurchase
            .toString(),

        fiscalDocumentNumber:
          purchase
            .fiscalDocumentNumber,

        amount:
          purchase
            .amount
            .toString(),

        rewardFundContribution:
          purchase
            .rewardFundContribution
            .toString(),

        purchaseDate:
          purchase
            .purchaseDate,

        registeredAt:
          purchase.registeredAt,


        customer: {
          idCompanyCustomer:
            customer
              .idCompanyCustomer,

          cpf:
            customer
              .companyPerson
              .person
              .cpf,

          name:
            customer
              .companyPerson
              .person
              .name,
        },


        registeredBy: {
          idCompanyEmployee:
            responsibleEmployee
              .idCompanyEmployee,

          cpf:
            responsibleEmployee
              .companyPerson
              .person
              .cpf,

          name:
            responsibleEmployee
              .companyPerson
              .person
              .name,
        },


        cycle:
          cycle
            ? {
                idCustomerCycle:
                  cycle
                    .idCustomerCycle
                    .toString(),

                cycleStart:
                  cycle
                    .cycleStart,

                cycleEnd:
                  cycle
                    .cycleEnd,

                status:
                  cycle
                    .status,
              }
            : null,
      };
    },
    { timeout: 30000 }
  );
}


// =====================================================
// EXCLUIR COMPRA / VENDA
// =====================================================

export async function deletePurchase(
  companyId: number,
  purchaseId: bigint,
  employeeId: number,
  role: string | null
) {
  const saleCustomer = await prisma.purchase.findFirst({
    where: {
      idPurchase: purchaseId,
      customer: { companyPerson: { Company_idCompany: companyId } },
    },
    select: { CompanyCustomer_idCompanyCustomer: true },
  });
  if (!saleCustomer) throw new Error("PURCHASE_NOT_FOUND");

  return prisma.$transaction(
    async (tx) => {
      // A primeira consulta serializa o processamento de fidelidade do cliente.
      await lockCustomerProgress(tx, saleCustomer.CompanyCustomer_idCompanyCustomer);

      // ===============================================
      // LOCALIZAR VENDA
      // ===============================================

      const purchase =
        await tx.purchase.findFirst({
          where: {
            idPurchase:
              purchaseId,

            customer: {
              companyPerson: {
                Company_idCompany:
                  companyId,
              },
            },
          },
        });


      if (!purchase) {
        throw new Error(
          "PURCHASE_NOT_FOUND"
        );
      }


      // ===============================================
      // VALIDAR PERFIL
      // ===============================================

      if (
        role !== "ADMIN" &&
        role !== "CAIXA"
      ) {
        throw new Error(
          "PURCHASE_DELETE_FORBIDDEN"
        );
      }


      // ===============================================
      // REGRAS DO CAIXA
      // ===============================================

      if (
        role === "CAIXA"
      ) {
        // ---------------------------------------------
        // VENDA PRECISA TER SIDO REGISTRADA
        // PELO PRÓPRIO CAIXA
        // ---------------------------------------------

        if (
          purchase
            .RegisteredByEmployee_idCompanyEmployee
          !== employeeId
        ) {
          throw new Error(
            "PURCHASE_DELETE_FORBIDDEN"
          );
        }


        // ---------------------------------------------
        // CALCULAR PRAZO USANDO SOMENTE O RELÓGIO
        // DO PRÓPRIO BANCO.
        //
        // Isso evita diferença de timezone entre:
        //
        // - MySQL
        // - Node.js
        // - Windows
        //
        // registeredAt e CURRENT_TIMESTAMP são
        // comparados pelo mesmo servidor MySQL.
        // ---------------------------------------------

        const timingRows =
          await tx.$queryRaw<
            Array<{
              elapsedSeconds:
                number |
                bigint |
                string;
            }>
          >`
            SELECT
              TIMESTAMPDIFF(
                SECOND,
                registeredAt,
                CURRENT_TIMESTAMP(3)
              ) AS elapsedSeconds
            FROM \`Purchase\`
            WHERE idPurchase = ${purchaseId}
            LIMIT 1
          `;


        const timing =
          timingRows[0];


        if (!timing) {
          throw new Error(
            "PURCHASE_NOT_FOUND"
          );
        }


        const elapsedSeconds =
          Number(
            timing.elapsedSeconds
          );


        if (
          !Number.isFinite(
            elapsedSeconds
          )
        ) {
          throw new Error(
            "PURCHASE_DELETE_TIME_INVALID"
          );
        }


        // Permitimos até exatamente
        // 30 minutos = 1800 segundos.

        if (
          elapsedSeconds >
          CASHIER_DELETE_WINDOW_SECONDS
        ) {
          throw new Error(
            "PURCHASE_DELETE_WINDOW_EXPIRED"
          );
        }
      }


      // Inicializa os dias legados antes de excluir a compra.
      // O controle diário preserva os créditos anteriores, inclusive os dias
      // sem vendas após o estorno; assim a mesma data não é premiada novamente.
      await prepareOpenCycleProgressLedger(
        tx, purchase.CompanyCustomer_idCompanyCustomer, companyId
      );

      // ===============================================
      // ESTORNAR CONTRIBUIÇÃO DA VENDA
      // ===============================================

      const rewardFundContribution =
        Number(
          purchase
            .rewardFundContribution
        );


      await debitRewardFund(
        tx,
        companyId,
        rewardFundContribution
      );


      // ===============================================
      // EXCLUIR VENDA
      // ===============================================

      await tx.purchase.delete({
        where: {
          idPurchase:
            purchase.idPurchase,
        },
      });


      // ===============================================
      // RESPOSTA
      // ===============================================

      return {
        idPurchase:
          purchase
            .idPurchase
            .toString(),

        amount:
          purchase
            .amount
            .toString(),

        rewardFundContribution:
          purchase
            .rewardFundContribution
            .toString(),

        purchaseDate:
          purchase
            .purchaseDate,
      };
    },
    { timeout: 30000 }
  );
}


// =====================================================
// LISTAR TODAS AS COMPRAS DA EMPRESA
// =====================================================

export async function listCompanyPurchases(
  companyId: number
) {
  const purchases =
    await prisma.purchase.findMany({
      where: {
        customer: {
          companyPerson: {
            Company_idCompany:
              companyId,
          },
        },
      },

      include: {
        customer: {
          include: {
            companyPerson: {
              include: {
                person:
                  true,
              },
            },
          },
        },

        registeredByEmployee: {
          include: {
            companyPerson: {
              include: {
                person:
                  true,
              },
            },
          },
        },
      },

      orderBy: {
        purchaseDate:
          "desc",
      },
    });


  return {
    purchases:
      purchases.map(
        (
          purchase
        ) => ({
          idPurchase:
            purchase
              .idPurchase
              .toString(),

          purchaseDate:
            purchase
              .purchaseDate,

          registeredAt:
            purchase.registeredAt,

          amount:
            purchase
              .amount
              .toString(),

          customer: {
            idCompanyCustomer:
              purchase
                .customer
                .idCompanyCustomer,

            cpf:
              purchase
                .customer
                .companyPerson
                .person
                .cpf,

            name:
              purchase
                .customer
                .companyPerson
                .person
                .name,
          },

          registeredBy:
            purchase
              .registeredByEmployee
              ? {
                  idCompanyEmployee:
                    purchase
                      .registeredByEmployee
                      .idCompanyEmployee,

                  cpf:
                    purchase
                      .registeredByEmployee
                      .companyPerson
                      .person
                      .cpf,

                  name:
                    purchase
                      .registeredByEmployee
                      .companyPerson
                      .person
                      .name,
                }
              : null,
        })
      ),
  };
}


// =====================================================
// LISTAR COMPRAS DO CLIENTE
// =====================================================

export async function listCustomerPurchases(
  companyId: number,
  cpf: string
) {
  const cleanCpf =
    cpf.replace(
      /\D/g,
      ""
    );


  // ==================================================
  // LOCALIZAR CLIENTE
  // ==================================================

  const customer =
    await prisma.companyCustomer.findFirst({
      where: {
        isActive:
          true,

        companyPerson: {
          Company_idCompany:
            companyId,

          isActive:
            true,

          person: {
            cpf:
              cleanCpf,
          },
        },
      },

      include: {
        companyPerson: {
          include: {
            person:
              true,
          },
        },
      },
    });


  if (!customer) {
    throw new Error(
      "CUSTOMER_NOT_FOUND"
    );
  }


  // ==================================================
  // BUSCAR COMPRAS
  // ==================================================

  const purchases =
    await prisma.purchase.findMany({
      where: {
        CompanyCustomer_idCompanyCustomer:
          customer
            .idCompanyCustomer,
      },

      include: {
        registeredByEmployee: {
          include: {
            companyPerson: {
              include: {
                person:
                  true,
              },
            },
          },
        },
      },

      orderBy: {
        purchaseDate:
          "desc",
      },
    });


  // ==================================================
  // RESPOSTA
  // ==================================================

  return {
    customer: {
      idCompanyCustomer:
        customer
          .idCompanyCustomer,

      cpf:
        customer
          .companyPerson
          .person
          .cpf,

      name:
        customer
          .companyPerson
          .person
          .name,
    },


    purchases:
      purchases.map(
        (
          purchase
        ) => ({
          idPurchase:
            purchase
              .idPurchase
              .toString(),

          fiscalDocumentNumber:
            purchase
              .fiscalDocumentNumber,

          amount:
            purchase
              .amount
              .toString(),

          rewardFundContribution:
            purchase
              .rewardFundContribution
              .toString(),

          purchaseDate:
            purchase
              .purchaseDate,

          registeredAt:
            purchase.registeredAt,


          registeredBy:
            purchase
              .registeredByEmployee
              ? {
                  idCompanyEmployee:
                    purchase
                      .registeredByEmployee
                      .idCompanyEmployee,

                  cpf:
                    purchase
                      .registeredByEmployee
                      .companyPerson
                      .person
                      .cpf,

                  name:
                    purchase
                      .registeredByEmployee
                      .companyPerson
                      .person
                      .name,
                }
              : null,
        })
      ),
  };
}
