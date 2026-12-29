import type {
  Prisma,
} from "../../generated/prisma/client.js";

import { prisma } from "../../lib/prisma.js";

import {
  calculateFrequencyLevel,
  calculateMedian,
  calculateRegularity,
  calculateValueLevel,
  type FrequencyLevelType,
  type ValueLevelType,
} from "./loyalty.engine.js";

import {
  createPendingCustomerRewardsForProgress,
} from "../rewards/customer-reward.service.js";

import {
  groupPurchaseDays,
  readDailyProgressLedger,
  reconcileDailyProgress,
  seedLegacyProgressDays,
  type PurchaseDay,
} from "./cycle-progress.js";


// =====================================================
// TIPOS
// =====================================================

type CustomerCycleRecord =
  Prisma.CustomerCycleGetPayload<{}>;

type CompanyMedianResult = {
  median: number | null;
  sampleSize: number;
};


// =====================================================
// FUNÇÕES DE DATA
// =====================================================

/**
 * Retorna o início do dia.
 *
 * Exemplo:
 * 09/09/2026 15:32
 *
 * vira:
 * 09/09/2026 00:00
 */
function startOfDay(
  date: Date
): Date {
  const result = new Date(date);

  result.setHours(
    0,
    0,
    0,
    0
  );

  return result;
}


/**
 * Adiciona determinada quantidade
 * de dias a uma data.
 */
function addDays(
  date: Date,
  days: number
): Date {
  const result = new Date(date);

  result.setDate(
    result.getDate() + days
  );

  return result;
}


/**
 * Gera uma chave YYYY-MM-DD.
 *
 * Utilizada para contar apenas
 * dias diferentes com compra.
 *
 * Várias compras no mesmo dia
 * continuam contando como 1 dia.
 */
function getDayKey(
  date: Date
): string {
  const year =
    date.getFullYear();

  const month =
    String(
      date.getMonth() + 1
    ).padStart(2, "0");

  const day =
    String(
      date.getDate()
    ).padStart(2, "0");

  return `${year}-${month}-${day}`;
}


// =====================================================
// MEDIANA DA EMPRESA
// =====================================================

/**
 * Calcula a mediana de gasto dos clientes
 * da empresa exatamente dentro da janela
 * informada.
 *
 * A mesma função é utilizada tanto:
 *
 * - no cálculo diário de progresso;
 * - no fechamento definitivo do ciclo.
 *
 * Clientes sem compra no período
 * não entram no cálculo.
 */
async function getCompanyMedian(
  tx: Prisma.TransactionClient,
  companyId: number,
  periodStart: Date,
  periodEnd: Date
): Promise<CompanyMedianResult> {
  // ==================================================
  // BUSCAR TODAS AS COMPRAS DA EMPRESA
  // NA MESMA JANELA
  // ==================================================

  const purchases =
    await tx.purchase.findMany({
      where: {
        purchaseDate: {
          gte: periodStart,
          lt: periodEnd,
        },

        customer: {
          companyPerson: {
            Company_idCompany:
              companyId,
          },
        },
      },

      select: {
        CompanyCustomer_idCompanyCustomer:
          true,

        amount:
          true,
      },
    });


  // ==================================================
  // SOMAR O TOTAL DE CADA CLIENTE
  // ==================================================

  const customerTotals =
    new Map<number, number>();


  for (
    const purchase
    of purchases
  ) {
    const customerId =
      purchase
        .CompanyCustomer_idCompanyCustomer;


    const currentTotal =
      customerTotals.get(
        customerId
      ) ?? 0;


    customerTotals.set(
      customerId,

      currentTotal +
        Number(
          purchase.amount
        )
    );
  }


  const totals =
    Array.from(
      customerTotals.values()
    ).filter(
      (value) =>
        value > 0
    );


  const sampleSize =
    totals.length;


  const calculatedMedian =
    calculateMedian(
      totals
    );


  // ==================================================
  // CONFIGURAÇÕES DA EMPRESA
  // ==================================================

  const settings =
    await tx
      .companyLoyaltySettings
      .findUnique({
        where: {
          Company_idCompany:
            companyId,
        },
      });


  const minimumCustomers =
    settings
      ?.minimumMedianCustomers ??
    20;


  // ==================================================
  // 1. MEDIANA DINÂMICA
  // ==================================================

  if (
    calculatedMedian !== null &&
    sampleSize >= minimumCustomers
  ) {
    return {
      median:
        calculatedMedian,

      sampleSize,
    };
  }


  // ==================================================
  // 2. ÚLTIMA MEDIANA CONFIÁVEL
  // ==================================================

  const lastReliableCycle =
    await tx.customerCycle.findFirst({
      where: {
        status:
          "CLOSED",

        medianSampleSize: {
          gte:
            minimumCustomers,
        },

        companyMedian: {
          not:
            null,
        },

        customer: {
          companyPerson: {
            Company_idCompany:
              companyId,
          },
        },
      },

      orderBy: {
        closedAt:
          "desc",
      },

      select: {
        companyMedian:
          true,
      },
    });


  if (
    lastReliableCycle
      ?.companyMedian !== null &&
    lastReliableCycle
      ?.companyMedian !== undefined
  ) {
    return {
      median:
        Number(
          lastReliableCycle
            .companyMedian
        ),

      sampleSize,
    };
  }


  // ==================================================
  // 3. MEDIANA INICIAL / FALLBACK
  // ==================================================

  if (
    settings?.fallbackMedian !== null &&
    settings?.fallbackMedian !== undefined
  ) {
    return {
      median:
        Number(
          settings
            .fallbackMedian
        ),

      sampleSize,
    };
  }


  // ==================================================
  // NENHUMA MEDIANA DISPONÍVEL
  // ==================================================

  return {
    median:
      null,

    sampleSize,
  };
}


