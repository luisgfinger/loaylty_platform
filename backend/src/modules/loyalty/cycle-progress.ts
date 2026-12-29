import { z } from "zod";
import {
  calculateDailyProgress,
  calculateFrequencyLevel,
  calculateValueLevel,
} from "./loyalty.engine.js";
import { getDayKey } from "../purchases/purchase-date.js";

const ledgerSchema = z.array(z.object({
  day: z.iso.date(),
  amountCents: z.number().int().nonnegative(),
  // null identifica um dia legado processado cujo crédito exato não é recuperável.
  creditedProgress: z.number().nonnegative().nullable(),
}));

export type DailyProgressEntry = z.infer<typeof ledgerSchema>[number];

export type PurchaseDay = {
  day: string;
  start: Date;
  amountCents: number;
};

export type CompanyMedianResult = { median: number | null; sampleSize: number };
type MedianProvider = (day: PurchaseDay) => Promise<CompanyMedianResult>;

export function readDailyProgressLedger(value: unknown): DailyProgressEntry[] | null {
  if (value === null || value === undefined) return null;

  const entries = ledgerSchema.parse(value);
  if (new Set(entries.map((entry) => entry.day)).size !== entries.length) {
    throw new Error("INVALID_DAILY_PROGRESS_LEDGER");
  }
  return entries;
}

export function groupPurchaseDays(purchases: { purchaseDate: Date; amount: unknown }[]): PurchaseDay[] {
  const groups = new Map<string, PurchaseDay>();
  for (const purchase of purchases) {
    const day = getDayKey(purchase.purchaseDate);
    const amountCents = Math.round(Number(purchase.amount) * 100);
    const existing = groups.get(day);
    if (existing) {
      existing.amountCents += amountCents;
    } else {
      const start = new Date(purchase.purchaseDate);
      start.setHours(0, 0, 0, 0);
      groups.set(day, { day, start, amountCents });
    }
  }
  return [...groups.values()].sort((a, b) => a.day.localeCompare(b.day));
}

async function scoreDay(day: PurchaseDay, dayCount: number, cumulativeCents: number, getMedian: MedianProvider) {
  const { median, sampleSize } = await getMedian(day);
  if (median === null || median <= 0) return null;
  const frequencyLevel = calculateFrequencyLevel(dayCount);
  const medianPercentage = (cumulativeCents / 100 / median) * 100;
  const valueLevel = calculateValueLevel(medianPercentage);
  return {
    frequencyLevel,
    valueLevel,
    median,
    medianPercentage: Number(medianPercentage.toFixed(2)),
    sampleSize,
    progress: calculateDailyProgress(frequencyLevel, valueLevel),
  };
}

/** O cursor antigo não guardava datas/valores por dia. Reconstrói a base sem creditar pontos. */
export async function seedLegacyProgressDays(days: PurchaseDay[], processedDays: number, getMedian: MedianProvider): Promise<DailyProgressEntry[]> {
  const result: DailyProgressEntry[] = [];
  let cumulativeCents = 0;
  for (const [index, day] of days.slice(0, Math.max(0, processedDays)).entries()) {
    cumulativeCents += day.amountCents;
    const score = await scoreDay(day, index + 1, cumulativeCents, getMedian);
    result.push({ day: day.day, amountCents: day.amountCents, creditedProgress: score?.progress ?? null });
  }
  return result;
}

/**
 * Reavalia o dia alterado e os dias posteriores, sempre em ordem cronológica.
 * Cada dia conserva o maior progresso creditado; cancelamentos não o reduzem
 * nem permitem creditar a mesma data novamente. Sem mudança, não há recálculo.
 */
export async function reconcileDailyProgress(days: PurchaseDay[], previousLedger: DailyProgressEntry[], getMedian: MedianProvider) {
  const previous = new Map(previousLedger.map((entry) => [entry.day, entry]));
  const current = new Map(days.map((day) => [day.day, day.amountCents]));
  const firstIncreasedDay = days.find((day) => day.amountCents > (previous.get(day.day)?.amountCents ?? 0))?.day;
  const changed = firstIncreasedDay !== undefined || previousLedger.some((entry) => entry.amountCents !== (current.get(entry.day) ?? 0));
  let cumulativeCents = 0;
  let pointsToAdd = 0;
  let lastScore: Awaited<ReturnType<typeof scoreDay>> = null;
  const ledger = new Map<string, DailyProgressEntry>();

  // Mantém os dias cancelados no controle, com valor atual zero e crédito intacto.
  for (const entry of previousLedger) {
    ledger.set(entry.day, { ...entry, amountCents: current.get(entry.day) ?? 0 });
  }

  for (const [index, day] of days.entries()) {
    cumulativeCents += day.amountCents;
    if (firstIncreasedDay !== undefined && day.day >= firstIncreasedDay) {
      const score = await scoreDay(day, index + 1, cumulativeCents, getMedian);
      if (!score) throw new Error("LOYALTY_MEDIAN_NOT_CONFIGURED");
      const old = previous.get(day.day);
      // Se a base histórica de um dia legado for desconhecida, não o credite novamente.
      const credited = old?.creditedProgress === null ? score.progress : (old?.creditedProgress ?? 0);
      const newCredit = Math.max(credited, score.progress);
      pointsToAdd += newCredit - credited;
      ledger.set(day.day, { day: day.day, amountCents: day.amountCents, creditedProgress: newCredit });
      lastScore = score;
    } else if (changed && index === days.length - 1) {
      // Atualiza os indicadores depois de um estorno, mas nunca concede pontos pela exclusão.
      lastScore = await scoreDay(day, index + 1, cumulativeCents, getMedian);
    }
  }

  return {
    changed,
    pointsToAdd,
    purchaseDays: days.length,
    totalAmount: cumulativeCents / 100,
    frequencyLevel: calculateFrequencyLevel(days.length),
    lastScore,
    ledger: [...ledger.values()].sort((a, b) => a.day.localeCompare(b.day)),
  };
}
