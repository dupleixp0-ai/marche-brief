// Garde-fou du job quotidien : faut-il lancer la collecte maintenant ?
import { localDate, localHour } from "./session";

/** Fenêtre de lancement (heure de Berlin). Fin tardive : GitHub démarre parfois ses tâches avec 5 à 7 h de retard,
 *  et un e-mail tardif vaut mieux que pas d'e-mail. */
export const DAILY_WINDOW = { start: 8, end: 21 };

/** Vrai du lundi au vendredi, dans la fenêtre, si aucun snapshot n'a été produit depuis 8h ce jour-là. */
export function shouldRunDaily(now: Date, lastSnapshot: Date | null, tz = "Europe/Berlin"): { run: boolean; doneToday: boolean; workday: boolean; hour: number; today: string } {
  const hour = localHour(now, tz), today = localDate(now, tz);
  const weekday = new Date(`${today}T12:00:00Z`).getUTCDay(); // 0 = dimanche, 6 = samedi
  const workday = weekday >= 1 && weekday <= 5;
  const doneToday = !!lastSnapshot && localDate(lastSnapshot, tz) === today && localHour(lastSnapshot, tz) >= DAILY_WINDOW.start;
  return { run: workday && hour >= DAILY_WINDOW.start && hour < DAILY_WINDOW.end && !doneToday, doneToday, workday, hour, today };
}