// =====================================================
// PROGRESSO DIÁRIO POR DATA
// =====================================================

// Serializa registros, cancelamentos e processamento de progresso do mesmo cliente.
// Deve ser a primeira consulta da transação, antes das leituras do ciclo.
export async function lockCustomerProgress(tx: Prisma.TransactionClient, customerId: number): Promise<void> {
  const rows = await tx.$queryRaw<{ idCompanyCustomer: number }[]>`
    SELECT idCompanyCustomer
    FROM \`CompanyCustomer\`
    WHERE idCompanyCustomer = ${customerId}
    FOR UPDATE
  `;
  if (!rows.length) throw new Error("CUSTOMER_NOT_FOUND");
}

async function getEligiblePurchaseDays(
  tx: Prisma.TransactionClient,
  cycle: CustomerCycleRecord,
  referenceDate: Date
): Promise<PurchaseDay[]> {
  const todayStart = startOfDay(referenceDate);
  const processingEnd = todayStart < cycle.cycleEnd ? todayStart : cycle.cycleEnd;
  if (processingEnd <= cycle.cycleStart) return [];

  const purchases = await tx.purchase.findMany({
    where: {
      CompanyCustomer_idCompanyCustomer: cycle.CompanyCustomer_idCompanyCustomer,
      purchaseDate: {
        gte: cycle.cycleStart,
        lt: processingEnd,
      },
    },
    select: {
      purchaseDate: true,
      amount: true,
    },
    orderBy: { purchaseDate: "asc" },
  });
  return groupPurchaseDays(purchases);
}

function medianProvider(tx: Prisma.TransactionClient, companyId: number, cycle: CustomerCycleRecord) {
  return (day: PurchaseDay) => getCompanyMedian(tx, companyId, cycle.cycleStart, addDays(day.start, 1));
}

/**
 * Inicializa os ciclos existentes antes da primeira alteração de compras.
 * O cursor legado conhece apenas a quantidade de dias, portanto a base é
 * reconstruída a partir das compras existentes, sem creditar novos pontos.
 */
export async function prepareOpenCycleProgressLedger(
  tx: Prisma.TransactionClient,
  customerId: number,
  companyId: number,
  referenceDate = new Date()
): Promise<void> {
  const cycle = await tx.customerCycle.findFirst({
    where: { CompanyCustomer_idCompanyCustomer: customerId, status: "OPEN" },
    orderBy: { cycleStart: "desc" },
  });
  if (!cycle || cycle.dailyProgressLedger !== null) return;

  const days = await getEligiblePurchaseDays(tx, cycle, referenceDate);
  const ledger = await seedLegacyProgressDays(days, cycle.purchaseDays ?? 0, medianProvider(tx, companyId, cycle));
  await tx.customerCycle.update({
    where: { idCustomerCycle: cycle.idCustomerCycle },
    data: { dailyProgressLedger: ledger },
  });
}

