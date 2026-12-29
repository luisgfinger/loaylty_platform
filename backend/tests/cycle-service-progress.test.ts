import assert from "node:assert/strict";
import { test } from "node:test";
import type { Prisma } from "../src/generated/prisma/client.js";

// O serviço usa um cliente Prisma em produção; os testes só fornecem uma
// transação em memória, sem conectar a qualquer banco.
Object.assign(process.env, {
  DATABASE_HOST: "127.0.0.1",
  DATABASE_PORT: "3306",
  DATABASE_USER: "test",
  DATABASE_PASSWORD: "test",
  DATABASE_NAME: "test",
  JWT_SECRET: "integration-tests-only-not-a-real-secret",
});

const { processCycleDailyProgress, prepareOpenCycleProgressLedger } = await import("../src/modules/loyalty/cycle.service.js");

function at(day: number, hour = 0) { return new Date(2026, 11, day, hour); }
function purchase(day: number, amount: number) {
  return { purchaseDate: at(day, 12), amount, CompanyCustomer_idCompanyCustomer: 1 };
}

function fixture() {
  const cycle = {
    idCustomerCycle: 1n,
    CompanyCustomer_idCompanyCustomer: 1,
    cycleStart: at(1),
    cycleEnd: at(31),
    status: "OPEN",
    purchaseDays: 0,
    progressEarned: 0,
    dailyProgressLedger: [] as unknown,
    customer: { companyPerson: { Company_idCompany: 1 } },
  };
  const purchases = [purchase(1, 10), purchase(3, 10)];
  const milestones: number[] = [];
  let journey = 0;
  let writes = 0;
  const tx = {
    customerCycle: {
      findUnique: async () => ({ ...cycle }),
      findFirst: async ({ where }: { where: { status: string } }) => where.status === cycle.status ? { ...cycle } : null,
      update: async ({ data }: { data: Partial<typeof cycle> }) => {
        writes += 1;
        Object.assign(cycle, data);
        return { ...cycle };
      },
    },
    purchase: {
      findMany: async ({ where }: { where: { purchaseDate: { gte: Date; lt: Date } } }) =>
        purchases.filter(({ purchaseDate }) => purchaseDate >= where.purchaseDate.gte && purchaseDate < where.purchaseDate.lt),
    },
    companyLoyaltySettings: { findUnique: async () => ({ minimumMedianCustomers: 20, fallbackMedian: 100 }) },
    customerJourney: {
      upsert: async ({ update }: { update: { progress: { increment: number } } }) => {
        journey += update.progress.increment;
        return { progress: journey, regularity: 1 };
      },
    },
    customerReward: {
      createMany: async ({ data }: { data: { progressMilestone: number }[] }) => {
        milestones.push(...data.map((item) => item.progressMilestone));
      },
    },
  } as unknown as Prisma.TransactionClient;
  return {
    tx, cycle, purchases, milestones,
    get journey() { return journey; },
    get writes() { return writes; },
    set journey(value: number) { journey = value; },
  };
}

test("serviço integra progresso por dia e apenas uma recompensa ao inserir compra retroativa", async () => {
  const f = fixture();
  // Vendas de hoje e de fora do ciclo não entram no progresso desta execução.
  f.purchases.push(purchase(4, 300), purchase(0, 300), purchase(31, 300));
  await processCycleDailyProgress(f.tx, 1n, at(4));
  assert.equal(f.journey, 4);
  assert.equal(f.cycle.purchaseDays, 2);
  f.purchases.push(purchase(2, 250));
  await processCycleDailyProgress(f.tx, 1n, at(4));
  assert.equal(f.journey, 10);
  assert.equal(f.cycle.progressEarned, 10);
  assert.deepEqual(f.milestones, [10]);
  await processCycleDailyProgress(f.tx, 1n, at(4));
  assert.equal(f.journey, 10);
  assert.deepEqual(f.milestones, [10]);
  assert.equal(f.writes, 2);
});

test("ciclo fechado fica congelado mesmo se receber uma compra retroativa", async () => {
  const f = fixture();
  f.cycle.status = "CLOSED";
  f.cycle.progressEarned = 4;
  f.journey = 4;
  f.purchases.push(purchase(2, 250));
  await processCycleDailyProgress(f.tx, 1n, at(4));
  assert.equal(f.journey, 4);
  assert.equal(f.cycle.progressEarned, 4);
  assert.equal(f.writes, 0);
  assert.deepEqual(f.milestones, []);
});

test("serviço preserva os créditos legados quando prepara o ciclo antes de inserir uma compra", async () => {
  const f = fixture();
  f.cycle.dailyProgressLedger = null;
  f.cycle.purchaseDays = 2;
  f.cycle.progressEarned = 4;
  f.journey = 4;
  await prepareOpenCycleProgressLedger(f.tx, 1, 1, at(4));
  assert.equal(f.journey, 4);
  f.purchases.push(purchase(2, 250));
  await processCycleDailyProgress(f.tx, 1n, at(4));
  assert.equal(f.journey, 10);
  assert.deepEqual(f.milestones, [10]);
});
