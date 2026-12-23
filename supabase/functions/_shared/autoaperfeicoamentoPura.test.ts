import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { decidirDaProposta, propostasDeCorrecoes } from "./autoaperfeicoamentoPura.ts";
import type { ResultadoDaRegressao } from "./regressaoDaLicaoPura.ts";

const c = (id: string, o_que_errou: string, o_certo: string, area = "leitura_agendado") => ({ id, area, o_que_errou, o_certo });
const r = (p: Partial<ResultadoDaRegressao> = {}): ResultadoDaRegressao => ({ aprovado: true, risco: "baixo", exige_dono: false, motivos: [], replay: "nao_feito", ...p });

Deno.test("só correção que se repete vira proposta", () => {
  const out = propostasDeCorrecoes([c("1", "pôs Ida", "era Volta"), c("2", "pôs Ida de novo", "era Volta"), c("3", "x errado", "outra coisa")], []);
  assertEquals(out.length, 1);
  assertEquals(out[0].evidencias, 2);
  assertEquals(out[0].kind, "situacao");
});

Deno.test("dado pessoal, preço, área de código e título conhecido ficam de fora", () => {
  const base = [c("1", "a", "ligar 98 98765-4321"), c("2", "b", "ligar 98 98765-4321")];
  assertEquals(propostasDeCorrecoes(base, []), []);
  assertEquals(propostasDeCorrecoes([c("1", "a", "cobrar R$ 50"), c("2", "b", "cobrar R$ 50")], []), []);
  assertEquals(propostasDeCorrecoes([c("1", "a", "tela", "app"), c("2", "b", "tela", "app")], []), []);
  const ok = [c("1", "a", "era Volta"), c("2", "b", "era Volta")];
  const [p] = propostasDeCorrecoes(ok, []);
  assertEquals(propostasDeCorrecoes(ok, [p.title]), []);
});

Deno.test("destino: reprovada recusa; sem replay ou crítica espera o dono; replay limpo ativa", () => {
  assertEquals(decidirDaProposta(r({ aprovado: false })), "recusar");
  assertEquals(decidirDaProposta(r()), "aguardar_dono");
  const ok = { veredito: "aprovado" } as const;
  assertEquals(decidirDaProposta(r({ risco: "critico" }), ok), "aguardar_dono");
  assertEquals(decidirDaProposta(r({ exige_dono: true }), ok), "aguardar_dono");
  assertEquals(decidirDaProposta(r(), { veredito: "erro_novo" }), "recusar");
  assertEquals(decidirDaProposta(r(), { veredito: "sem_efeito_no_simulador" }), "aguardar_dono");
  assertEquals(decidirDaProposta(r(), { veredito: "incompleto" }), "aguardar_dono");
  assertEquals(decidirDaProposta(r(), ok), "ativar");
});
