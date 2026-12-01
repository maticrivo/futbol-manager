export const notificationCopy = {
  signup_open: {
    he: { title: 'ההרשמה פתוחה', body: 'אפשר להירשם למשחק ב־{{date}}. {{venue}}' },
    en: { title: 'Sign-up is open', body: 'Join the match on {{date}}. {{venue}}' },
    es: { title: 'Inscripciones abiertas', body: 'Anotate al partido del {{date}}. {{venue}}' },
  },
  guest_phase: {
    he: { title: 'ההרשמה לאורחים פתוחה', body: 'אפשר להוסיף אורחים למשחק ב־{{date}}.' },
    en: { title: 'Guest sign-up is open', body: 'You can now add guests for the match on {{date}}.' },
    es: { title: 'Ya podés agregar invitados', body: 'Agregá invitados al partido del {{date}}.' },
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
}

export type NotificationCopyKey = keyof typeof notificationCopy
