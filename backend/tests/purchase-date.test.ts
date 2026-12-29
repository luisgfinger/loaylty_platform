import assert from "node:assert/strict";
import { test } from "node:test";

import { getDayKey, resolvePurchaseDate } from "../src/modules/purchases/purchase-date.js";
import { createPurchaseSchema } from "../src/modules/purchases/purchase.schema.js";

const sale = {
  cpf: "12345678901",
  fiscalDocumentNumber: "123",
  amount: 50,
};

test("a data da venda é opcional e hoje é válido", () => {
  assert.equal(createPurchaseSchema.safeParse(sale).success, true);
  assert.equal(createPurchaseSchema.safeParse({ ...sale, purchaseDate: getDayKey(new Date()) }).success, true);
});

test("aceita uma data anterior válida e preserva o dia local", () => {
  const parsed = createPurchaseSchema.parse({ ...sale, purchaseDate: "2020-02-29" });
  const date = resolvePurchaseDate(parsed.purchaseDate, new Date(2020, 2, 1, 14, 30));
  assert.ok(date);
  assert.equal(getDayKey(date), "2020-02-29");
  assert.equal(date.getHours(), 0);
});

test("mantém a data e a hora padrão do banco se a venda for de hoje", () => {
  const now = new Date(2020, 2, 1, 14, 30);
  assert.equal(resolvePurchaseDate(undefined, now), undefined);
  assert.equal(resolvePurchaseDate("2020-03-01", now), undefined);
});

test("rejeita datas futuras, impossíveis, tipos incorretos e formatos ambíguos", () => {
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  for (const purchaseDate of [getDayKey(tomorrow), "2020-02-30", "2021-02-29", "01/03/2020", "2020-01-01T12:00:00Z", "", "0999-12-31", null, 123]) {
    assert.equal(createPurchaseSchema.safeParse({ ...sale, purchaseDate }).success, false, String(purchaseDate));
  }
});
