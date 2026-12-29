// A data da venda segue o calendário local usado pelos ciclos de fidelidade.
export function getDayKey(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");

  return `${year}-${month}-${day}`;
}

// Sem data informada, ou com a data de hoje, mantenha o horário real do banco.
// Para uma venda retroativa, a hora exata não foi informada: use o início do dia.
export function resolvePurchaseDate(
  value: string | undefined,
  now = new Date()
): Date | undefined {
  if (value === undefined || value === getDayKey(now)) {
    return undefined;
  }

  return new Date(`${value}T00:00:00`);
}
