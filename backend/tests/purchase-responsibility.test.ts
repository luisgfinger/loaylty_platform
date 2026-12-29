import assert from "node:assert/strict";
import { test } from "node:test";
import type { Prisma } from "../src/generated/prisma/client.js";
import {
  resolveResponsibleEmployeeId, resolvePurchaseEmployees, purchaseEmployeeSummary,
} from "../src/modules/purchases/purchase-responsibility.js";
import { createPurchaseSchema } from "../src/modules/purchases/purchase.schema.js";

const sale = { cpf: "12345678901", fiscalDocumentNumber: "123", amount: 50 };

function employee(id: number, companyId = 1, isActive = true, linkActive = true) {
  return {
    idCompanyEmployee: id,
    isActive,
    companyPerson: {
      Company_idCompany: companyId, isActive: linkActive,
      person: { cpf: "12345678901", name: "Funcionário " + id },
    },
  };
}

function makeTx() {
  const employees = [employee(1), employee(2), employee(3, 2),
    employee(4, 1, false), employee(5, 1, true, false)];
  const queries: unknown[] = [];
  const tx = {
    companyEmployee: {
      async findFirst({ where }: { where: {
        idCompanyEmployee: number; isActive: boolean;
        companyPerson: { Company_idCompany: number; isActive: boolean };
      } }) {
        queries.push(where);
        return employees.find(e =>
          e.idCompanyEmployee === where.idCompanyEmployee &&
          e.isActive === where.isActive &&
          e.companyPerson.Company_idCompany === where.companyPerson.Company_idCompany &&
          e.companyPerson.isActive === where.companyPerson.isActive,
        ) ?? null;
      },
    },
  } as unknown as Pick<Prisma.TransactionClient, "companyEmployee">;
  return { tx, queries };
}

test("o responsável padrão é o operador autenticado para ambos os perfis", async () => {
  for (const role of ["ADMIN", "CAIXA"]) {
    const { tx, queries } = makeTx();
    const { operator, responsible } = await resolvePurchaseEmployees(tx, 1, 1, role);
    assert.equal(operator.idCompanyEmployee, 1);
    assert.equal(responsible, operator);
    assert.equal(queries.length, 1);
  }
});

test("administrador pode atribuir a outro funcionário ativo da empresa sem trocar o operador", async () => {
  const { tx } = makeTx();
  const { operator, responsible } = await resolvePurchaseEmployees(tx, 1, 1, "ADMIN", 2);
  assert.equal(purchaseEmployeeSummary(operator).idCompanyEmployee, 1);
  assert.deepEqual(purchaseEmployeeSummary(responsible), {
    idCompanyEmployee: 2, cpf: "12345678901", name: "Funcionário 2",
  });
});

test("caixa pode atribuir a si mesmo, mas não pode selecionar outros funcionários", async () => {
  const { tx, queries } = makeTx();
  await assert.rejects(resolvePurchaseEmployees(tx, 1, 1, "CAIXA", 2), /PURCHASE_RESPONSIBLE_FORBIDDEN/);
  assert.equal(queries.length, 0);
  const { operator, responsible } = await resolvePurchaseEmployees(tx, 1, 1, "CAIXA", 1);
  assert.equal(responsible, operator);
});

test("rejeita funcionário inexistente, de outra empresa, inativo ou com vínculo inativo", async () => {
  for (const id of [3, 4, 5, 999]) {
    const { tx } = makeTx();
    await assert.rejects(resolvePurchaseEmployees(tx, 1, 1, "ADMIN", id), /PURCHASE_RESPONSIBLE_INVALID/);
  }
});

test("rejeita operador inativo, de outra empresa ou perfil sem permissão", async () => {
  for (const id of [3, 4, 5, 999]) {
    const { tx } = makeTx();
    await assert.rejects(resolvePurchaseEmployees(tx, 1, id, "ADMIN", 2), /EMPLOYEE_NOT_AUTHORIZED/);
  }
  for (const role of [null, "CLIENTE"]) {
    assert.throws(() => resolveResponsibleEmployeeId(1, role, 1), /EMPLOYEE_NOT_AUTHORIZED/);
  }
});

test("valida o id do responsável e não aceita sobrescrever a identidade do operador pelo body", () => {
  assert.equal(createPurchaseSchema.parse(sale).responsibleEmployeeId, undefined);
  assert.equal(createPurchaseSchema.parse({ ...sale, responsibleEmployeeId: 2 }).responsibleEmployeeId, 2);
  for (const id of [null, "2", 0, -1, 1.5, 4294967296, {}, true]) {
    assert.equal(createPurchaseSchema.safeParse({ ...sale, responsibleEmployeeId: id }).success, false);
  }
  assert.deepEqual(createPurchaseSchema.parse({
    ...sale, RegisteredByEmployee_idCompanyEmployee: 2, role: "ADMIN", employeeId: 2,
  }), sale);
});
