import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert";
import { mensagemDeConfirmacao, primeiroNome, type ReservaParaConfirmar, rotuloDoDia } from "./confirmacaoAoCliente.ts";

const HOJE = "2026-11-11"; // quarta

const volta: ReservaParaConfirmar = {
  tipo: "passagem",
  direcao: "volta",
  data: HOJE,
  pontoCodigo: "pirapemas",
  pontoNome: "Pirapemas",
  bairro: null,
  detalhe: "Eurico Ribeiro, casa amarela",
  desembarque: "Miranda do Norte",
  quantidade: 1,
  aConfirmar: [],
};

Deno.test("rótulo do dia: hoje, amanhã e dia da semana", () => {
  assertEquals(rotuloDoDia("2026-11-11", HOJE), "de hoje, quarta (11/11)");
  assertEquals(rotuloDoDia("2026-11-12", HOJE), "de amanhã, quinta (12/11)");
  assertEquals(rotuloDoDia("2026-11-14", HOJE), "de sábado (14/11)");
});

Deno.test("primeiro nome do cadastro", () => {
  assertEquals(primeiroNome("Auristelia Coutinho"), "Auristelia");
  assertEquals(primeiroNome(""), null);
  assertEquals(primeiroNome(null), null);
});

Deno.test("Volta de hoje: resumo com dia, embarque e quantidade, sem valor nem desembarque", () => {
  const m = mensagemDeConfirmacao([volta], { hoje: HOJE, nome: "Auristelia Coutinho" });
  assert(m);
  assertStringIncludes(m, "Prontinho, Auristelia! Sua vaga está reservada:");
  assertStringIncludes(m, "*Volta* de hoje, quarta (11/11)\nEmbarque: Eurico Ribeiro, casa amarela, em Pirapemas\n1 passagem");
  assertStringIncludes(m, "Se algo estiver diferente, é só responder aqui.");
  assert(!/R\$|reais|valor/i.test(m), m);
  // não pode ser lida como um novo "Agendado ☑️"
  assert(!/agendad/i.test(m));
});

Deno.test("Ida sem endereço: pede o endereço; marcas internas não aparecem", () => {
  const m = mensagemDeConfirmacao(
    [{ ...volta, direcao: "ida", data: "2026-11-12", pontoCodigo: "busca", pontoNome: "Buscar em Casa", detalhe: "Endereço a confirmar", desembarque: "Pirapemas", quantidade: 2, aConfirmar: ["endereco"] }],
    { hoje: HOJE, nome: null },
  );
  assert(m);
  assertStringIncludes(m, "Prontinho! Sua vaga");
  assertStringIncludes(m, "*Ida* de amanhã, quinta (12/11)\nEmbarque: a confirmar\n2 passagens");
  assertStringIncludes(m, "Me manda, por favor, o endereço onde a van te pega.");
  assert(!m.includes("Endereço a confirmar"));
});

Deno.test("ida e volta: em ordem, volta sem dia dito pergunta o dia", () => {
  const ida: ReservaParaConfirmar = {
    ...volta,
    direcao: "ida",
    pontoCodigo: "rodoviaria",
    pontoNome: "Rodoviária",
    detalhe: null,
    desembarque: "Cantanhede",
  };
  const v = { ...volta, detalhe: "Rua Grande · confirmar com o cliente se a volta é no mesmo dia", desembarque: null, aConfirmar: ["dia_da_volta"] };
  const m = mensagemDeConfirmacao([v, ida], { hoje: "2026-11-10", nome: "Ana" });
  assert(m);
  assertStringIncludes(m, "Suas vagas estão reservadas:");
  const [a, b] = [m.indexOf("*Ida*"), m.indexOf("*Volta*")];
  assert(a > 0 && b > a, m);
  assertStringIncludes(m, "Embarque: Rodoviária\n");
  assert(!m.includes("desce em"));
  assertStringIncludes(m, "Embarque: Rua Grande, em Pirapemas\n1 passagem");
  assertStringIncludes(m, "A volta é no mesmo dia?");
});

Deno.test("vaga de outra pessoa e encomenda sem valor", () => {
  const m = mensagemDeConfirmacao(
    [{ ...volta, passageiro: "Maria" }, { ...volta, tipo: "encomenda", detalhe: null, desembarque: "São Luís" }],
    { hoje: HOJE, nome: "Ana" },
  );
  assert(m);
  assertStringIncludes(m, "Maria: *Volta* de hoje");
  assertStringIncludes(m, "Encomenda na *Volta* de hoje, quarta (11/11), para São Luís");
  assertStringIncludes(m, "A equipe confirma com você o valor da encomenda.");
  assertEquals(mensagemDeConfirmacao([], { hoje: HOJE }), null);
});

