export function normalizeWhatsAppPhone(
  phone: string | null | undefined,
): string | null {
  const digits =
    phone?.replace(/\D/g, '') ?? ''

  if (/^55\d{10,11}$/.test(digits)) {
    return digits
  }

  if (/^\d{10,11}$/.test(digits)) {
    return `55${digits}`
  }

  return null
}


export function buildWhatsAppUrl(
  phone: string,
  message: string,
) {
  return `https://wa.me/${phone}?text=${encodeURIComponent(message)}`
}


// =====================================================
// EMOJIS
//
// Usamos escapes Unicode para evitar problemas
// de encoding no Windows/editor/build.
// =====================================================

const EMOJI_CHECK =
  '\u2705'

const EMOJI_GIFT =
  '\uD83C\uDF81'

const EMOJI_EYES =
  '\uD83D\uDC40'


// =====================================================
// AVISO DE TESTE
// =====================================================

const TEST_PHASE_NOTICE =
  'Lembrando que ainda estamos em fase de teste.'


// =====================================================
// RECOMPENSAS
// =====================================================

export function buildRewardWhatsAppMessage({
  customerName,
  rewardName,
  isChoiceWithoutSelection,
  expiresAt,
}: {
  customerName: string
  rewardName: string | null
  isChoiceWithoutSelection: boolean
  expiresAt: string | null
}) {
  const firstName =
    customerName
      .trim()
      .split(/\s+/)[0] ||
    'cliente'

  const rewardText =
    isChoiceWithoutSelection
      ? `Você tem uma nova recompensa disponível para escolher no Clube APG+. ${EMOJI_GIFT}`
      : `Você tem uma nova recompensa disponível: ${rewardName ?? 'Recompensa'}. ${EMOJI_GIFT}`

  const expirationText =
    expiresAt
      ? `\n\nVálida até ${formatWhatsAppDate(expiresAt)}.`
      : ''

  const nextVisitText =
    isChoiceWithoutSelection
      ? 'Na sua próxima visita, informe seu CPF para consultar.'
      : 'Na sua próxima visita, informe seu CPF para consultar e utilizar.'

  return (
    `Olá, ${firstName}!\n\n` +
    `${rewardText}` +
    `${expirationText}\n\n` +
    `${nextVisitText}\n\n` +
    `${TEST_PHASE_NOTICE}\n\n` +
    `Clube APG+`
  )
}


// =====================================================
// CONFIRMAÇÃO DE COMPRA
// =====================================================

export type PurchaseWhatsAppTone =
  | 'CONFIRMATION_ONLY'
  | 'NEUTRAL'
  | 'BASE'
  | 'ADVANCING'
  | 'CLOSE'
  | 'VERY_CLOSE'


/**
 * Usa o progresso apenas internamente para escolher
 * o texto da mensagem.
 *
 * O cliente nunca recebe quantidade de pontos,
 * percentual ou número estimado de compras.
 *
 * Marcos atuais:
 * 0 -> 10
 * 10 -> 20
 * 20 -> 40
 * 40 -> 60
 * 60 -> 80...
 */
export function getPurchaseWhatsAppTone(
  progress: number,
): PurchaseWhatsAppTone {
  const safeProgress =
    Number.isFinite(progress)
      ? Math.max(
          0,
          progress,
        )
      : 0

  let intervalStart =
    0

  let intervalEnd =
    10


  if (
    safeProgress <
    10
  ) {
    intervalStart =
      0

    intervalEnd =
      10

  } else if (
    safeProgress <
    20
  ) {
    intervalStart =
      10

    intervalEnd =
      20

  } else {
    intervalStart =
      Math.floor(
        safeProgress /
          20,
      ) * 20

    intervalEnd =
      intervalStart +
      20
  }


  const intervalSize =
    intervalEnd -
    intervalStart


  const intervalProgress =
    intervalSize > 0
      ? (
          safeProgress -
          intervalStart
        ) /
        intervalSize
      : 0


  if (
    intervalProgress >=
    0.85
  ) {
    return 'VERY_CLOSE'
  }


  if (
    intervalProgress >=
    0.60
  ) {
    return 'CLOSE'
  }


  if (
    intervalProgress >=
    0.30
  ) {
    return 'ADVANCING'
  }


  return 'BASE'
}


export function buildPurchaseWhatsAppMessage({
  customerName,
  purchaseDate,
  tone,
}: {
  customerName: string
  purchaseDate: string
  tone: PurchaseWhatsAppTone
}) {
  const firstName =
    customerName
      .trim()
      .split(/\s+/)[0] ||
    'cliente'


  let loyaltyText:
    string | null =
      null


  if (
    tone ===
    'NEUTRAL'
  ) {
    loyaltyText =
      'Sua jornada no Clube APG+ continua avançando.'
  }


  if (
    tone ===
    'BASE'
  ) {
    loyaltyText =
      'Essa compra também conta para sua jornada no Clube APG+.'
  }


  if (
    tone ===
    'ADVANCING'
  ) {
    loyaltyText =
      'Seu progresso no Clube APG+ está avançando. Continue assim!'
  }


  if (
    tone ===
    'CLOSE'
  ) {
    loyaltyText =
      `Continue assim! Uma nova recompensa no Clube APG+ está se aproximando. ${EMOJI_GIFT}`
  }


  if (
    tone ===
    'VERY_CLOSE'
  ) {
    loyaltyText =
      `Você está cada vez mais perto de uma nova recompensa no Clube APG+. ${EMOJI_EYES}${EMOJI_GIFT}`
  }


  const loyaltyParagraph =
    loyaltyText
      ? `\n\n${loyaltyText}`
      : ''


  return (
    `Olá, ${firstName}!\n\n` +
    `Sua compra do dia ${formatPurchaseWhatsAppDate(purchaseDate)} foi registrada com sucesso! ${EMOJI_CHECK}` +
    `${loyaltyParagraph}\n\n` +
    `Obrigado pela preferência!\n\n` +
    `${TEST_PHASE_NOTICE}\n\n` +
    `Clube APG+`
  )
}


function formatWhatsAppDate(
  value: string,
) {
  return new Intl.DateTimeFormat(
    'pt-BR',
    {
      day:
        '2-digit',

      month:
        '2-digit',

      year:
        'numeric',

      timeZone:
        'UTC',
    },
  ).format(
    new Date(
      value,
    ),
  )
}


function formatPurchaseWhatsAppDate(
  value: string,
) {
  return new Intl.DateTimeFormat(
    'pt-BR',
    {
      day:
        '2-digit',

      month:
        '2-digit',
    },
  ).format(
    new Date(
      value,
    ),
  )
}
