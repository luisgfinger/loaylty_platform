import assert from "node:assert/strict";
import { test } from "node:test";
import {
  groupPurchaseDays,
  readDailyProgressLedger,
  reconcileDailyProgress,
  seedLegacyProgressDays,
} from "../src/modules/loyalty/cycle-progress.js";

function sale(day: number, amount: number, hour = 12) {
  return { purchaseDate: new Date(2026, 11, day, hour), amount };
}

const getMedian = async () => ({ median: 100, sampleSize: 20 });

test("agrupa compras da mesma data, em centavos e em ordem cronológica local", () => {
  const days = groupPurchaseDays([sale(3, 10), sale(1, 1.10), sale(1, 2.20, 23)]);
  assert.deepEqual(days.map(({ day, amountCents }) => ({ day, amountCents })), [
    { day: "2026-12-01", amountCents: 330 },
    { day: "2026-12-03", amountCents: 1000 },
  ]);
  assert.equal(days[0]?.start.getHours(), 0);
});

test("uma venda inserida entre dias processados credita o dia e a diferença dos dias seguintes", async () => {
  const initial = await reconcileDailyProgress(groupPurchaseDays([sale(1, 10), sale(3, 10)]), [], getMedian);
  assert.equal(initial.pointsToAdd, 4);
  const current = groupPurchaseDays([sale(1, 10), sale(3, 10), sale(2, 250)]);
  const result = await reconcileDailyProgress(current, initial.ledger, getMedian);
  assert.equal(result.purchaseDays, 3);
  assert.equal(result.totalAmount, 270);
  assert.equal(result.pointsToAdd, 6);
  assert.deepEqual(result.ledger.map((day) => day.creditedProgress), [2, 3, 5]);

  const repeated = await reconcileDailyProgress(current, result.ledger, getMedian);
  assert.equal(repeated.changed, false);
  assert.equal(repeated.pointsToAdd, 0);
});

test("outra compra de um dia já processado pode subir o nível de valor, sem contar outro dia", async () => {
  const initial = await reconcileDailyProgress(groupPurchaseDays([sale(1, 10), sale(2, 10)]), [], getMedian);
  const result = await reconcileDailyProgress(groupPurchaseDays([sale(1, 10), sale(2, 10), sale(1, 250)]), initial.ledger, getMedian);
  assert.equal(result.purchaseDays, 2);
  assert.equal(result.pointsToAdd, 2);
  assert.deepEqual(result.ledger.map((day) => day.creditedProgress), [3, 3]);
});

test("cancelamento não estorna progresso, e uma nova venda na mesma data não duplica o crédito", async () => {
  const original = await reconcileDailyProgress(groupPurchaseDays([sale(1, 10), sale(2, 10)]), [], getMedian);
  const cancelled = await reconcileDailyProgress(groupPurchaseDays([sale(2, 10)]), original.ledger, getMedian);
  assert.equal(cancelled.pointsToAdd, 0);
  assert.equal(cancelled.purchaseDays, 1);
  assert.deepEqual(cancelled.ledger[0], { day: "2026-12-01", amountCents: 0, creditedProgress: 2 });

  const reRegistered = await reconcileDailyProgress(groupPurchaseDays([sale(1, 10), sale(2, 10)]), cancelled.ledger, getMedian);
  assert.equal(reRegistered.pointsToAdd, 0);
  const next = await reconcileDailyProgress(groupPurchaseDays([sale(1, 10), sale(2, 10), sale(3, 10)]), reRegistered.ledger, getMedian);
  assert.equal(next.pointsToAdd, 3);
});

test("uma exclusão, mesmo se alterar a mediana, não concede pontos extras ao passado", async () => {
  const original = await reconcileDailyProgress(groupPurchaseDays([sale(1, 10), sale(2, 10)]), [], getMedian);
  const changedMedian = async () => ({ median: 1, sampleSize: 20 });
  const cancelled = await reconcileDailyProgress(groupPurchaseDays([sale(2, 10)]), original.ledger, changedMedian);
  assert.equal(cancelled.pointsToAdd, 0);
  assert.deepEqual(cancelled.ledger.map((day) => day.creditedProgress), [2, 2]);
});

test("inicialização de ciclos legados preserva pontos e processa apenas dias realmente novos", async () => {
  const originalDays = groupPurchaseDays([sale(1, 10), sale(3, 10)]);
  const legacy = await seedLegacyProgressDays(originalDays, 2, getMedian);
  const untouched = await reconcileDailyProgress(originalDays, legacy, getMedian);
  assert.equal(untouched.pointsToAdd, 0);
  const result = await reconcileDailyProgress(groupPurchaseDays([sale(1, 10), sale(2, 250), sale(3, 10)]), legacy, getMedian);
  assert.equal(result.pointsToAdd, 6);
});

test("um dia legado de crédito desconhecido não recebe o progresso completo novamente", async () => {
  const oldDays = groupPurchaseDays([sale(1, 10)]);
  const legacy = await seedLegacyProgressDays(oldDays, 1, async () => ({ median: null, sampleSize: 0 }));
  assert.equal(legacy[0]?.creditedProgress, null);
  const result = await reconcileDailyProgress(groupPurchaseDays([sale(1, 250), sale(2, 10)]), legacy, getMedian);
  assert.equal(result.pointsToAdd, 3); // somente o dia novo
});

test("mediana indisponível impede avançar o controle sem o crédito correspondente", async () => {
  const initial = await reconcileDailyProgress(groupPurchaseDays([sale(1, 10)]), [], getMedian);
  await assert.rejects(
    reconcileDailyProgress(groupPurchaseDays([sale(1, 10), sale(2, 10)]), initial.ledger, async () => ({ median: null, sampleSize: 0 })),
    /LOYALTY_MEDIAN_NOT_CONFIGURED/,
  );
  assert.equal(initial.ledger.length, 1);
  assert.equal(initial.ledger[0]?.creditedProgress, 2);
});

test("um ciclo de 30 dias pode acumular mais de 99,99 pontos", async () => {
  const days = groupPurchaseDays(Array.from({ length: 30 }, (_, i) => sale(i + 1, 300)));
  const result = await reconcileDailyProgress(days, [], getMedian);
  assert.equal(result.purchaseDays, 30);
  assert.equal(result.pointsToAdd, 171);
});

test("rejeita controle corrompido ou datas duplicadas em vez de zerar os créditos", () => {
  const entry = { day: "2026-12-01", amountCents: 100, creditedProgress: 2 };
  assert.deepEqual(readDailyProgressLedger([entry]), [entry]);
  assert.throws(() => readDailyProgressLedger([entry, entry]), /INVALID_DAILY_PROGRESS_LEDGER/);
  assert.throws(() => readDailyProgressLedger("invalid"));
});
