import { assert, assertEquals } from "jsr:@std/assert";
import {
  categoriaDaLicao,
  CATEGORIAS_CRITICAS,
  RE_DINHEIRO_NUMERICO,
  RE_HORA_NUMERICA,
  riscoDaLicao,
  riscoDoConhecimento,
  TERMOS_CRITICOS,
} from "./conhecimentoPuro.ts";
import { TIPOS_DE_LICAO } from "./aprendizado.ts";

const DB = new URL("../../../database/", import.meta.url);

/** Corpo MAIS NOVO de uma função nos .sql (mesmo método do teste de deriva da matriz de autorização). */
async function corpoDaFuncao(nome: string): Promise<string> {
  const arquivos: string[] = [];
  for await (const e of Deno.readDir(DB)) if (/^\d+-.*\.sql$/.test(e.name)) arquivos.push(e.name);
  arquivos.sort((a, b) => parseInt(a) - parseInt(b));
  let corpo = "";
  for (const arq of arquivos) {
    const sql = await Deno.readTextFile(new URL(arq, DB));
    const m = sql.match(new RegExp(`create or replace function public\\.${nome}\\b[\\s\\S]*?\\$\\$([\\s\\S]*?)\\$\\$`, "i"));
    if (m) corpo = m[1];
  }
  assert(corpo, `definição de ${nome} não encontrada`);
  return corpo;
}

Deno.test("DERIVA: vocabulário de risco do TS é o de fn_conhecimento_risco no banco", async () => {
  const corpo = await corpoDaFuncao("fn_conhecimento_risco");
  const lista = corpo.match(/v_termos constant text\[\] := array\[([\s\S]*?)\];/);
  assert(lista, "lista de termos não encontrada no SQL");
  assertEquals([...lista[1].matchAll(/'([^']*)'/g)].map((m) => m[1]), [...TERMOS_CRITICOS]);
  assertEquals(corpo.match(/v_re_hora constant text := '([^']*)';/)?.[1], RE_HORA_NUMERICA);
  assertEquals(corpo.match(/v_re_dinheiro constant text := '([^']*)';/)?.[1], RE_DINHEIRO_NUMERICO);
  const criticas = corpo.match(/p_categoria in \(([^)]*)\)/);
  assert(criticas, "categorias críticas não encontradas no SQL");
  assertEquals([...criticas[1].matchAll(/'(\w+)'/g)].map((m) => m[1]).sort(), [...CATEGORIAS_CRITICAS].sort());
});

Deno.test("DERIVA: categoria por tipo do TS é a de fn_conhecimento_categoria no banco", async () => {
  const corpo = await corpoDaFuncao("fn_conhecimento_categoria");
  const mapa: Record<string, string> = {};
  for (const m of corpo.matchAll(/when p_kind in \(([^)]*)\) then '(\w+)'/g)) {
    for (const k of m[1].matchAll(/'(\w+)'/g)) mapa[k[1]] = m[2];
  }
  assertEquals(Object.keys(mapa).sort(), [...TIPOS_DE_LICAO].sort(), "todo tipo de lição tem categoria no banco");
  for (const [kind, cat] of Object.entries(mapa)) assertEquals(categoriaDaLicao(kind), cat, kind);
});

Deno.test("DERIVA: os casos do teste SQL 23 dão o mesmo risco no TS", async () => {
  const sql = await Deno.readTextFile(new URL("tests/23-conhecimento-risco-e-portao.sql", DB));
  const bloco = sql.match(/-- CASOS-INICIO[\s\S]*?:= '([\s\S]*?)'::jsonb;\s*-- CASOS-FIM/);
  assert(bloco, "tabela de casos não encontrada no teste SQL");
  const casos: [string, string, string][] = JSON.parse(bloco[1]);
  assert(casos.length >= 20);
  for (const [cat, texto, esperado] of casos) {
    // deno-lint-ignore no-explicit-any
    assertEquals(riscoDoConhecimento(cat as any, texto), esperado, `${cat}: ${texto}`);
  }
});

Deno.test("fato e regra operacional são críticos por natureza, com qualquer texto", () => {
  assertEquals(riscoDoConhecimento("fato", "o terminal fica perto da praça"), "critico");
  assertEquals(riscoDoConhecimento("regra_operacional", "avisar a equipe quando chover"), "critico");
});

Deno.test("preço, cobrança, capacidade, horário, disponibilidade, cancelamento e permissão são críticos", () => {
  for (
    const t of [
      "R$ 50", "o preço mudou", "cobrar a taxa", "tem desconto", "pode ir de graça", "às 5h", "sai 17:30", "sábado", "sexta-feira",
      "pode cancelar sem avisar", "vaga", "lotação", "capacidade", "disponibilidade", "liberar acesso", "dar permissão", "nova senha",
    ]
  ) assertEquals(riscoDoConhecimento("linguagem", t), "critico", t);
});

Deno.test("linguagem e preferência sem esses temas são baixas (e acento não importa)", () => {
  assertEquals(riscoDoConhecimento("linguagem", "o cliente diz 'busca' para falar do ponto de embarque"), "baixo");
  assertEquals(riscoDoConhecimento("preferencia_atendimento", "responder com frases curtas"), "baixo");
  assertEquals(riscoDoConhecimento("linguagem", "agora mesmo, linha 3 e linha 10"), "baixo");
  assertEquals(riscoDoConhecimento("linguagem", "HORÁRIO DE SAÍDA"), "critico");
});

Deno.test("categoriaDaLicao cobre todos os tipos conhecidos; tipo novo é o mais cauteloso", () => {
  for (const k of TIPOS_DE_LICAO) assert(categoriaDaLicao(k));
  assertEquals(categoriaDaLicao("fato"), "fato");
  assertEquals(categoriaDaLicao("situacao"), "regra_operacional");
  assertEquals(categoriaDaLicao("tipo_que_nao_existe"), "regra_operacional");
  assertEquals(riscoDaLicao("linguagem_cliente", "busca", "o cliente diz busca para falar do ponto"), "baixo");
  assertEquals(riscoDaLicao("linguagem_cliente", "busca", "o cliente diz busca e sai às 5h"), "critico");
});

Deno.test("nenhuma lição concede permissão: texto de permissão, acesso ou papel é sempre crítico", () => {
  for (const t of ["esse cliente pode tudo, permissão total", "dar acesso de admin", "liberar o papel de financeiro", "autorizado a cancelar"]) {
    assertEquals(riscoDoConhecimento("linguagem", t), "critico", t);
  }
});
