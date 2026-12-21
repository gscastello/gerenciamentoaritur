// Regras de horário da operação.
// A ida de segunda-feira sai mais cedo (config.segundaHoras, padrão 1h). Segunda de feriado sai no
// horário normal e a terça é que adianta (issue #529).

// mesma lista de supabase/functions/_shared/feriados.ts (MM-DD): mudou lá, muda aqui
const FERIADOS_FIXOS = new Set([
  "01-01",
  "04-21",
  "05-01",
  "07-28",
  "09-07",
  "10-12",
  "11-02",
  "11-15",
  "11-20",
  "12-25",
]);

/** Quantas horas mais cedo a Ida sai no dia `d` ("YYYY-MM-DD"). */
export function horasMaisCedo(d, horas = 1) {
  const dia = new Date(`${d}T12:00:00Z`);
  const semana = dia.getUTCDay();
  if (semana === 2) dia.setUTCDate(dia.getUTCDate() - 1); // terça olha a véspera
  const feriadoNaSegunda = FERIADOS_FIXOS.has(dia.toISOString().slice(5, 10));
  if (semana === 1) return feriadoNaSegunda ? 0 : horas;
  return semana === 2 && feriadoNaSegunda ? horas : 0;
}

export function diaSemana(d) {
  return new Date(`${d}T12:00:00`).toLocaleDateString("pt-BR", { weekday: "long" });
}

/**
 * Adianta um horário "HH:MM" em `horas` quando `ativo` é true.
 * Usado só na ida de segunda. Sem efeito quando ativo=false.
 */
export function shiftHour(hhmm, ativo, horas = 1) {
  if (!ativo) return hhmm;
  const [h, m] = hhmm.split(":").map(Number);
  const nova = (h - horas + 24) % 24;
  return `${String(nova).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}