Deno.test("#339: aviso de reserva atualizada pelo revisor", () => {
  const m = mensagemDeConfirmacao([volta], { hoje: HOJE, nome: "Ana Maria", atualizacao: true });
  assert(m);
  assertStringIncludes(m, "Ana, atualizei sua reserva. Ficou assim:");
  assertStringIncludes(m, "Se algo estiver diferente");
  const sem = mensagemDeConfirmacao([volta, { ...volta, direcao: "ida" }], { hoje: HOJE, atualizacao: true });
  assertStringIncludes(sem ?? "", "Atualizei suas reservas. Ficou assim:");
});

Deno.test("#432 horário do embarque na confirmação; segunda a Ida sai 1 h mais cedo", async () => {
  const { horarioDoEmbarque } = await import("./confirmacaoAoCliente.ts");
  const { assertEquals } = await import("jsr:@std/assert");
  assertEquals(horarioDoEmbarque("05:40:00", "2026-11-16", "ida", { active: true, hours: 1 }), "04:40");
  assertEquals(horarioDoEmbarque("05:40:00", "2026-11-17", "ida", { active: true, hours: 1 }), "05:40");
  assertEquals(horarioDoEmbarque("12:00:00", "2026-11-16", "volta", { active: true, hours: 1 }), "12:00");
  assertEquals(horarioDoEmbarque("05:40:00", "2026-11-16", "ida", { active: false }), "05:40");
  assertEquals(horarioDoEmbarque(null, "2026-11-16", "ida", null), null);
});

Deno.test("#562: sem nomes internos do app e horário em destaque", () => {
  const outros: ReservaParaConfirmar = {
    ...volta, direcao: "ida", pontoCodigo: "outro", pontoNome: "Outros", detalhe: "BR, Estiva, em frente ao posto", horario: "06:30",
  };
  const casa: ReservaParaConfirmar = {
    ...volta, direcao: "ida", data: "2026-11-12", pontoCodigo: "busca", pontoNome: "Buscar em Casa", bairro: "Cohatrac", detalhe: "Rua 2", horario: "05:00",
  };
  const m = mensagemDeConfirmacao([outros], { hoje: HOJE }) ?? "";
  assertStringIncludes(m, "Embarque: BR, Estiva, em frente ao posto\nHorário: *a partir das 6h30*");
  assert(!/Outros|Buscar em Casa|✅|😊|🚐/.test(m), m);
  assertStringIncludes(m, "Fique pronto a partir desse horário.");
  const c = mensagemDeConfirmacao([casa, { ...volta, horario: "12:00" }], { hoje: HOJE }) ?? "";
  assertStringIncludes(c, "Embarque: em casa (Cohatrac, Rua 2)\nHorário: *a partir das 5h*");
  assertStringIncludes(c, "1 passagem\n\n*Ida*");
  assertStringIncludes(c, "Horário: *a partir das 12h*");
  // "Outros" sem o lugar escrito não vira "Outros"
  assertStringIncludes(mensagemDeConfirmacao([{ ...outros, detalhe: null }], { hoje: HOJE }) ?? "", "Embarque: a confirmar");
  // cidade do caminho (nome vem do cronograma, sem detalhe): não vira "a confirmar"
  assertStringIncludes(mensagemDeConfirmacao([{ ...outros, pontoNome: "Bacabeira", detalhe: null }], { hoje: HOJE }) ?? "", "Embarque: Bacabeira");
});

Deno.test("Embarque sem repetir cidade, bairro ou ponto (23/12)", () => {
  const e = (r: Partial<ReservaParaConfirmar>) => mensagemDeConfirmacao([{ ...volta, ...r }], { hoje: HOJE })!;
  // o endereço já cita a cidade: não repete "em Pirapemas"
  assertStringIncludes(e({ detalhe: "Rua Eurico Ribeiro, Pirapemas" }), "Embarque: Rua Eurico Ribeiro, Pirapemas\n");
  assertStringIncludes(e({ detalhe: "Rua Eurico Ribeiro, pirapemas-ma" }), "Embarque: Rua Eurico Ribeiro, pirapemas-ma\n");
  // sem a cidade no endereço, ela entra uma vez só
  assertStringIncludes(e({ detalhe: "Rua Eurico Ribeiro" }), "Embarque: Rua Eurico Ribeiro, em Pirapemas\n");
  assert(!e({ detalhe: "Rua Eurico Ribeiro, Pirapemas" }).includes("em Pirapemas"));
  // busca em casa: o detalhe que já cita o bairro basta
  const casa = { direcao: "ida" as const, pontoCodigo: "busca", pontoNome: "Buscar em Casa", bairro: "Cohatrac" };
  assertStringIncludes(e({ ...casa, detalhe: "Cohatrac, rua 3" }), "Embarque: em casa (Cohatrac, rua 3)\n");
  assertStringIncludes(e({ ...casa, detalhe: "rua 3" }), "Embarque: em casa (Cohatrac, rua 3)\n");
  // ponto que já cita o detalhe
  assertStringIncludes(e({ direcao: "ida", pontoCodigo: "rodoviaria", pontoNome: "Rodoviária", bairro: null, detalhe: "Rodoviária de São Luís" }), "Embarque: Rodoviária de São Luís\n");
});
