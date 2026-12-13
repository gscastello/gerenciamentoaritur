import { assertEquals } from "jsr:@std/assert@1";
import { conferirProvas, type FalaDaConversa, type TrechoDeContexto } from "./provaPorCampoPura.ts";

// Conversas INVENTADAS. 2026-12-09 é uma quarta-feira.
const quarta = "2026-12-09T14:00:00-03:00";
const cli = (id: number, texto: string, em = quarta): FalaDaConversa => ({ id, quem: "cliente", texto, em });
const emp = (id: number, texto: string): FalaDaConversa => ({ id, quem: "equipe", texto, em: quarta });
const motivos = (r: ReturnType<typeof conferirProvas>) => r.map((e) => `${e.campo}:${e.motivo}`);

const HISTORIA = "Oi, minha irmã tem consulta na segunda de manhã em São Luís, mas eu preciso mesmo é de uma passagem na sexta, 2 pessoas.";
const CTX_SEGUNDA: TrechoDeContexto[] = [{ tipo: "compromisso", trecho: "minha irmã tem consulta na segunda de manhã em São Luís" }];

Deno.test("história longa: compromisso na segunda nunca vira a data da passagem", () => {
  const falas = [cli(1, HISTORIA)];
  const ruim = { campos: { dia: { valor: "2026-12-14", prova: "consulta na segunda de manhã" } } };
  assertEquals(motivos(conferirProvas(ruim, CTX_SEGUNDA, falas)), ["dia:prova_em_contexto"]);
  // mesmo sem a IA marcar o contexto, a data da prova não é a da passagem pedida
  const ruim2 = { campos: { dia: { valor: "2026-12-11", prova: "consulta na segunda de manhã" } } };
  assertEquals(motivos(conferirProvas(ruim2, [], falas)), ["dia:data_diferente_da_prova"]);
  const certa = { campos: { dia: { valor: "2026-12-11", prova: "passagem na sexta" }, quantidade: { valor: 2, prova: "2 pessoas" } } };
  assertEquals(conferirProvas(certa, CTX_SEGUNDA, falas, ["dia", "quantidade"]), []);
});

Deno.test("parente que viaja em outra data é contexto, não pedido", () => {
  const falas = [cli(1, "Meu primo vai viajar dia 20/12 com vocês. Eu quero ir amanhã de Pirapemas pra São Luís.")];
  const ctx: TrechoDeContexto[] = [{ tipo: "parente", trecho: "Meu primo vai viajar dia 20/12 com vocês" }];
  assertEquals(motivos(conferirProvas({ campos: { dia: { valor: "2026-12-20", prova: "dia 20/12" } } }, ctx, falas)), ["dia:prova_em_contexto"]);
  assertEquals(conferirProvas({ campos: { dia: { valor: "2026-12-10", prova: "Eu quero ir amanhã" } } }, ctx, falas), []);
});

Deno.test("motivo da viagem com hora de consulta não vira dia nem quantidade", () => {
  const falas = [cli(1, "Vou pra uma consulta quinta às 8h, preciso de 1 vaga na quinta pra Santa Rita.")];
  const ctx: TrechoDeContexto[] = [{ tipo: "motivo", trecho: "uma consulta quinta às 8h" }];
  assertEquals(motivos(conferirProvas({ campos: { dia: { valor: "2026-12-10", prova: "consulta quinta às 8h" } } }, ctx, falas)), ["dia:prova_em_contexto"]);
  assertEquals(conferirProvas({ campos: { dia: { valor: "2026-12-10", prova: "1 vaga na quinta" } } }, ctx, falas), []);
});

Deno.test("endereço da casa de outra pessoa não vira embarque; embarque não vira desembarque", () => {
  const falas = [cli(1, "Moro na Rua das Flores 10, perto da casa da minha tia, Rua do Sol 5. Quero ir de Cantanhede para São Luís.")];
  const ctx: TrechoDeContexto[] = [{ tipo: "endereco_de_outro", trecho: "casa da minha tia, Rua do Sol 5" }];
  assertEquals(motivos(conferirProvas({ campos: { embarque: { valor: "Rua do Sol 5", prova: "Rua do Sol 5" } } }, ctx, falas)), ["embarque:prova_em_contexto"]);
  assertEquals(
    motivos(conferirProvas({ campos: { embarque: { valor: "Rua das Flores 10", prova: "Rua das Flores 10" }, desembarque: { valor: "rua das flores 10", prova: "Rua das Flores 10" } } }, ctx, falas)),
    ["desembarque:embarque_igual_ao_desembarque"],
  );
  // uma frase só prova os dois lugares se citar os dois
  const ok = { campos: { embarque: { valor: "Cantanhede", prova: "de Cantanhede para São Luís" }, desembarque: { valor: "São Luís", prova: "de Cantanhede para São Luís" } } };
  assertEquals(conferirProvas(ok, ctx, falas), []);
  const mal = { campos: { embarque: { valor: "Rua das Flores 10", prova: "de Cantanhede para São Luís" }, desembarque: { valor: "São Luís", prova: "de Cantanhede para São Luís" } } };
  assertEquals(motivos(conferirProvas(mal, ctx, falas)), ["embarque:mesma_prova_nos_dois_lugares"]);
});