// Processa apenas dias encerrados do ciclo aberto. Ciclos fechados permanecem
// congelados, inclusive se uma compra antiga entrar no histórico depois.
export async function processCycleDailyProgress(
  tx: Prisma.TransactionClient,
  cycleId: bigint,
  referenceDate: Date
): Promise<void> {
  const cycle = await tx.customerCycle.findUnique({
    where: { idCustomerCycle: cycleId },
    include: { customer: { include: { companyPerson: true } } },
  });
  if (!cycle) throw new Error("CYCLE_NOT_FOUND");
  if (cycle.status === "CLOSED") return;

  const customerId = cycle.CompanyCustomer_idCompanyCustomer;
  const companyId = cycle.customer.companyPerson.Company_idCompany;
  const days = await getEligiblePurchaseDays(tx, cycle, referenceDate);
  const getMedian = medianProvider(tx, companyId, cycle);
  const stored = readDailyProgressLedger(cycle.dailyProgressLedger);
  const previousLedger = stored ?? await seedLegacyProgressDays(days, cycle.purchaseDays ?? 0, getMedian);
  const result = await reconcileDailyProgress(days, previousLedger, getMedian);

  if (!result.changed && stored !== null) return;

  if (result.pointsToAdd > 0) {
    const updatedJourney = await tx.customerJourney.upsert({
      where: { CompanyCustomer_idCompanyCustomer: customerId },
      create: {
        CompanyCustomer_idCompanyCustomer: customerId,
        progress: result.pointsToAdd,
        regularity: 1,
      },
      update: { progress: { increment: result.pointsToAdd } },
    });
    const newProgress = Number(updatedJourney.progress);
    const previousProgress = Number((newProgress - result.pointsToAdd).toFixed(2));
    await createPendingCustomerRewardsForProgress(
      tx, customerId, previousProgress, newProgress, Number(updatedJourney.regularity)
    );
  }

  await tx.customerCycle.update({
    where: { idCustomerCycle: cycleId },
    data: {
      dailyProgressLedger: result.ledger,
      ...(result.changed ? {
        purchaseDays: result.purchaseDays,
        totalAmount: result.totalAmount,
        frequencyLevel: result.frequencyLevel,
        valueLevel: result.lastScore?.valueLevel ?? (result.purchaseDays === 0 ? "LOW" : null),
        companyMedian: result.lastScore?.median ?? null,
        medianPercentage: result.lastScore?.medianPercentage ?? null,
        medianSampleSize: result.lastScore?.sampleSize ?? null,
      } : {}),
      ...(result.pointsToAdd > 0 ? {
        progressEarned: Number((Number(cycle.progressEarned ?? 0) + result.pointsToAdd).toFixed(2)),
      } : {}),
    },
  });
}


// =====================================================
// PROCESSAR PROGRESSO DIÁRIO
// =====================================================

/**
 * Processa todos os ciclos OPEN.
 *
 * O scheduler chama esta função de hora em hora,
 * porém apenas dias que já terminaram são considerados.
 *
 * O controle por data impede creditar os mesmos dias novamente,
 * inclusive após inserções retroativas e cancelamentos.
 */
export async function processDailyProgress():
  Promise<void> {
  const now =
    new Date();

  const todayStart =
    startOfDay(
      now
    );


  const openCycles =
    await prisma.customerCycle.findMany({
      where: {
        status:
          "OPEN",

        cycleStart: {
          lt:
            todayStart,
        },
      },

      select: {
        idCustomerCycle:
          true,
        CompanyCustomer_idCompanyCustomer:
          true,
      },
    });


  for (
    const cycle
    of openCycles
  ) {
    await prisma.$transaction(
      async (
        tx
      ) => {
        await lockCustomerProgress(tx, cycle.CompanyCustomer_idCompanyCustomer);
        await processCycleDailyProgress(
          tx,
          cycle.idCustomerCycle,
          now
        );
      },
      { timeout: 30000 }
    );
  }
}


