// Passo 4.5 (#841): o cartão do Assistente mostra categoria, risco, conflito e o que falta para a lição valer.
// O risco vem do banco (rpc_licao_previa) e só sobe com o espelho puro; aqui se confere o texto do cartão e as rotas.
import { assert, assertEquals, assertFalse, assertStringIncludes } from "jsr:@std/assert";
import { type Acao, FERRAMENTAS_DO_ASSISTENTE } from "./assistentePuro.ts";
import { autorizar, ferramentasPermitidas } from "./autorizacaoPura.ts";
import { riscoDaLicao, tiposDaCategoria } from "./conhecimentoPuro.ts";
import { resumoEstruturado } from "./propostaPura.ts";
import { rotear } from "./roteador.ts";

const ensinar = (previa: Extract<Acao, { tipo: "ensinar" }>["previa"]): Acao => ({
  id: "t1",
  tipo: "ensinar",
  licao_tipo: "operacao",
  titulo: "Horário da sexta",
  conteudo: "Na sexta a van sai mais cedo da rodoviária.",
  previa,
});

Deno.test("cartão de lição crítica traz categoria, risco e o aviso do que falta para valer", () => {
  const r = resumoEstruturado(ensinar({ categoria: "regra_operacional", risco: "critico", parecidas: [], mesmo_titulo: null }));
  assertStringIncludes(r, "Categoria: Regra da operação");
  assertStringIncludes(r, "Risco: crítico");
  assertStringIncludes(r, "só vale depois da sua aprovação, do teste e do replay");
});

Deno.test("cartão de lição de risco baixo não promete aprovação nem replay", () => {
  const r = resumoEstruturado(
    { id: "t2", tipo: "ensinar", licao_tipo: "linguagem_cliente", titulo: "Busca", conteudo: "o cliente diz busca para falar do ponto", previa: { categoria: "linguagem", risco: "baixo", parecidas: [], mesmo_titulo: null } },
  );
  assertStringIncludes(r, "Risco: baixo");
  assertFalse(r.includes("Antes de valer"));
});

Deno.test("cartão mostra o conflito de título e as lições parecidas", () => {
  const r = resumoEstruturado(
    ensinar({
      categoria: "regra_operacional",
      risco: "critico",
      parecidas: [{ id: "a", title: "Saída de sexta" }, { id: "b", title: "Horário de sábado" }],
      mesmo_titulo: { id: "c", status: "ativa", conflito: true },
    }),
  );
  assertStringIncludes(r, "Campo: Conflito\nNovo: já existe lição com este título");
  assertStringIncludes(r, "Campo: Parecida com\nNovo: Saída de sexta; Horário de sábado");
});

Deno.test("cartão sem prévia (banco indisponível e proposta antiga) segue o formato de antes", () => {
  const r = resumoEstruturado(ensinar(undefined));
  assertFalse(r.includes("Risco"));
  assertFalse(r.includes("Antes de valer"));
});

Deno.test("instrução de cliente crítica avisa que só o admin registra", () => {
  const base = { id: "t3", tipo: "instruir_cliente", cliente_id: "x", cliente_nome: "Passageiro Sintético", texto: "cobrar o valor combinado" } as const;
  assertStringIncludes(resumoEstruturado({ ...base, risco: "critico" }), "só o admin registra");
  assertFalse(resumoEstruturado({ ...base, risco: "baixo" }).includes("Antes de valer"));
});

Deno.test("consultar_licoes: consulta do Arion, só admin e atendente, e o modelo só a recebe com esses papéis", () => {
  const r = rotear("consultar_licoes");
  assert(r.ok && r.rota.motor === "arion" && r.rota.natureza === "consulta");
  assert(FERRAMENTAS_DO_ASSISTENTE.some((f) => f.name === "consultar_licoes"));
  for (const papel of ["admin", "atendente"]) assert(autorizar(papel, "consultar_licoes", { servidor: false }).ok, papel);
  for (const papel of ["financeiro", "motorista", ""]) assertFalse(autorizar(papel, "consultar_licoes", { servidor: true }).ok, papel);
  const nomes = (p: string) => ferramentasPermitidas(FERRAMENTAS_DO_ASSISTENTE, p, { servidor: false }).map((f) => f.name);
  assert(nomes("atendente").includes("consultar_licoes"));
  assertFalse(nomes("financeiro").includes("consultar_licoes"));
});

Deno.test("categoria → tipos de lição e risco do espelho (usado quando o banco não responde)", () => {
  assertEquals(tiposDaCategoria("regra_operacional").sort(), ["operacao", "situacao"]);
  assertEquals(tiposDaCategoria("linguagem").sort(), ["dito_pelo_cliente", "linguagem_cliente"]);
  assertEquals(tiposDaCategoria("localidade"), []);
  assertEquals(riscoDaLicao("linguagem_cliente", "Busca", "o cliente diz busca para falar do ponto"), "baixo");
  assertEquals(riscoDaLicao("linguagem_cliente", "Preço", "pode dar desconto"), "critico");
});
