import { describe, expect, it } from "vitest";
import { diaSemana, horasMaisCedo, shiftHour } from "../horarios.js";

describe("horasMaisCedo (issue #529)", () => {
  it("segunda comum adianta; os outros dias não", () => {
    expect(horasMaisCedo("2026-08-31")).toBe(1);
    expect(horasMaisCedo("2026-09-01")).toBe(0); // terça
    expect(horasMaisCedo("2026-09-06")).toBe(0); // domingo
    expect(horasMaisCedo("2026-08-31", 2)).toBe(2);
  });

  it("segunda de feriado sai no horário normal e a terça adianta", () => {
    expect(horasMaisCedo("2026-09-07")).toBe(0);
    expect(horasMaisCedo("2026-09-08")).toBe(1);
    expect(horasMaisCedo("2027-11-15")).toBe(0);
    expect(horasMaisCedo("2027-11-16", 2)).toBe(2);
  });
});

describe("diaSemana", () => {
  it("devolve o nome do dia em pt-BR", () => {
    expect(diaSemana("2026-08-31")).toMatch(/segunda/i);
    expect(diaSemana("2026-09-06")).toMatch(/domingo/i);
  });
});

describe("shiftHour — ajuste de segunda-feira", () => {
  it("sem efeito quando inativo", () => {
    expect(shiftHour("05:40", false)).toBe("05:40");
    expect(shiftHour("05:40", false, 3)).toBe("05:40");
  });

  it("adianta 1h por padrão, preservando os minutos", () => {
    expect(shiftHour("05:40", true)).toBe("04:40");
    expect(shiftHour("06:00", true)).toBe("05:00");
    expect(shiftHour("13:07", true)).toBe("12:07");
  });

  it("adianta N horas quando configurado", () => {
    expect(shiftHour("05:40", true, 2)).toBe("03:40");
    expect(shiftHour("09:15", true, 4)).toBe("05:15");
  });

  it("faz wrap corretamente na virada da meia-noite", () => {
    expect(shiftHour("00:30", true, 1)).toBe("23:30");
    expect(shiftHour("01:00", true, 3)).toBe("22:00");
  });
});
