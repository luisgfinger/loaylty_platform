import { z } from "zod";
import { getDayKey } from "./purchase-date.js";


export const createPurchaseSchema =
  z.object({
    cpf: z
      .string()
      .transform(
        (value) =>
          value.replace(
            /\D/g,
            ""
          )
      )
      .refine(
        (value) =>
          value.length === 11,
        {
          message:
            "CPF deve possuir 11 dígitos",
        }
      ),

    fiscalDocumentNumber: z
      .string()
      .trim()
      .min(
        1,
        {
          message:
            "Informe o número da nota ou cupom fiscal",
        }
      )
      .max(
        60,
        {
          message:
            "O número da nota ou cupom fiscal deve possuir no máximo 60 caracteres",
        }
      ),

    purchaseDate: z
      .iso.date({ message: "Informe uma data da venda válida" })
      .refine(
        (value) => value >= "1000-01-01" && value <= getDayKey(new Date()),
        { message: "A data da venda não pode ser futura nem inválida" }
      )
      .optional(),

    responsibleEmployeeId: z
      .number({ message: "Informe um funcionário responsável válido" })
      .int({ message: "Informe um funcionário responsável válido" })
      .min(1, { message: "Informe um funcionário responsável válido" })
      .max(4294967295, { message: "Informe um funcionário responsável válido" })
      .optional(),

    amount:
      z.coerce
        .number()
        .positive({
          message:
            "O valor da compra deve ser maior que zero",
        }),
  });


export type CreatePurchaseInput =
  z.infer<
    typeof createPurchaseSchema
  >;