// =====================================================
// FECHAR CICLO
// =====================================================

/**
 * Fecha um CustomerCycle.
 *
 * O progresso já foi conquistado diariamente.
 * No fechamento calculamos e congelamos:
 *
 * - quantidade final de dias com compra;
 * - valor total final;
 * - frequência final;
 * - mediana final da empresa;
 * - nível de valor final;
 * - regularidade;
 * - status CLOSED.
 *
 * O fechamento NÃO adiciona progresso novamente.
 */
export async function closeCustomerCycle(
  tx: Prisma.TransactionClient,
  cycleId: bigint
): Promise<CustomerCycleRecord> {
  // ==================================================
  // BUSCAR CICLO
  // ==================================================

  const initialCycle =
    await tx.customerCycle.findUnique({
      where: {
        idCustomerCycle:
          cycleId,
      },

      include: {
        customer: {
          include: {
            companyPerson:
              true,
          },
        },
      },
    });


  if (!initialCycle) {
    throw new Error(
      "CYCLE_NOT_FOUND"
    );
  }


  if (
    initialCycle.status ===
    "CLOSED"
  ) {
    return initialCycle;
  }


  // Antes de fechar, garante que todos os dias
  // do ciclo tiveram seu progresso processado.
  // Isso também protege o catch-up feito por
  // ensureCustomerCycle().
  await processCycleDailyProgress(
    tx,
    cycleId,
    initialCycle.cycleEnd
  );


  // Rebusca o ciclo porque o processamento diário
  // pode ter atualizado progressEarned e outras
  // métricas provisórias.
  const cycle =
    await tx.customerCycle.findUnique({
      where: {
        idCustomerCycle:
          cycleId,
      },

      include: {
        customer: {
          include: {
            companyPerson:
              true,
          },
        },
      },
    });


  if (!cycle) {
    throw new Error(
      "CYCLE_NOT_FOUND"
    );
  }


  const customerId =
    cycle
      .CompanyCustomer_idCompanyCustomer;


  const companyId =
    cycle
      .customer
      .companyPerson
      .Company_idCompany;


  // ==================================================
  // COMPRAS DO CLIENTE NO CICLO
  // ==================================================

  const purchases =
    await tx.purchase.findMany({
      where: {
        CompanyCustomer_idCompanyCustomer:
          customerId,

        purchaseDate: {
          gte:
            cycle.cycleStart,

          lt:
            cycle.cycleEnd,
        },
      },

      orderBy: {
        purchaseDate:
          "asc",
      },
    });


  // ==================================================
  // CONTAR DIAS DIFERENTES COM COMPRA
  // ==================================================

  const uniqueDays =
    new Set<string>();


  for (
    const purchase
    of purchases
  ) {
    uniqueDays.add(
      getDayKey(
        purchase.purchaseDate
      )
    );
  }


  const purchaseDays =
    uniqueDays.size;


  // ==================================================
  // SOMAR VALOR TOTAL DO CICLO
  // ==================================================

  const totalAmount =
    purchases.reduce(
      (
        total,
        purchase
      ) => {
        return (
          total +
          Number(
            purchase.amount
          )
        );
      },

      0
    );


  // ==================================================
  // FREQUÊNCIA FINAL
  // ==================================================

  const frequencyLevel =
    calculateFrequencyLevel(
      purchaseDays
    );


  // ==================================================
  // MEDIANA FINAL DA EMPRESA
  // ==================================================

  const medianResult =
    await getCompanyMedian(
      tx,
      companyId,
      cycle.cycleStart,
      cycle.cycleEnd
    );


  // ==================================================
  // NÍVEL DE VALOR FINAL
  // ==================================================

  let medianPercentage =
    0;


  let valueLevel:
    ValueLevelType =
      "LOW";


  if (
    totalAmount > 0
  ) {
    if (
      medianResult.median === null ||
      medianResult.median <= 0
    ) {
      throw new Error(
        "LOYALTY_MEDIAN_NOT_CONFIGURED"
      );
    }


    medianPercentage =
      (
        totalAmount /
        medianResult.median
      ) * 100;


    valueLevel =
      calculateValueLevel(
        medianPercentage
      );
  }


  // ==================================================
  // CICLOS ANTERIORES
  // ==================================================

  const previousCycles =
    await tx.customerCycle.findMany({
      where: {
        CompanyCustomer_idCompanyCustomer:
          customerId,

        status:
          "CLOSED",

        cycleStart: {
          lt:
            cycle.cycleStart,
        },
      },

      orderBy: {
        cycleStart:
          "desc",
      },

      take:
        2,
    });


  const previousCycle =
    previousCycles[0];


  let previousFrequency:
    FrequencyLevelType | null =
      null;


  if (
    previousCycle
      ?.frequencyLevel
  ) {
    previousFrequency =
      previousCycle
        .frequencyLevel;
  }


  // ==================================================
  // JORNADA ATUAL DO CLIENTE
  // ==================================================

  const currentJourney =
    await tx.customerJourney.findUnique({
      where: {
        CompanyCustomer_idCompanyCustomer:
          customerId,
      },
    });


  const previousRegularity =
    currentJourney
      ? Number(
          currentJourney
            .regularity
        )
      : 1;


  // ==================================================
  // ÚLTIMAS 3 FREQUÊNCIAS
  // ==================================================

  const recentFrequencies:
    FrequencyLevelType[] =
      [
        frequencyLevel,
      ];


  for (
    const previous
    of previousCycles
  ) {
    if (
      previous.frequencyLevel
    ) {
      recentFrequencies.push(
        previous.frequencyLevel
      );
    }
  }


  const lastThreeFrequencies =
    recentFrequencies.slice(
      0,
      3
    );


  // ==================================================
  // REGULARIDADE
  // ==================================================

  const regularityLevel =
    calculateRegularity(
      previousRegularity,
      previousFrequency,
      frequencyLevel,
      lastThreeFrequencies
    );


  // ==================================================
  // FECHAR CICLO
  // ==================================================

  const closedCycle =
    await tx.customerCycle.update({
      where: {
        idCustomerCycle:
          cycle
            .idCustomerCycle,
      },

      data: {
        purchaseDays,

        totalAmount,

        frequencyLevel,

        valueLevel,

        regularityLevel,

        companyMedian:
          medianResult.median,

        medianPercentage:
          Number(
            medianPercentage.toFixed(
              2
            )
          ),

        medianSampleSize:
          medianResult.sampleSize,

        // progressEarned NÃO é alterado aqui.
        // Ele já foi acumulado diariamente.

        status:
          "CLOSED",

        closedAt:
          new Date(),
      },
    });


  // ==================================================
  // ATUALIZAR CUSTOMER JOURNEY
  //
  // progress NÃO é alterado no fechamento.
  // regularity é atualizada somente por ciclo.
  // ==================================================

  await tx.customerJourney.upsert({
    where: {
      CompanyCustomer_idCompanyCustomer:
        customerId,
    },

    create: {
      CompanyCustomer_idCompanyCustomer:
        customerId,

      progress:
        0,

      regularity:
        regularityLevel,
    },

    update: {
      regularity:
        regularityLevel,
    },
  });


  return closedCycle;
}


