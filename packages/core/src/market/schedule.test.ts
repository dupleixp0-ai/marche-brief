import { describe, expect, it } from "vitest";
import { shouldRunDaily } from "./schedule";

const run = (now: string, last: string | null = "2026-12-17T07:09:00Z") => shouldRunDaily(new Date(now), last ? new Date(last) : null).run;

describe("garde-fou du job quotidien", () => {
  it("à l'heure : lancé à 8h15 (hiver et été), pas avant 8h", () => {
    expect(run("2026-12-18T07:15:00Z")).toBe(true);
    expect(run("2026-12-18T06:15:00Z")).toBe(false); // 7h15 en hiver
    expect(run("2026-07-15T06:15:00Z")).toBe(true); // 8h15 en été
  });
  it("retard de GitHub de plusieurs heures : lancé quand même (cas du 18 au 25/12/2026)", () => {
    expect(run("2026-12-18T12:39:00Z")).toBe(true);
    expect(run("2026-12-21T15:07:00Z")).toBe(true);
    expect(run("2026-12-18T20:30:00Z")).toBe(false); // 21h30 : trop tard
  });
  it("une seule fois par jour, jamais le week-end", () => {
    expect(run("2026-12-18T13:47:00Z", "2026-12-18T12:45:00Z")).toBe(false);
    expect(run("2026-12-18T07:15:00Z", "2026-12-18T05:00:00Z")).toBe(true); // snapshot de 6h : pas celui du matin
    expect(run("2026-12-19T07:15:00Z")).toBe(false);
    expect(run("2026-12-18T07:15:00Z", null)).toBe(true);
  });
});
