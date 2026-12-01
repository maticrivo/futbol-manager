export const notificationCopy = {
  signup_open: {
    he: { title: 'ההרשמה פתוחה', body: 'אפשר להירשם למשחק ב־{{date}}. {{venue}}' },
    en: { title: 'Sign-up is open', body: 'Join the match on {{date}}. {{venue}}' },
    es: { title: 'Inscripciones abiertas', body: 'Anotate al partido del {{date}}. {{venue}}' },
  },
  guest_phase: {
    he: { title: 'אפשר לאשר אורחים', body: 'מנהלים יכולים לאשר מועמדים לאורחים למשחק ב־{{date}}.' },
    en: { title: 'Guest approvals are open', body: 'Admins can now approve guest candidates for the match on {{date}}.' },
    es: { title: 'Ya se pueden aprobar invitados', body: 'Los admins ya pueden aprobar candidatos a invitado para el partido del {{date}}.' },
  },
  lock_reminder: {
    he: { title: 'מגיעים למשחק?', body: 'ההרשמה למשחק ב־{{date}} נסגרת בקרוב. עדכנו אם אתם מגיעים.' },
    en: { title: 'Are you playing?', body: 'Sign-up for the match on {{date}} closes soon. Let us know if you’re in.' },
    es: { title: '¿Vas o no vas?', body: 'La inscripción al partido del {{date}} cierra pronto. Avisá si vas o no.' },
  },
  queue_offer: {
    he: { title: 'התפנה לך מקום במשחק', body: 'אשרו את המקום במשחק ב־{{date}} לפני שההצעה תפוג.' },
    en: { title: 'A spot opened up', body: 'Claim your spot for the match on {{date}} before the offer expires.' },
    es: { title: 'Se liberó un lugar', body: 'Confirmá tu lugar para el partido del {{date}} antes de que venza la oferta.' },
  },
  queue_offer_reminder: {
    he: { title: 'ההצעה שלך עומדת לפוג', body: 'המקום במשחק ב־{{date}} שמור לך רק עוד כמה דקות. אשרו אותו עכשיו.' },
    en: { title: 'Your offer expires soon', body: 'Your spot for the match on {{date}} is held for a few more minutes. Claim it now.' },
    es: { title: 'Tu oferta está por vencer', body: 'Tu lugar para el partido del {{date}} está reservado por unos minutos más. Confirmalo ahora.' },
  },
  bill_ready: {
    he: { title: 'החשבון החודשי מוכן', body: 'אפשר לצפות בחשבון של {{month}}.' },
    en: { title: 'Your monthly bill is ready', body: 'View your bill for {{month}}.' },
    es: { title: 'Tu cuenta mensual está lista', body: 'Consultá tu cuenta de {{month}}.' },
  },
  payment_reminder: {
    he: { title: 'תזכורת לתשלום', body: 'אפשר לבדוק את היתרה בחשבון שלך.' },
    en: { title: 'Payment reminder', body: 'Check the outstanding balance on your bill.' },
    es: { title: 'Recordatorio de pago', body: 'Consultá el saldo pendiente de tu cuenta.' },
  },
  bag_duty: {
    he: { title: 'התיק השבוע', body: '{{name}} לוקח את התיק. גיבוי: {{backup}}.' },
    en: { title: 'The bag this week', body: '{{name}} takes the bag. Backup: {{backup}}.' },
    es: { title: 'El bolso de esta semana', body: '{{name}} se lleva el bolso. Suplente: {{backup}}.' },
  },
  guest_candidate_approved: {
    he: { title: 'האורח אושר', body: '{{name}} אושר למשחק ב־{{date}}.' },
    en: { title: 'Guest approved', body: '{{name}} was approved for the match on {{date}}.' },
    es: { title: 'Invitado aprobado', body: '{{name}} fue aprobado para el partido del {{date}}.' },
  },
  guest_candidate_queued: {
    he: { title: 'האורח אושר — רשימת המתנה', body: '{{name}} אושר למשחק ב־{{date}} והצטרף לרשימת ההמתנה.' },
    en: { title: 'Guest approved — waiting list', body: '{{name}} was approved for the match on {{date}} and joined the waiting list.' },
    es: { title: 'Invitado aprobado — lista de espera', body: '{{name}} fue aprobado para el partido del {{date}} y entró a la lista de espera.' },
  },
  guest_candidate_rejected: {
    he: { title: 'האורח לא אושר', body: '{{name}} לא אושר למשחק ב־{{date}}.' },
    en: { title: 'Guest not approved', body: '{{name}} was not approved for the match on {{date}}.' },
    es: { title: 'Invitado no aprobado', body: '{{name}} no fue aprobado para el partido del {{date}}.' },
  },
}

export type NotificationCopyKey = keyof typeof notificationCopy