Deno.test("dois pedidos na mesma mensagem: prova do outro pedido é rejeitada", () => {
  const falas = [cli(1, "Preciso mandar uma caixa na sexta e também ir eu mesmo no sábado.")];
  const ctx: TrechoDeContexto[] = [{ tipo: "outro_pedido", trecho: "mandar uma caixa na sexta" }];
  assertEquals(motivos(conferirProvas({ campos: { dia: { valor: "2026-12-11", prova: "mandar uma caixa na sexta" } } }, ctx, falas)), ["dia:prova_em_contexto"]);
  assertEquals(conferirProvas({ campos: { dia: { valor: "2026-12-12", prova: "ir eu mesmo no sábado" } } }, ctx, falas), []);
});

Deno.test("correção no fim: vale a data da correção", () => {
  const falas = [cli(1, "Quero passagem na sexta."), cli(2, "Não, é sábado.")];
  assertEquals(conferirProvas({ campos: { dia: { valor: "2026-12-12", prova: "é sábado" } } }, [], falas), []);
  assertEquals(motivos(conferirProvas({ campos: { dia: { valor: "2026-12-11", prova: "é sábado" } } }, [], falas)), ["dia:data_diferente_da_prova"]);
});

Deno.test("sem prova, prova inventada e prova que é fala da equipe", () => {
  const falas = [cli(1, "Quero ir amanhã."), emp(2, "Para qual dia seria? Pode ser sexta?")];
  assertEquals(motivos(conferirProvas({ campos: { dia: { valor: "2026-12-10", prova: null } } }, [], falas)), ["dia:campo_sem_prova"]);
  assertEquals(motivos(conferirProvas({ campos: { dia: { valor: "2026-12-11", prova: "Pode ser sexta" } } }, [], falas)), ["dia:prova_fora_da_fala_do_cliente"]);
  assertEquals(motivos(conferirProvas({ campos: { dia: { valor: "2026-12-10", prova: "quero ir sábado" } } }, [], falas)), ["dia:prova_fora_da_fala_do_cliente"]);
  assertEquals(motivos(conferirProvas({ campos: {} }, [], falas)), ["*:item_sem_prova"]);
  assertEquals(motivos(conferirProvas({ campos: { dia: { valor: "2026-12-10", prova: "amanhã" } } }, [], falas, ["dia", "sentido"])), ["sentido:campo_obrigatorio_ausente"]);
});

Deno.test("resposta à pergunta: responde_a tem de ser pergunta da empresa; a data vem da pergunta", () => {
  const falas = [cli(1, "Quero passagem."), emp(2, "É para sexta?"), cli(3, "Isso mesmo")];
  const ok = { campos: { dia: { valor: "2026-12-11", prova: "Isso mesmo", responde_a: 2 } } };
  assertEquals(conferirProvas(ok, [], falas), []);
  assertEquals(motivos(conferirProvas({ campos: { dia: { valor: "2026-12-11", prova: "Isso mesmo", responde_a: 1 } } }, [], falas)), ["dia:responde_a_nao_e_pergunta_da_empresa"]);
  assertEquals(motivos(conferirProvas({ campos: { dia: { valor: "2026-12-12", prova: "Isso mesmo", responde_a: 2 } } }, [], falas)), ["dia:data_diferente_da_prova"]);
});

Deno.test("prova normalizada: caixa, acento e espaço não importam", () => {
  const falas = [cli(1, "QUERO   IR  AMANHÃ")];
  assertEquals(conferirProvas({ campos: { dia: { valor: "2026-12-10", prova: "quero ir amanha" } } }, [], falas), []);
});