// =====================================================
// GARANTIR CICLO ATUAL
// =====================================================

/**
 * Garante que o cliente possui um ciclo OPEN
 * correspondente à data informada.
 *
 * É chamado quando uma compra é registrada.
 *
 * Também faz catch-up caso existam
 * ciclos antigos vencidos.
 */
export async function ensureCustomerCycle(
  tx: Prisma.TransactionClient,
  customerId: number,
  referenceDate: Date
): Promise<CustomerCycleRecord | null> {
  // ==================================================
  // PROCURAR CICLO ABERTO
  // ==================================================

  let cycle:
    CustomerCycleRecord | null =
      await tx.customerCycle.findFirst({
        where: {
          CompanyCustomer_idCompanyCustomer:
            customerId,

          status:
            "OPEN",
        },

        orderBy: {
          cycleStart:
            "desc",
        },
      });


  // ==================================================
  // PRIMEIRO CICLO DO CLIENTE
  // ==================================================

  if (!cycle) {
    const firstPurchase =
      await tx.purchase.findFirst({
        where: {
          CompanyCustomer_idCompanyCustomer:
            customerId,
        },

        orderBy: {
          purchaseDate:
            "asc",
        },

        select: {
          purchaseDate:
            true,
        },
      });


    if (!firstPurchase) {
      return null;
    }


    const cycleStart:
      Date =
        startOfDay(
          firstPurchase
            .purchaseDate
        );


    const cycleEnd:
      Date =
        addDays(
          cycleStart,
          30
        );


    cycle =
      await tx.customerCycle.create({
        data: {
          CompanyCustomer_idCompanyCustomer:
            customerId,

          cycleStart,

          cycleEnd,

          status:
            "OPEN",

          dailyProgressLedger: [],
        },
      });
  }


  // ==================================================
  // FECHAR CICLOS VENCIDOS
  // ==================================================

  while (
    referenceDate >=
    cycle.cycleEnd
  ) {
    await closeCustomerCycle(
      tx,
      cycle.idCustomerCycle
    );


    const nextStart:
      Date =
        new Date(
          cycle.cycleEnd
        );


    const nextEnd:
      Date =
        addDays(
          nextStart,
          30
        );


    cycle =
      await tx.customerCycle.create({
        data: {
          CompanyCustomer_idCompanyCustomer:
            customerId,

          cycleStart:
            nextStart,

          cycleEnd:
            nextEnd,

          status:
            "OPEN",

          dailyProgressLedger: [],
        },
      });
  }


  return cycle;
}


