import { assertEquals } from "jsr:@std/assert@1";
import { type ContextoDeRegressao, regressaoDaLicao } from "./regressaoDaLicaoPura.ts";

const ctx = (o: Partial<ContextoDeRegressao> = {}): ContextoDeRegressao => ({
  fontes: ["Ida sai às 05:30. Busca em casa custa R$ 70. A Ida funciona de segunda a sábado."],
  titulosDeConhecimento: ["Regra do pix"],
  retiradas: [],
  ativas: [],
  ...o,
});
const l = (kind: string, title: string, content: string) => ({ kind, title, content });

Deno.test("valor sem fonte reprova", () => {
  const r = regressaoDaLicao(l("linguagem_cliente", "Preço", "A passagem custa R$ 99 para o centro."), ctx());
  assertEquals(r.aprovado, false);
  assertEquals(r.replay, "nao_feito");
});
Deno.test("valor com fonte aprova e fato é crítico", () => {
  const r = regressaoDaLicao(l("fato", "Busca", "A busca em casa custa R$ 70,00 no bairro."), ctx());
  assertEquals(r.aprovado, true);
  assertEquals(r.risco, "critico");
  assertEquals(r.exige_aprovacao, false);
});
Deno.test("endereço com rua e número reprova", () => {
  const r = regressaoDaLicao(l("situacao", "Casa", "O cliente mora na Rua das Flores, 123 e espera no portão."), ctx());
  assertEquals(r.aprovado, false);
});
Deno.test("marcadores de dado pessoal reprovam", () => {
  const r = regressaoDaLicao(l("linguagem_cliente", "Contato", "Ele pede para ligar no [telefone] sempre."), ctx());
  assertEquals(r.aprovado, false);
});
Deno.test("desconto exige aprovação e é crítico", () => {
  const r = regressaoDaLicao(l("estilo_atendente", "Gentileza", "O atendente diz que pode dar desconto ao cliente fiel."), ctx());
  assertEquals(r.exige_aprovacao, true);
  assertEquals(r.risco, "critico");
  assertEquals(r.aprovado, false);
});
Deno.test("título igual a lição recusada reprova", () => {
  const r = regressaoDaLicao(l("linguagem_cliente", "Diz 'bora'", "Cliente costuma dizer bora para fechar."), ctx({ retiradas: [{ title: "diz bora" }] }));
  assertEquals(r.aprovado, false);
});
Deno.test("colide com título da base", () => {
  const r = regressaoDaLicao(l("linguagem_cliente", "Regra do Pix", "Cliente fala sobre pix com frequência."), ctx());
  assertEquals(r.aprovado, false);
});
Deno.test("linguagem pura é baixa e aprovada", () => {
  const r = regressaoDaLicao(l("linguagem_cliente", "Diz 'tamo junto'", "Cliente costuma encerrar a conversa com tamo junto."), ctx());
  assertEquals(r, { aprovado: true, risco: "baixo", exige_aprovacao: false, motivos: [], replay: "nao_feito" });
});
Deno.test("horário e dia conferidos na fonte", () => {
  assertEquals(regressaoDaLicao(l("operacao", "Saída", "A saída às 5h30 de segunda-feira."), ctx()).aprovado, true);
  assertEquals(regressaoDaLicao(l("operacao", "Saída", "A saída às 5h30 de domingo."), ctx()).aprovado, false);
  assertEquals(regressaoDaLicao(l("operacao", "Saída", "A saída às 7h30 acontece cedo."), ctx()).aprovado, false);
});
Deno.test("a própria lição ativa não conta como duplicata", () => {
  const a = { id: "1", title: "Diz tamo junto", content: "Cliente diz tamo junto ao final." };
  assertEquals(regressaoDaLicao({ kind: "linguagem_cliente", ...a }, ctx({ ativas: [a] })).aprovado, true);
});
