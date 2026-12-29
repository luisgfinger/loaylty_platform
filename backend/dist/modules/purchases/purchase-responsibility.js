/** A identidade do operador é sempre obtida da sessão autenticada, nunca do body. */
export function resolveResponsibleEmployeeId(operatorId, role, requestedId) {
    if (role !== "ADMIN" && role !== "CAIXA") {
        throw new Error("EMPLOYEE_NOT_AUTHORIZED");
    }
    if (role !== "ADMIN" && requestedId !== undefined && requestedId !== operatorId) {
        throw new Error("PURCHASE_RESPONSIBLE_FORBIDDEN");
    }
    return requestedId ?? operatorId;
}
export async function resolvePurchaseEmployees(tx, companyId, operatorId, role, requestedId) {
    const responsibleId = resolveResponsibleEmployeeId(operatorId, role, requestedId);
    const findEmployee = (id) => tx.companyEmployee.findFirst({
        where: {
            idCompanyEmployee: id,
            isActive: true,
            companyPerson: {
                Company_idCompany: companyId,
                isActive: true,
            },
        },
        include: { companyPerson: { include: { person: true } } },
    });
    const operator = await findEmployee(operatorId);
    if (!operator)
        throw new Error("EMPLOYEE_NOT_AUTHORIZED");
    const responsible = responsibleId === operatorId ? operator : await findEmployee(responsibleId);
    if (!responsible)
        throw new Error("PURCHASE_RESPONSIBLE_INVALID");
    return { operator, responsible };
}
export function purchaseEmployeeSummary(employee) {
    return {
        idCompanyEmployee: employee.idCompanyEmployee,
        cpf: employee.companyPerson.person.cpf,
        name: employee.companyPerson.person.name,
    };
}
//# sourceMappingURL=purchase-responsibility.js.map