// =====================================================
// PROCESSAR TODOS OS CICLOS VENCIDOS
// =====================================================

/**
 * Essa função será chamada pelo scheduler.
 *
 * Ela procura todos os clientes que possuem ciclos
 * vencidos e faz o catch-up até o ciclo atual.
 */
export async function processExpiredCycles():
  Promise<void> {
  const now:
    Date =
      new Date();


  const expiredCycles =
    await prisma.customerCycle.findMany({
      where: {
        status:
          "OPEN",

        cycleEnd: {
          lte:
            now,
        },
      },

      select: {
        CompanyCustomer_idCompanyCustomer:
          true,
      },
    });


  const customerIds =
    Array.from(
      new Set(
        expiredCycles.map(
          (cycle) =>
            cycle
              .CompanyCustomer_idCompanyCustomer
        )
      )
    );


  for (
    const customerId
    of customerIds
  ) {
    await prisma.$transaction(
      async (
        tx
      ) => {
        await lockCustomerProgress(tx, customerId);
        await ensureCustomerCycle(
          tx,
          customerId,
          now
        );
      },
      { timeout: 30000 }
    );
  }
}


// =====================================================
// LISTAR CICLOS DE UM CLIENTE
// =====================================================

/**
 * Utilizada pela rota:
 *
 * GET
 * /companies/:companyId/customers/:cpf/cycles
 */
export async function listCustomerCycles(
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
  // BUSCAR CICLOS
  // ==================================================

  const cycles =
    await prisma.customerCycle.findMany({
      where: {
        CompanyCustomer_idCompanyCustomer:
          customer
            .idCompanyCustomer,
      },

      orderBy: {
        cycleStart:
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

    cycles:
      cycles.map(
        (
          cycle
        ) => ({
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

          purchaseDays:
            cycle
              .purchaseDays,

          totalAmount:
            cycle
              .totalAmount
              ?.toString() ??
            null,

          frequencyLevel:
            cycle
              .frequencyLevel,

          valueLevel:
            cycle
              .valueLevel,

          regularityLevel:
            cycle
              .regularityLevel
              ?.toString() ??
            null,

          companyMedian:
            cycle
              .companyMedian
              ?.toString() ??
            null,

          medianPercentage:
            cycle
              .medianPercentage
              ?.toString() ??
            null,

          medianSampleSize:
            cycle
              .medianSampleSize,

          progressEarned:
            cycle
              .progressEarned
              ?.toString() ??
            null,

          closedAt:
            cycle
              .closedAt,

          createdAt:
            cycle
              .createdAt,
        })
      ),
  };
}
